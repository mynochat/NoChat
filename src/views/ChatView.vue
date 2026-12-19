<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcInfoTip from '../components/NcInfoTip.vue'
import NcIcon from '../components/NcIcon.vue'
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { compressImage } from '../core/image'
import { getProfile } from '../core/db'
import { recallMessage, deleteMessageLocal, RECALL_WINDOW_MS, sendReadReceipt } from '../core/chat'
import { loadReadTable, countReadersAt, type ReadTable } from '../core/read-receipts'
import { readPrivacyPrefs } from '../core/privacy-prefs'
import type { Contact, Message } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import {
  translateText, makeTranslationRecord, checkNeverTranslate,
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang, type TranslationRecord,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'

const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024
const store = useAppStore()
// 翻译偏好来自共享单例（设置在「我 → 设置」里改，这里只读取生效）
const { autoTranslate, targetLang, setAutoTranslate } = useTranslatePrefs()

// ===== 聊天内容翻译（1:1 复刻微信「翻译消息」，基于 09 规格核心层） =====
// 译文只增不改：独立派生记录，不写回 store.messages、不进协议/中继。
type TransView = 'translated' | 'original'
const transRecords = ref<Map<string, TranslationRecord>>(new Map())
const transViews = ref<Map<string, TransView>>(new Map())
const transBusy = ref<Set<string>>(new Set())
const transMenu = ref<{ id: string; x: number; y: number } | null>(null)

// ===== 消息能力包（批次 1）：多选 / 转发 / 引用 / 撤回 / 本机删除 =====
const selectMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())
const forwardOpen = ref(false)
const forwardTarget = ref('')
const replyDraft = ref<Message | null>(null)

const menuMessage = computed(() => transMenu.value ? store.messages.find(m => m.id === transMenu.value!.id) : undefined)
const selectedCount = computed(() => selectedIds.value.size)
const allVisibleSelected = computed(() => store.messages.length > 0 && store.messages.every(m => selectedIds.value.has(m.id)))

const forwardConversations = computed(() => [
  ...(store.contactList || []).map(c => ({ id: c.pubkey, name: contactName(c), kind: 'dm' as const })),
  ...(store.groupList || []).map(g => ({ id: g.id, name: g.name || '群聊', kind: 'group' as const })),
])

function senderLabel(m: Message): string {
  if (m.from === store.myPub) return '我'
  const c = (store.contactList || []).find(x => x.pubkey === m.from)
  return c?.profile?.displayName || c?.remark || m.from.slice(0, 8)
}

function messageSummary(m: Message): string {
  if (m.recalled) return '原消息已撤回'
  if (m.type === 'image') return '[图片]'
  if (m.type === 'voice') return '[语音]'
  if (m.type === 'file') return `[文件] ${m.media?.fileName || ''}`.trim()
  if (m.type === 'emoji') return m.plaintext || '[表情]'
  return (m.plaintext || '').slice(0, 50)
}

function replySource(m: Message): Message | undefined {
  return m.replyTo ? store.messages.find(x => x.id === m.replyTo) : undefined
}

function replySourceText(m: Message): string {
  const src = replySource(m)
  if (!src) return '原消息不可用'
  if (src.recalled) return '原消息已撤回'
  return `${senderLabel(src)}：${messageSummary(src)}`
}

function jumpToMessage(id: string) {
  const el = document.getElementById('msg-' + id)
  if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

function canRecall(m: Message): boolean {
  return m.from === store.myPub && !m.recalled && Date.now() - m.ts <= RECALL_WINDOW_MS
}
function recallExpired(m: Message): boolean {
  return m.from === store.myPub && !m.recalled && Date.now() - m.ts > RECALL_WINDOW_MS
}

async function doRecall(m: Message) {
  closeTransMenu()
  if (!canRecall(m)) { flash('超过 2 分钟，无法撤回'); return }
  try {
    const ok = await recallMessage(m)
    flash(ok ? '已撤回' : '撤回失败')
  } catch { flash('撤回失败') }
}

function startQuote(id: string) {
  const m = store.messages.find(x => x.id === id)
  if (m) replyDraft.value = m
  closeTransMenu()
}

function startMulti(id: string) {
  selectMode.value = true
  selectedIds.value = new Set([id])
  closeTransMenu()
}

function toggleSelect(id: string) {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id); else next.add(id)
  selectedIds.value = next
}

function selectAllVisible() {
  selectedIds.value = allVisibleSelected.value ? new Set() : new Set(store.messages.map(m => m.id))
}

function exitSelectMode() {
  selectMode.value = false
  selectedIds.value = new Set()
}

function openForward(id: string) {
  selectedIds.value = new Set([id])
  forwardTarget.value = ''
  forwardOpen.value = true
  closeTransMenu()
}

function openBatchForward() {
  if (!selectedIds.value.size) { flash('请先选择消息'); return }
  forwardTarget.value = ''
  forwardOpen.value = true
}

async function confirmForward() {
  if (!forwardTarget.value) { flash('请选择会话'); return }
  const ids = Array.from(selectedIds.value)
  if (!ids.length) return
  forwardOpen.value = false
  let ok = 0
  const failed: string[] = []
  for (const msgId of ids) {
    const m = store.messages.find(x => x.id === msgId)
    if (!m || m.recalled) { failed.push(m ? messageSummary(m) : '已删除消息'); continue }
    const body: any = {
      type: m.type,
      text: m.plaintext || undefined,
      media: m.media ? { mime: m.media.mime, dataUrl: m.media.dataUrl, durationMs: m.media.durationMs, fileName: m.media.fileName } : undefined,
      forwarded: true,
      forwardFrom: senderLabel(m),
    }
    try { await store.send(forwardTarget.value, body); ok++ }
    catch { failed.push(messageSummary(m)) }
  }
  if (failed.length) flash(`已转发 ${ok} 条；失败 ${failed.length} 条：${failed.slice(0, 3).join('、')}`)
  else flash(`已转发 ${ok} 条`)
  exitSelectMode()
}

async function deleteSelected() {
  const ids = Array.from(selectedIds.value)
  if (!ids.length) return
  if (typeof window !== 'undefined' && !window.confirm('仅删除本机记录，对方仍可见。确定删除？')) return
  let ok = 0
  for (const msgId of ids) {
    const m = store.messages.find(x => x.id === msgId)
    if (!m) continue
    await deleteMessageLocal(m)
    const idx = store.messages.findIndex(x => x.id === msgId)
    if (idx >= 0) store.messages.splice(idx, 1)
    ok++
  }
  flash(`已删除 ${ok} 条（仅本机）`)
  exitSelectMode()
}

async function deleteSingle(id: string) {
  closeTransMenu()
  const m = store.messages.find(x => x.id === id)
  if (!m) return
  if (typeof window !== 'undefined' && !window.confirm('仅删除本机记录，对方仍可见。确定删除？')) return
  await deleteMessageLocal(m)
  const idx = store.messages.findIndex(x => x.id === id)
  if (idx >= 0) store.messages.splice(idx, 1)
  flash('已删除 1 条（仅本机）')
}

function onMessageRecalledEvent(e: Event) {
  const d = (e as CustomEvent).detail as { id?: string; convId?: string } | undefined
  if (!d?.id || d.convId !== id.value) return
  const m = store.messages.find(x => x.id === d.id)
  if (m) { m.recalled = true; m.plaintext = ''; m.media = undefined }
}

/** 翻译一条消息（微信：长按→翻译）。永不翻译命中只提示，不产出译文。 */
async function doTranslate(m: Message) {
  transMenu.value = null
  if (m.type !== 'text' || !m.plaintext) return
  if (checkNeverTranslate(m.plaintext)) return
  if (transBusy.value.has(m.id)) return
  transBusy.value.add(m.id)
  try {
    const allowCloud = localStorage.getItem(CLOUD_CONSENT_KEY) === '1'
    const res = await translateText(m.plaintext, targetLang.value, { allowCloud })
    if (!res.translated) { flash(t('chat.trans.cannot')); return }
    transRecords.value.set(m.id, makeTranslationRecord(m.id, res, targetLang.value, res.detectedFrom))
    transViews.value.set(m.id, 'translated')
    flash(res.engine === 'cloud' ? t('chat.trans.cloud') : t('chat.trans.local'))
  } catch { flash(t('chat.trans.fail')) }
  finally { transBusy.value.delete(m.id) }
}

/** 单条消息切回原文 / 译文。 */
function toggleTransView(m: Message) {
  const cur = transViews.value.get(m.id) || 'original'
  transViews.value.set(m.id, cur === 'translated' ? 'original' : 'translated')
}

/** 长按/右键消息菜单（微信式）。触摸长按 500ms 触发。 */
let pressTimer: number | undefined
function onTouchStart(m: Message, e: TouchEvent) {
  if (selectMode.value) return
  const t = e.touches[0]
  pressTimer = window.setTimeout(() => {
    transMenu.value = { id: m.id, x: t.clientX, y: t.clientY }
  }, 500)
}
function onTouchEnd() { if (pressTimer) { clearTimeout(pressTimer); pressTimer = undefined } }
function onContextMenu(m: Message, e: MouseEvent) {
  e.preventDefault()
  if (selectMode.value) return
  transMenu.value = { id: m.id, x: e.clientX, y: e.clientY }
}
function closeTransMenu() { transMenu.value = null }
function findMessageAndTranslate(msgId: string) {
  closeTransMenu()
  const m = store.messages.find(x => x.id === msgId)
  if (m) void doTranslate(m)
}
async function copyMessage(msgId: string) {
  const m = store.messages.find(x => x.id === msgId)
  if (!m?.plaintext) return
  try {
    await navigator.clipboard.writeText(m.plaintext)
    flash(t('common.copied'))
  } catch { flash(t('chat.copy.fail')) }
}

/** 自动翻译由设置页控制开关；这里在「开启」瞬间做一次批量翻译 + 数据出境确认。 */
async function onAutoTranslateEnabled() {
  if (!autoTranslate.value) return
  for (const m of store.messages) {
    if (m.type === 'text' && m.from !== store.myPub && !transRecords.value.has(m.id)) void doTranslate(m)
  }
}
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const id = computed(() => String(route.params.convId || ''))
const isSelf = computed(() => id.value === store.SELF_CONV)
const fileInput = ref<HTMLInputElement | null>(null)
const directOpen = ref(false)
const directSelected = ref('')
const directState = ref('idle')
const directSending = ref(false)
const directInput = ref<HTMLInputElement | null>(null)
const directStateLabel = computed(() => {
  if (directSending.value) return t('chat.file.transferring')
  return ({ idle: t('chat.file.waitPick'), connecting: t('chat.direct.connecting'), connected: t('chat.direct.connected'), done: t('common.done'), error: t('chat.direct.failed') } as Record<string, string>)[directState.value] || directState.value
})

const draft = ref('')
const showEmoji = ref(false)
const showTools = ref(false)
const toast = ref('')
const recording = ref(false)
const recordingSeconds = ref(0)
const listEl = ref<HTMLElement | null>(null)
let recorder: MediaRecorder | null = null
let recChunks: Blob[] = []
let recStart = 0
let timer: number | undefined

const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👎','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

const myProfileData = ref<{ displayName: string; avatar: string } | null>(null)
const peer = computed(() => store.contactList.find(c => c.pubkey === id.value))
const title = computed(() => isSelf.value
  ? t('home.self')
  : (peer.value ? (peer.value.remark || peer.value.profile?.displayName || t('common.unnamedFriend')) : t('common.unnamedFriend')))

const mutuals = ref<Contact[]>([])
const isGroup = computed(() => (store.groupList || []).some(g => g.id === id.value))
const showMutual = computed(() => !isSelf.value && !isGroup.value && !!peer.value)
// ===== MSG-25 已读回执：只显示自己最后一条消息的状态；不显示“谁在线/谁正在看” =====
const readTable = ref<ReadTable>({})
const lastOwn = computed(() => [...store.messages].reverse().find(m => m.from === store.myPub && !m.recalled) || null)
const readLabel = computed(() => {
  if (!lastOwn.value) return ''
  if (isGroup.value) {
    const n = countReadersAt(readTable.value, store.myPub, lastOwn.value.ts)
    return n > 0 ? `${n} 人已读` : '未读'
  }
  const e = readTable.value[id.value]
  return e && e.msgTs >= lastOwn.value.ts ? '已读' : '未读'
})
let sentReceiptFor = ''

async function refreshReadTable() {
  try { readTable.value = await loadReadTable(id.value) } catch { readTable.value = {} }
}

/** 只在会话前台且收到新消息时回执一次；重复打开/乱序回执由 core 侧幂等。 */
async function maybeSendReadReceipt() {
  if (isSelf.value) return
  // 隐私设置「发送已读回执」关掉后不再发送（对方就看不到你有没有读）
  if (!readPrivacyPrefs().readReceipt) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  const incoming = [...store.messages].reverse().find(m => m.from !== store.myPub && !m.recalled)
  if (!incoming || sentReceiptFor === incoming.id) return
  sentReceiptFor = incoming.id
  try { if (await sendReadReceipt(id.value, incoming.id)) await refreshReadTable() } catch { /* 离线不影响阅读 */ }
}

function onReadReceiptEvent(e: Event) {
  const d = (e as CustomEvent).detail as { convId?: string } | undefined
  if (d?.convId === id.value) void refreshReadTable()
}

async function loadMutualCount() {
  if (!showMutual.value) { mutuals.value = []; return }
  try { mutuals.value = await store.mutualOf(id.value) }
  catch { mutuals.value = [] }
}

function contactName(c: Contact): string {
  return c.profile?.displayName || c.remark || c.pubkey
}
const mutualNames = computed(() => mutuals.value.slice(0, 3).map(contactName).join('、'))

watch(
  () => `${id.value}|${showMutual.value}|${(store.contactList || []).map(c => c.pubkey).join(',')}`,
  () => { void loadMutualCount() },
  { immediate: true },
)

function openMutual() {
  router.push({ path: `/mutual/${id.value}`, query: { from: 'chat' } })
}

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

async function sendHello() { draft.value = t('chat.hello.default'); await sendText() }

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(blob)
  })
}

async function scrollBottom() {
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
}

async function sendText() {
  const text = draft.value.trim()
  if (!text) return
  draft.value = ''
  showEmoji.value = false
  showTools.value = false
  const body: any = { type: 'text', text }
  if (replyDraft.value) body.replyTo = replyDraft.value.id
  try {
    await store.send(id.value, body)
    replyDraft.value = null
  } catch { flash(t('chat.send.failed')); draft.value = text }
  scrollBottom()
}

async function sendEmoji(e: string) {
  showEmoji.value = false
  showTools.value = false
  try { await store.send(id.value, { type: 'emoji', text: e }) } catch { flash(t('chat.send.failed')) }
  scrollBottom()
}

async function onImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const { dataUrl, mime } = await compressImage(file)
    await store.send(id.value, { type: 'image', media: { mime, dataUrl } })
  } catch { flash(t('chat.image.failed')) }
  scrollBottom()
}

async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  let ok = 0
  let failed = 0
  for (const file of files) {
    if (file.size > MAX_CHAT_FILE_BYTES) {
      failed++
      flash(`${t('chat.file.failed')}：${file.name} 超过 25 MB 上限`)
      continue
    }
    try {
      const dataUrl = await blobToDataUrl(file)
      // store.send 的类型声明还没跟上 core 的 file 消息，运行时已支持
      await store.send(id.value, {
        type: 'file',
        media: { mime: file.type || 'application/octet-stream', dataUrl, fileName: file.name }
      } as unknown as Parameters<typeof store.send>[1])
      ok++
    } catch { failed++; /* 单个文件失败不影响其他文件 */ }
  }
  flash(failed ? `已发送 ${ok} 个，失败 ${failed} 个` : (ok ? t('chat.file.sent', { n: ok }) : t('chat.file.failed')))
  scrollBottom()
}

function openDirect() {
  directOpen.value = true
  directSelected.value = ''
  directState.value = 'idle'
  directSending.value = false
  store.resetDirect()
  void store.refresh()
}

async function pickDirectFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  if (!directSelected.value) { flash(t('chat.direct.pickDevice')); return }
  directSending.value = true
  let ok = 0
  for (const file of files) {
    try { await store.directSendFile(file, directSelected.value); ok++ }
    catch { /* 单个失败不影响其余 */ }
  }
  directSending.value = false
  flash(ok ? t('chat.direct.done', { n: ok }) : t('chat.direct.fail'))
}

function deviceName(d: { type: string; name: string }) { return d.name || (d.type === 'phone' ? t('grant.device.phone') : d.type === 'tablet' ? t('grant.device.tablet') : t('grant.device.desktop')) }

function fileSize(dataUrl: string): string {
  const b64 = (dataUrl || '').split(',')[1] || ''
  const bytes = Math.max(0, Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0))
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function toggleRecord() {
  if (recording.value) { recorder?.stop(); return }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    flash(t('chat.record.unsupported')); return
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    recChunks = []
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = ev => { if (ev.data.size > 0) recChunks.push(ev.data) }
    recorder.onstop = async () => {
      if (timer) window.clearInterval(timer)
      stream.getTracks().forEach(t => t.stop())
      recording.value = false
      const durationMs = Math.max(1000, Date.now() - recStart)
      const blob = new Blob(recChunks, { type: recorder?.mimeType || 'audio/webm' })
      if (!blob.size) return
      try {
        const dataUrl = await blobToDataUrl(blob)
        await store.send(id.value, { type: 'voice', media: { mime: blob.type || 'audio/webm', dataUrl, durationMs } })
      } catch { flash(t('chat.voice.failed')) }
      scrollBottom()
    }
    recStart = Date.now()
    recordingSeconds.value = 0
    recorder.start()
    recording.value = true
    timer = window.setInterval(() => (recordingSeconds.value = Math.floor((Date.now() - recStart) / 1000)), 500)
  } catch { flash(t('chat.mic.denied')) }
}

function playVoice(m: Message) {
  if (!m.media?.dataUrl) return
  const a = new Audio(m.media.dataUrl)
  a.play().catch(() => flash(t('chat.play.failed')))
}

function voiceLabel(m: Message): string {
  const s = Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000))
  return t('time.seconds', { n: s })
}

function timeLabel(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 画布 .chat-time：消息区顶部居中一条「今天 09:18」，不是每条消息都挂时间 */
const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = sameDay ? t('time.today') : isYest ? t('time.yesterday') : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

watch(() => store.messages.length, scrollBottom)
watch(() => store.messages.map(m => m.id).join(','), () => { scrollBottom(); void refreshReadTable(); void maybeSendReadReceipt() })
watch(id, () => { sentReceiptFor = '' ; readTable.value = {}; void refreshReadTable(); void maybeSendReadReceipt() })
// 设置页打开自动翻译后，本聊天页对已有消息补一次翻译
watch(autoTranslate, (on) => { if (on) void onAutoTranslateEnabled() })

onMounted(async () => {
  if (typeof window !== 'undefined') {
    window.addEventListener('nochat:message-recalled', onMessageRecalledEvent)
    window.addEventListener('nochat:read-receipt', onReadReceiptEvent)
  }
  if (autoTranslate.value) void onAutoTranslateEnabled()
  store.onDirectState((s) => { directState.value = s })
  if (isSelf.value) void store.refresh()
  try {
    const p = await getProfile(store.myPub)
    myProfileData.value = { displayName: p?.displayName || '', avatar: p?.avatar || '' }
  } catch { /* 还没资料 */ }
  await store.loadMessages(id.value)
  await refreshReadTable()
  scrollBottom()
  void maybeSendReadReceipt()
})
onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('nochat:message-recalled', onMessageRecalledEvent)
    window.removeEventListener('nochat:read-receipt', onReadReceiptEvent)
  }
  if (timer) window.clearInterval(timer)
  if (recorder?.state === 'recording') recorder.stop()
  store.resetDirect()
})
</script>

<template>
  <section class="nc-page nc-page--chat">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ title }}</span>
    </header>

    <button v-if="isSelf && store.directAvailable" class="nc-direct-entry nc-direct-fab" @click="openDirect">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7Z"/></svg>
      {{ t('chat.direct.title') }}
    </button>

    <div v-if="selectMode" class="nc-select-bar">
      <span class="nc-select-bar__count">已选 {{ selectedCount }} 条</span>
      <button type="button" class="nc-select-bar__all" @click="selectAllVisible">{{ allVisibleSelected ? '取消全选' : '全选' }}</button>
    </div>

    <button v-if="showMutual && mutuals.length" type="button" class="nc-mutual-bar" @click="openMutual">
      <NcIcon name="users" :size="14" />
      <span>{{ t('mutual.chatBar', { n: mutuals.length }) }}：{{ mutualNames }}{{ mutuals.length > 3 ? t('mutual.more') : '' }}</span>
      <NcIcon name="chevron-right" :size="14" />
    </button>

    <div ref="listEl" class="nc-chat__messages">
      <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>
      <NcEmptyState
        v-if="!store.messages.length"
        icon="message-square"
        :title="t('chat.empty.title')"
        :action-label="isSelf ? '' : t('chat.sayHello')"
        @action="sendHello"
      />
      <div v-for="m in store.messages" :key="m.id" :id="'msg-' + m.id" class="nc-msg"
        :class="{ 'nc-msg--self': m.from === store.myPub, 'nc-msg--selecting': selectMode }"
        @click="selectMode && toggleSelect(m.id)"
        @contextmenu="onContextMenu(m, $event)" @touchstart.passive="onTouchStart(m, $event)"
        @touchend.passive="onTouchEnd" @touchcancel.passive="onTouchEnd">
        <span class="nc-avatar nc-avatar--sm">
          <img v-if="m.from === store.myPub && myProfileData?.avatar" :src="myProfileData.avatar" alt="" />
          <img v-else-if="m.from !== store.myPub && peer?.profile?.avatar" :src="peer.profile.avatar" alt="" />
          <template v-else>{{ m.from === store.myPub ? (myProfileData?.displayName || t('me.title')).slice(0, 1) : title.slice(0, 1) }}</template>
        </span>
        <span v-if="selectMode" class="nc-select-check" :class="{ 'is-on': selectedIds.has(m.id) }" @click.stop="toggleSelect(m.id)" aria-hidden="true">
          <svg v-if="selectedIds.has(m.id)" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4 4L19 7"/></svg>
        </span>
        <div class="nc-msg__body">
          <span v-if="selectMode" class="nc-msg__select-hit" @click.stop="toggleSelect(m.id)"></span>
          <!-- 画布 .mname：只有对方的消息显示名字；自己的气泡不挂名字（时间在顶部 chat-time） -->
          <div v-if="m.from !== store.myPub" class="nc-msg__sender">{{ title }}</div>
          <!-- 已撤回：保留时间与气泡位置，不显示原文/媒体 -->
          <div v-if="m.recalled" class="nc-bubble nc-bubble--recalled">
            <span>{{ m.from === store.myPub ? '你撤回了一条消息' : '对方撤回了一条消息' }}</span>
            <span class="nc-recall-time">{{ timeLabel(m.ts) }}</span>
          </div>
          <template v-else>
            <!-- 引用块：原消息撤回时显示提示；点击跳到原消息 -->
            <button v-if="m.replyTo" type="button" class="nc-quote" @click.stop="jumpToMessage(m.replyTo!)">
              <span class="nc-quote__bar"></span>
              <span class="nc-quote__text">{{ replySourceText(m) }}</span>
            </button>
            <!-- 转发小标 + 原作者摘要 -->
            <div v-if="m.forwarded" class="nc-fwd-tag">
              <span class="nc-fwd-badge">转发</span>
              <span v-if="m.forwardFrom" class="nc-fwd-from">{{ m.forwardFrom }}</span>
            </div>
            <!-- text（长按可翻译，1:1 微信：气泡内译文细线分隔 + 原文/译文切换） -->
            <div v-if="m.type === 'text'" class="nc-bubble" :class="{ 'nc-bubble--forwarded': m.forwarded }">
              <div>{{ m.plaintext }}</div>
              <template v-if="transRecords.has(m.id) && transViews.get(m.id) !== 'original'">
                <div class="nc-bubble__trans">
                  <div class="nc-bubble__trans-text">{{ transRecords.get(m.id)!.text }}</div>
                  <div class="nc-bubble__trans-toggle">
                    <button class="is-on">{{ t('chat.trans.label') }}</button>
                    <button @click.stop="transViews.set(m.id, 'original')">{{ t('chat.trans.original') }}</button>
                  </div>
                </div>
              </template>
              <button v-else-if="transRecords.has(m.id)" class="nc-bubble__show-trans" @click.stop="transViews.set(m.id, 'translated')">{{ t('chat.trans.show') }}</button>
            </div>
            <!-- emoji -->
            <div v-else-if="m.type === 'emoji'" class="nc-bubble nc-bubble--emoji">{{ m.plaintext }}</div>
            <!-- image -->
            <div v-else-if="m.type === 'image'" class="nc-bubble nc-bubble--image">
              <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" :alt="t('group.chat.imageAlt')" />
              <span v-else>{{ t('chat.image.placeholder') }}</span>
            </div>
            <!-- file -->
            <a v-else-if="m.type === 'file' && m.media?.dataUrl" class="nc-bubble nc-file"
              :href="m.media.dataUrl" :download="m.media.fileName || t('chat.file.defaultName')">
              <span class="nc-file__icon">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>
              </span>
              <span class="nc-file__body">
                <span class="nc-file__name">{{ m.media.fileName || t('chat.file.defaultName') }}</span>
                <span class="nc-file__size">{{ fileSize(m.media.dataUrl) }} · {{ t('chat.file.tapSave') }}</span>
              </span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v3h16v-3"/></svg>
            </a>
            <div v-else-if="m.type === 'file'" class="nc-bubble">{{ m.media?.fileName || t('chat.file.placeholder') }}</div>
            <!-- voice -->
            <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click.stop="playVoice(m)">
              <span class="nc-voice__play">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
              </span>
              <span>{{ voiceLabel(m) }}</span>
            </button>
            <div v-else class="nc-bubble">{{ m.plaintext || t('chat.msg.placeholder') }}</div>
          </template>
          <span v-if="m.from === store.myPub && lastOwn && m.id === lastOwn.id" class="nc-read-state">{{ readLabel }}</span>
        </div>
      </div>
    </div>

    <div v-if="!selectMode" class="nc-compose">
      <div v-if="replyDraft" class="nc-reply-bar">
        <span class="nc-reply-bar__line"></span>
        <span class="nc-reply-bar__text">引用 {{ senderLabel(replyDraft) }}：{{ messageSummary(replyDraft) }}</span>
        <button type="button" class="nc-reply-bar__close" aria-label="取消引用" @click="replyDraft = null">×</button>
      </div>
      <div v-if="recording" class="nc-compose__recording">{{ t('chat.recording.hint', { n: recordingSeconds }) }}</div>
      <div class="nc-compose__row">
        <button class="nc-icon-btn" :class="{ 'nc-u-danger': recording }" :aria-label="t('aria.voice')" @click="toggleRecord">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>
        </button>
        <textarea v-model="draft" class="nc-compose__input" rows="1" :placeholder="t('chat.input.placeholder')"
          @keydown.enter.exact.prevent="sendText" />
        <button class="nc-icon-btn" :aria-label="t('aria.emoji')" @click="showEmoji = !showEmoji; showTools = false">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.9 1.1 2.1 1.7 3.5 1.7s2.6-.6 3.5-1.7"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>
        </button>
        <button class="nc-icon-btn" aria-label="更多功能" :aria-expanded="showTools ? 'true' : 'false'" @click="showTools = !showTools; showEmoji = false">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>
        </button>
        <button v-if="draft.trim()" class="nc-btn nc-btn--primary nc-btn--sm" @click="sendText">{{ t('chat.send') }}</button>
      </div>
      <div v-if="showTools" class="nc-compose__tools">
        <label class="nc-compose__tool nc-u-cursor">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg>
          <span>{{ t('aria.image') }}</span>
          <input type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
        </label>
        <label class="nc-compose__tool nc-u-cursor">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.6 12.3 20.7a5 5 0 0 1-7.1-7.1l9.2-9.2a3.3 3.3 0 1 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l8.5-8.5"/></svg>
          <span>{{ t('aria.file') }}</span>
          <input ref="fileInput" type="file" multiple class="nc-u-hidden" @change="onFiles" />
        </label>
      </div>      <div v-if="showEmoji" class="nc-emoji-panel">
        <button v-for="e in EMOJIS" :key="e" @click="sendEmoji(e)">{{ e }}</button>
      </div>
    </div>
    <div v-if="selectMode" class="nc-select-actions">
      <button type="button" class="nc-select-actions__danger" @click="deleteSelected">删除</button>
      <button type="button" @click="openBatchForward">转发</button>
      <button type="button" @click="exitSelectMode">取消</button>
    </div>
    <!-- 直连传文件：同一 WiFi 下设备间直连，不经服务器 -->
    <div v-if="directOpen" class="nc-overlay" @click.self="directOpen = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title nc-sheet__title--row">
          {{ t('chat.direct.title') }}
          <NcInfoTip :title="t('tip.chat.direct.title')" :body="t('tip.chat.direct.body')" />
        </div>

        <NcEmptyState v-if="!store.deviceList.length" :title="t('chat.direct.noDevice')" size="compact" />
        <template v-else>
          <div class="nc-direct-devices">
            <button v-for="d in store.deviceList" :key="d.id" class="nc-direct-device"
              :class="{ 'nc-direct-device--on': directSelected === d.id }" @click="directSelected = d.id">
              <span class="nc-device__icon">
                <svg v-if="d.type === 'phone'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>
                <svg v-else-if="d.type === 'tablet'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="2" width="16" height="20" rx="3"/><path d="M11 18h2"/></svg>
                <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>
              </span>
              <span class="nc-direct-device__name">{{ deviceName(d) }}</span>
              <svg v-if="directSelected === d.id" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m5 13 4 4L19 7"/></svg>
            </button>
          </div>
          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-3" :disabled="!directSelected || directSending" @click="directInput?.click()">
            {{ t('chat.pickFiles') }}
          </button>
          <input ref="directInput" type="file" multiple class="nc-u-hidden" @change="pickDirectFiles" />
          <p class="nc-hint nc-u-hint-flush nc-u-mt-3">{{ t('chat.status.label') }}{{ directStateLabel }}</p>
        </template>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="directOpen = false">{{ t('common.close') }}</button>
      </div>
    </div>

    <!-- 转发会话选择器：复用 store 的会话数据 -->
    <div v-if="forwardOpen" class="nc-overlay" @click.self="forwardOpen = false">
      <div class="nc-sheet nc-forward-sheet">
        <div class="nc-sheet__title">转发到</div>
        <div v-if="!forwardConversations.length" class="nc-hint">暂无可转发的会话</div>
        <div v-else class="nc-forward-list">
          <button v-for="c in forwardConversations" :key="c.id" type="button" class="nc-forward-item"
            :class="{ 'is-on': forwardTarget === c.id }" @click="forwardTarget = c.id">
            <span class="nc-forward-item__name">{{ c.name }}</span>
            <span class="nc-forward-item__kind">{{ c.kind === 'group' ? '群聊' : '好友' }}</span>
          </button>
        </div>
        <div class="nc-forward-actions">
          <button type="button" class="nc-btn nc-btn--ghost" @click="forwardOpen = false">取消</button>
          <button type="button" class="nc-btn nc-btn--primary" :disabled="!forwardTarget" @click="confirmForward">确认转发</button>
        </div>
      </div>
    </div>

    <!-- 长按/右键消息菜单（微信式） -->
    <div v-if="transMenu" class="nc-trans-menu-overlay" @click="closeTransMenu" @contextmenu.prevent="closeTransMenu">
      <div class="nc-trans-menu" :style="{ left: transMenu.x + 'px', top: transMenu.y + 'px' }" @click.stop>
        <template v-if="menuMessage && !menuMessage.recalled">
          <button @click="copyMessage(transMenu.id); closeTransMenu()">{{ t('common.copy') }}</button>
          <button v-if="menuMessage.type === 'text'" class="nc-trans-menu__hi" @click="findMessageAndTranslate(transMenu!.id)">{{ t('chat.trans.short') }}</button>
          <button @click="startQuote(transMenu.id)">引用</button>
          <button @click="openForward(transMenu.id)">转发</button>
          <button @click="startMulti(transMenu.id)">多选</button>
          <button v-if="menuMessage.from === store.myPub && !recallExpired(menuMessage)" @click="doRecall(menuMessage!)">撤回</button>
          <div v-else-if="recallExpired(menuMessage)" class="nc-trans-menu__hint">超过 2 分钟，无法撤回</div>
        </template>
        <button class="nc-u-danger" @click="deleteSingle(transMenu.id)">删除</button>
        <button @click="closeTransMenu()">取消</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 批次2视觉接线 */

/* #1105：气泡样式统一走 theme.css 的 AgentChat 同款（不再局部覆盖成灰底方泡） */
.nc-page--chat .nc-chat__time { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
/* #1093：页眉不放图标；直连传文件入口改为会话页右下角悬浮按钮 */
.nc-page--chat { position: relative; }
.nc-page--chat .nc-direct-fab { position: absolute; right: 14px; bottom: calc(118px + var(--safe-bottom, 0px)); z-index: 5; padding: 7px 12px; font-size: var(--font-sm); background: var(--surface); box-shadow: 0 4px 14px rgba(0, 0, 0, .12); }


.nc-mutual-bar {
  display: flex; align-items: center; justify-content: center; gap: var(--space-1);
  flex: none; width: 100%; height: 28px; padding: 0 var(--space-3);
  border: 0; border-bottom: 1px solid var(--border);
  background: var(--surface-tint); color: var(--text-secondary);
  font-size: var(--font-xs); cursor: pointer;
}
.nc-mutual-bar span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ===== 消息能力包（批次 1）===== */
.nc-msg__body { position: relative; }
.nc-read-state { display: block; margin-top: 4px; text-align: right; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.nc-msg__select-hit { position: absolute; top: 0; right: 0; bottom: 0; left: 0; z-index: 3; cursor: pointer; }
.nc-select-check {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  width: 22px; height: 22px; margin-right: 4px; border-radius: 50%;
  border: 1.5px solid var(--border-strong, var(--border)); background: var(--surface, #fff);
  color: #fff; cursor: pointer;
}
.nc-select-check.is-on { background: var(--primary, #087BFA); border-color: var(--primary, #087BFA); }
.nc-select-bar {
  display: flex; align-items: center; justify-content: space-between; flex: none;
  padding: 8px var(--space-3); border-bottom: 1px solid var(--border);
  background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-sm);
}
.nc-select-bar__count { font-weight: 600; color: var(--text); }
.nc-select-bar__all { border: 0; background: transparent; color: var(--primary, #087BFA); cursor: pointer; font-size: var(--font-sm); }
.nc-bubble--recalled {
  display: flex; align-items: center; gap: 8px;
  color: var(--text-secondary); font-size: var(--font-xs);
  background: var(--bg-subtle); border: 1px dashed var(--border);
}
.nc-recall-time { color: var(--text-tertiary); }
.nc-quote {
  display: flex; align-items: stretch; gap: 6px; max-width: 72%; margin-bottom: 4px;
  padding: 4px 8px; border: 0; border-radius: 6px; text-align: left; cursor: pointer;
  background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-xs);
}
.nc-quote__bar { width: 3px; border-radius: 2px; background: var(--primary, #087BFA); flex: none; }
.nc-quote__text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-fwd-tag { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; font-size: var(--font-xs); color: var(--text-tertiary); }
.nc-fwd-badge {
  display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 4px;
  background: var(--surface-tint); color: var(--text-secondary); font-size: calc(11px * var(--font-scale));
}
.nc-fwd-from { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-bubble--forwarded { border-left: 3px solid var(--border-strong, var(--border)); }
.nc-trans-menu__hint { padding: 6px 12px; color: var(--text-tertiary); font-size: var(--font-xs); white-space: nowrap; }
.nc-reply-bar {
  display: flex; align-items: center; gap: 6px; padding: 6px var(--space-3);
  border-bottom: 1px solid var(--border); background: var(--surface-tint); font-size: var(--font-xs);
}
.nc-reply-bar__line { width: 3px; height: 16px; border-radius: 2px; background: var(--primary, #087BFA); flex: none; }
.nc-reply-bar__text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
.nc-reply-bar__close { border: 0; background: transparent; color: var(--text-tertiary); font-size: calc(18px * var(--font-scale)); line-height: 1; cursor: pointer; padding: 0 4px; }
.nc-select-actions {
  display: flex; align-items: center; justify-content: space-around; flex: none;
  padding: 10px var(--space-3); border-top: 1px solid var(--border); background: var(--surface, #fff);
}
.nc-select-actions button { border: 0; background: transparent; color: var(--text); font-size: var(--font-sm); cursor: pointer; padding: 6px 14px; }
.nc-select-actions__danger { color: var(--danger, #e5484d) !important; }
.nc-forward-sheet { max-height: 70vh; display: flex; flex-direction: column; }
.nc-forward-list { display: flex; flex-direction: column; gap: 4px; overflow-y: auto; margin-top: 8px; }
.nc-forward-item {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px;
  background: transparent; color: var(--text); text-align: left; cursor: pointer;
}
.nc-forward-item.is-on { border-color: var(--primary, #087BFA); background: var(--surface-tint); }
.nc-forward-item__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-forward-item__kind { flex: none; color: var(--text-tertiary); font-size: var(--font-xs); }
.nc-forward-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
/* 聊天输入区（微信式）：整行输入优先，图片/文件收进「+」工具面板，不再与输入框挤一行 */
.nc-compose { padding: 4px 8px calc(var(--safe-bottom) + 4px); }
.nc-compose__row { gap: 6px; min-height: 52px; }
.nc-compose__row .nc-icon-btn { flex: 0 0 36px; min-width: 36px; min-height: 40px; padding: 0; }
.nc-compose__row .nc-btn { flex: none; padding: 0 12px; min-height: 36px; white-space: nowrap; }
.nc-compose__input { min-width: 0; height: 38px; min-height: 38px; padding: 8px 12px; font-size: calc(15px * var(--font-scale)); line-height: 1.4; box-sizing: border-box; scrollbar-width: none; -ms-overflow-style: none; }
.nc-compose__input::-webkit-scrollbar { display: none; width: 0; height: 0; }
.nc-compose__tools { display: flex; align-items: center; gap: 18px; padding: 12px 4px 8px; border-top: 1px solid var(--row-line); }
.nc-compose__tool { display: inline-flex; flex-direction: column; align-items: center; gap: 4px; min-width: 48px; color: var(--text-secondary); font-size: calc(11px * var(--font-scale)); cursor: pointer; }
.nc-sheet__title--row { display: flex; align-items: center; gap: 6px; }
</style>



