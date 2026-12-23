<script setup lang="ts">
import InputContextMenu from '../components/InputContextMenu.vue'
import { filesFromPasteEvent, readClipboardImageFile } from '../core/clipboard'
import { useInputContextMenu } from '../composables/useInputContextMenu'
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
import AttachmentViewer from '../components/AttachmentViewer.vue'
import { placeContextMenu } from '../core/context-menu'
import { readChatDraft, writeChatDraft, clearChatDraft, formatMessageSummary } from '../core/attachment'
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { compressImage } from '../core/image'
import { getProfile } from '../core/db'
import { recallMessage, deleteMessageLocal, RECALL_WINDOW_MS, sendReadReceipt } from '../core/chat'
import { locateCurrentPlace } from '../core/meet-location'
import { mapTilePrimary, mapTileFallback, openMapUrl, formatCoord } from '../core/location-map'
import { saveMyProfileSnapshot } from '../core/profile-cache'
import { loadReadTable, countReadersAt, type ReadTable } from '../core/read-receipts'
import { readPrivacyPrefs } from '../core/privacy-prefs'
import type { Contact, Message, LocationPayload } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import {
  translateText, makeTranslationRecord, checkNeverTranslate,
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang, type TranslationRecord,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'

const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024
const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

// 翻译偏好来自共享单例（设置在「我 → 设置」里改，这里只读取生效）
const { autoTranslate, targetLang, setAutoTranslate } = useTranslatePrefs()

// ===== 聊天内容翻译（1:1 复刻微信「翻译消息」，基于 09 规格核心层） =====
// 译文只增不改：独立派生记录，不写回 store.messages、不进协议/中继。
type TransView = 'translated' | 'original'
const transRecords = ref<Map<string, TranslationRecord>>(new Map())
const transViews = ref<Map<string, TransView>>(new Map())
const transBusy = ref<Set<string>>(new Set())
const transMenu = ref<{ id: string; x: number; y: number } | null>(null)
const transMenuEl = ref<HTMLElement | null>(null)

// ===== 消息能力包（批次 1）：多选 / 转发 / 引用 / 撤回 / 本机删除 =====
const selectMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())
const forwardOpen = ref(false)
const forwardTarget = ref('')
const replyDraft = ref<Message | null>(null)
const deleteTarget = ref<string[] | null>(null)

const menuMessage = computed(() => transMenu.value ? store.messages.find(m => m.id === transMenu.value!.id) : undefined)
const selectedCount = computed(() => selectedIds.value.size)
const allVisibleSelected = computed(() => store.messages.length > 0 && store.messages.every(m => selectedIds.value.has(m.id)))

const forwardConversations = computed(() => [
  ...(store.contactList || []).map(c => ({ id: c.pubkey, name: contactName(c), kind: 'dm' as const })),
  ...(store.groupList || []).map(g => ({ id: g.id, name: g.name || t('group.defaultName'), kind: 'group' as const })),
])

function senderLabel(m: Message): string {
  if (m.from === store.myPub) return t('chat.fromMe')
  const c = (store.contactList || []).find(x => x.pubkey === m.from)
  return storeProfile(m.from)?.displayName || c?.profile?.displayName || c?.remark || m.from.slice(0, 8)
}

function messageSummary(m: Message): string {
  const text = formatMessageSummary(m, { translator: (key: string) => (t as (k: string) => string)(key) })
  return text.length > 50 ? text.slice(0, 50) : text
}

function replySource(m: Message): Message | undefined {
  return m.replyTo ? store.messages.find(x => x.id === m.replyTo) : undefined
}

function replySourceText(m: Message): string {
  const src = replySource(m)
  if (!src) return t('chat.summary.unavailable')
  if (src.recalled) return t('chat.summary.recalled')
  return t('chat.reply.bar', { name: senderLabel(src), text: messageSummary(src) })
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
  if (!canRecall(m)) { flash(t('chat.recall.tooLate')); return }
  try {
    const ok = await recallMessage(m)
    flash(ok ? t('chat.recall.done') : t('chat.recall.failed'))
  } catch { flash(t('chat.recall.failed')) }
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
  if (!selectedIds.value.size) { flash(t('chat.select.empty')); return }
  forwardTarget.value = ''
  forwardOpen.value = true
}

async function confirmForward() {
  if (!forwardTarget.value) { flash(t('chat.forward.pick')); return }
  const ids = Array.from(selectedIds.value)
  if (!ids.length) return
  forwardOpen.value = false
  let ok = 0
  const failed: string[] = []
  for (const msgId of ids) {
    const m = store.messages.find(x => x.id === msgId)
    if (!m || m.recalled) { failed.push(m ? messageSummary(m) : t('chat.summary.deleted')); continue }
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
  if (failed.length) flash(t('chat.forward.partial', { n: ok, m: failed.length, list: failed.slice(0, 3).join('、') }))
  else flash(t('chat.forward.done', { n: ok }))
  exitSelectMode()
}

function requestDelete(ids: string[]) {
  if (!ids.length) return
  closeTransMenu()
  deleteTarget.value = ids
}

function deleteSelected() {
  requestDelete(Array.from(selectedIds.value))
}

function deleteSingle(msgId: string) {
  requestDelete([msgId])
}

async function confirmDelete() {
  const ids = deleteTarget.value || []
  deleteTarget.value = null
  let ok = 0
  for (const msgId of ids) {
    const m = store.messages.find(x => x.id === msgId)
    if (!m) continue
    await deleteMessageLocal(m)
    const idx = store.messages.findIndex(x => x.id === msgId)
    if (idx >= 0) store.messages.splice(idx, 1)
    ok++
  }
  if (ok) flash(t('chat.delete.done', { n: ok }))
  exitSelectMode()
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

/** 长按/右键消息菜单（微信式）。触摸长按 500ms 触发；菜单固定于视口，越界时自动翻转并钳制。 */
const MENU_MARGIN = 8
let pressTimer: number | undefined
let pressStart = { x: 0, y: 0 }
let menuSeq = 0
/** 菜单定位用真实可视视口（兼容移动端地址栏收缩、软键盘与 pinch zoom）。 */
function menuViewport() {
  if (typeof window === 'undefined') return { width: 1024, height: 768 }
  const docEl = document.documentElement
  const vv = window.visualViewport
  const vw = Math.min(window.innerWidth, docEl?.clientWidth || window.innerWidth, vv?.width || window.innerWidth)
  const vh = Math.min(window.innerHeight, docEl?.clientHeight || window.innerHeight, vv?.height || window.innerHeight)
  return { width: Math.max(0, vw), height: Math.max(0, vh) }
}
async function openTransMenu(msgId: string, x: number, y: number) {
  const seq = ++menuSeq
  transMenu.value = { id: msgId, x, y }
  await nextTick()
  if (seq !== menuSeq || !transMenu.value) return
  const el = transMenuEl.value
  if (!el) return
  const w = el.offsetWidth || 120
  const h = el.offsetHeight || 220
  const { width: vw, height: vh } = menuViewport()
  // 与系统右键菜单一致：首选点击点右下方；右/下放不下则翻到左侧/上方；最后钳制在视口安全边距内。
  const pos = placeContextMenu({ x, y, width: w, height: h, viewportWidth: vw, viewportHeight: vh, margin: MENU_MARGIN })
  if (seq !== menuSeq) return
  transMenu.value = { id: msgId, x: pos.x, y: pos.y }
}
function onTouchStart(m: Message, e: TouchEvent) {
  if (selectMode.value) return
  const pt = e.touches[0] || e.changedTouches[0]
  if (!pt) return
  pressStart = { x: pt.clientX, y: pt.clientY }
  if (pressTimer) window.clearTimeout(pressTimer)
  pressTimer = window.setTimeout(() => {
    pressTimer = undefined
    // 图片长按直接进入大图页（在那里可保存/分享），其它消息仍走微信式操作菜单。
    if (m.type === 'image') { openAttachment(m); return }
    void openTransMenu(m.id, pressStart.x, pressStart.y)
  }, 500)
}
function onTouchMove(e: TouchEvent) {
  if (!pressTimer) return
  const pt = e.touches[0] || e.changedTouches[0]
  if (!pt) return
  if (Math.abs(pt.clientX - pressStart.x) > 10 || Math.abs(pt.clientY - pressStart.y) > 10) {
    window.clearTimeout(pressTimer)
    pressTimer = undefined
  }
}
function onTouchEnd() { if (pressTimer) { window.clearTimeout(pressTimer); pressTimer = undefined } }
function onContextMenu(m: Message, e: MouseEvent) {
  e.preventDefault()
  if (selectMode.value) return
  void openTransMenu(m.id, e.clientX, e.clientY)
}
function closeTransMenu() { menuSeq++; transMenu.value = null }
function onMenuViewportChange() { if (transMenu.value) closeTransMenu() }
function openAttachment(m: Message) {
  closeTransMenu()
  if (selectMode.value) { toggleSelect(m.id); return }
  if (!m.media?.dataUrl) {
    flash(m.type === 'image' ? t('chat.image.placeholder') : t('chat.file.placeholder'))
    return
  }
  viewer.value = {
    dataUrl: m.media.dataUrl,
    mime: m.media.mime || '',
    fileName: m.media.fileName || '',
    isImage: m.type === 'image',
  }
}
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
const inputEl = ref<HTMLTextAreaElement | null>(null)
const {
  visible: inputMenuVisible, x: inputMenuX, y: inputMenuY,
  hasSelection: inputMenuHasSelection, canPaste: inputMenuCanPaste,
  open: openInputMenu, close: closeInputMenu,
  copy: copyInput, cut: cutInput, paste: pasteInput, selectAll: selectAllInput
} = useInputContextMenu(() => inputEl.value)
const showEmoji = ref(false)
const showTools = ref(false)
const toolPage = ref(0)
const voiceMode = ref(false)
let composing = false
let lastCompositionEnd = 0
const INPUT_MIN_HEIGHT = 40
const INPUT_MAX_HEIGHT = 120
const RECORD_CANCEL_DISTANCE = 56
const sending = ref(false)
const followBottom = ref(true)

/** 输入框随内容自动增高（40px → 120px），超过上限后才允许内部滚动，滚动条始终隐藏 */
function autoResize() {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  const needed = el.scrollHeight > 0 ? el.scrollHeight + 2 : INPUT_MIN_HEIGHT
  const next = Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, needed))
  el.style.height = `${next}px`
  el.style.overflowY = needed > INPUT_MAX_HEIGHT ? 'auto' : 'hidden'
}

function onCompositionStart() { composing = true }
function onCompositionEnd() {
  composing = false
  lastCompositionEnd = Date.now()
  void nextTick(autoResize)
}

/** 微信手感：Enter 发送、Shift+Enter 换行；输入法组合期（含 Safari 的 229）只确认候选词 */
function onInputKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter') return
  if (e.isComposing || composing || e.keyCode === 229 || Date.now() - lastCompositionEnd < 80) return
  if (e.shiftKey) return
  e.preventDefault()
  void sendText()
}

function onDraftInput(e?: Event) {
  const el = e?.target as HTMLTextAreaElement | null
  const value = el && typeof el.value === 'string' ? el.value : draft.value
  if (value.trim()) {
    showEmoji.value = false
    showTools.value = false
  }
  autoResize()
}

watch(draft, value => {
  writeChatDraft(id.value, value)
  void nextTick(autoResize)
})
const viewer = ref<{ dataUrl: string; mime: string; fileName: string; isImage: boolean } | null>(null)
const toast = ref('')
const recording = ref(false)
const recordingSeconds = ref(0)
const recordCancelling = ref(false)
const listEl = ref<HTMLElement | null>(null)
let recorder: MediaRecorder | null = null
let recChunks: Blob[] = []
let recStart = 0
let timer: number | undefined
let recPointerId: number | null = null
let recPointerY = 0
let recAbort = false
let recCancelled = false
let recStream: MediaStream | null = null

const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👎','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

const myProfileData = ref<{ displayName: string; avatar: string } | null>(null)
const peer = computed(() => store.contactList.find(c => c.pubkey === id.value))
const title = computed(() => {
  if (isSelf.value) return t('home.self')
  const groupNow = (store.groupList || []).find(g => g.id === id.value)
  if (groupNow) return groupNow.name || t('group.defaultName')
  const prof = storeProfile(id.value)
  return peer.value
    ? (peer.value.remark || prof?.displayName || peer.value.profile?.displayName || t('common.unnamedFriend'))
    : (prof?.displayName || t('common.unnamedFriend'))
})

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
    return n > 0 ? t('chat.read.groupCount', { n }) : t('chat.read.unread')
  }
  const e = readTable.value[id.value]
  return e && e.msgTs >= lastOwn.value.ts ? t('chat.read.done') : t('chat.read.unread')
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

function onListScroll() {
  const el = listEl.value
  if (!el) return
  followBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 60
}

/** 只有用户处在“跟随最新消息”位置时才滚动；自己发送或切换会话时强制滚到底部 */
async function scrollBottom(force = false) {
  await nextTick()
  if (force) followBottom.value = true
  const el = listEl.value
  if (el && followBottom.value) el.scrollTop = el.scrollHeight
}

function focusInput() {
  const el = inputEl.value
  if (!el) return
  try {
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  } catch { /* 某些环境不支持选区 */ }
}

/** 发送失败时只在草稿仍为空的情况下回填，避免覆盖用户刚输入的新内容 */
function restoreDraft(text: string) {
  if (draft.value) return
  draft.value = text
  void nextTick(() => { autoResize(); focusInput() })
}

async function sendText() {
  const text = draft.value.trim()
  if (!text || sending.value) return
  sending.value = true
  const quoted = replyDraft.value
  draft.value = ''
  clearChatDraft(id.value)
  void nextTick(autoResize)
  showEmoji.value = false
  showTools.value = false
  const body: any = { type: 'text', text }
  if (quoted) body.replyTo = quoted.id
  try {
    await store.send(id.value, body)
    if (replyDraft.value === quoted) replyDraft.value = null
    await scrollBottom(true)
  } catch {
    flash(t('chat.send.failed'))
    restoreDraft(text)
  } finally {
    sending.value = false
  }
}

async function sendEmoji(e: string) {
  if (sending.value) return
  sending.value = true
  showEmoji.value = false
  showTools.value = false
  try {
    await store.send(id.value, { type: 'emoji', text: e })
    await scrollBottom(true)
  } catch {
    flash(t('chat.send.failed'))
  } finally {
    sending.value = false
  }
}

async function onPaste(e: ClipboardEvent) {
  const files = filesFromPasteEvent(e)
  const pastedImage = files.length ? null : await readClipboardImageFile()
  if (pastedImage) files.push(pastedImage)
  const images = files.filter(f => /^image\//i.test(f.type))
  if (!images.length) return
  e.preventDefault()
  closeInputMenu()
  for (const file of images) {
    await onImage({ target: { files: [file], value: '' } } as unknown as Event)
  }
}
async function onImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || sending.value) return
  sending.value = true
  try {
    const { dataUrl, mime } = await compressImage(file)
    await store.send(id.value, { type: 'image', media: { mime, dataUrl } })
    await scrollBottom(true)
  } catch {
    flash(t('chat.image.failed'))
  } finally {
    sending.value = false
  }
}

async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length || sending.value) return
  sending.value = true
  let ok = 0
  let failed = 0
  try {
    for (const file of files) {
      if (file.size > MAX_CHAT_FILE_BYTES) {
        failed++
        flash(t('chat.file.tooLarge', { name: file.name }))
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
      } catch { failed++ /* 单个文件失败不影响其他文件 */ }
    }
    flash(failed ? t('chat.file.partial', { n: ok, m: failed }) : (ok ? t('chat.file.sent', { n: ok }) : t('chat.file.failed')))
    if (ok) await scrollBottom(true)
  } finally {
    sending.value = false
  }
}

function toggleVoiceMode() {
  voiceMode.value = !voiceMode.value
  showEmoji.value = false
  showTools.value = false
  if (!voiceMode.value) void nextTick(() => inputEl.value?.focus())
}

function startCall(video: boolean) {
  if (isSelf.value) { flash(t('chatDetail.selfNoCall')); return }
  router.push(`/call/${id.value}${video ? '?video=1' : ''}`)
}

async function shareLocation() {
  try {
    const place = await locateCurrentPlace()
    await store.send(id.value, {
      type: 'text',
      text: t('chat.tools.locationShare', { area: place.name }),
      location: { lat: place.lat, lng: place.lng, name: place.name }
    })
    showTools.value = false
    await scrollBottom(true)
  } catch { flash(t('meet.setup.locateFail')) }
}

function mapSrc(loc: LocationPayload): string { return mapTilePrimary(loc) }
function onMapError(e: Event, loc: LocationPayload) {
  const img = e.target as HTMLImageElement | null
  if (!img || img.dataset.fallback === '1') return
  img.dataset.fallback = '1'
  img.src = mapTileFallback(loc)
}
function openLocation(loc: LocationPayload) {
  try { window.open(openMapUrl(loc), '_blank', 'noopener,noreferrer') } catch { /* 浏览器拦截则忽略 */ }
}
function coordText(loc: LocationPayload): string { return formatCoord(loc) }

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

function stopMicTracks() {
  if (timer) { window.clearInterval(timer); timer = undefined }
  if (recStream) {
    try { recStream.getTracks().forEach(t => t.stop()) } catch { /* 已停止 */ }
    recStream = null
  }
  recording.value = false
  recordCancelling.value = false
}

function stopRecord(cancel: boolean) {
  recCancelled = cancel
  if (timer) { window.clearInterval(timer); timer = undefined }
  const r = recorder
  if (r && r.state !== 'inactive') {
    try { r.stop() } catch { recorder = null; stopMicTracks() }
    return
  }
  recorder = null
  stopMicTracks()
}

function releaseRecPointer(e?: PointerEvent) {
  if (e) {
    try { (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId) } catch { /* 没捕获过 */ }
  }
  recPointerId = null
}

/** 微信式按住说话：按下开始录音，上滑超过阈值进入取消态，松开未取消才发送 */
async function onRecordPointerDown(e: PointerEvent) {
  if (sending.value || recording.value || recPointerId !== null) return
  if (e.button !== undefined && e.button !== 0) return
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    flash(t('chat.record.unsupported'))
    return
  }
  e.preventDefault()
  recPointerId = e.pointerId
  recPointerY = e.clientY
  recAbort = false
  recCancelled = false
  recordCancelling.value = false
  recordingSeconds.value = 0
  try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* 旧浏览器忽略 */ }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null)
  if (!stream) { releaseRecPointer(); flash(t('chat.mic.denied')); return }
  // 等待授权期间用户已松手/取消：立刻释放麦克风，不开始录音
  if (recAbort || recPointerId === null) {
    try { stream.getTracks().forEach(t => t.stop()) } catch { /* 已停止 */ }
    return
  }
  recStream = stream
  recChunks = []
  try {
    const mr = new MediaRecorder(stream)
    recorder = mr
    mr.ondataavailable = ev => { if (ev.data.size > 0) recChunks.push(ev.data) }
    mr.onstop = async () => {
      if (timer) { window.clearInterval(timer); timer = undefined }
      const cancelled = recCancelled
      recorder = null
      if (recStream) {
        try { recStream.getTracks().forEach(t => t.stop()) } catch { /* 已停止 */ }
        recStream = null
      }
      recording.value = false
      recordCancelling.value = false
      if (cancelled) return
      const durationMs = Math.max(1000, Date.now() - recStart)
      const blob = new Blob(recChunks, { type: mr.mimeType || 'audio/webm' })
      if (!blob.size) return
      try {
        const dataUrl = await blobToDataUrl(blob)
        await store.send(id.value, { type: 'voice', media: { mime: blob.type || 'audio/webm', dataUrl, durationMs } })
        await scrollBottom(true)
      } catch { flash(t('chat.voice.failed')) }
    }
    recStart = Date.now()
    mr.start()
    recording.value = true
    timer = window.setInterval(() => (recordingSeconds.value = Math.floor((Date.now() - recStart) / 1000)), 500)
  } catch {
    recorder = null
    stopMicTracks()
    flash(t('chat.mic.denied'))
  }
}

function onRecordPointerMove(e: PointerEvent) {
  if (recPointerId === null || e.pointerId !== recPointerId) return
  recordCancelling.value = recPointerY - e.clientY > RECORD_CANCEL_DISTANCE
}

function onRecordPointerUp(e: PointerEvent) {
  if (recPointerId === null || e.pointerId !== recPointerId) return
  releaseRecPointer(e)
  if (!recorder) { recAbort = true; return }
  stopRecord(recordCancelling.value)
}

function onRecordPointerCancel(e: PointerEvent) {
  if (recPointerId === null || e.pointerId !== recPointerId) return
  releaseRecPointer(e)
  recAbort = true
  recordCancelling.value = true
  if (recorder) stopRecord(true)
  else recCancelled = true
}

function abortRecording() {
  recAbort = true
  recPointerId = null
  recCancelled = true
  if (recorder) stopRecord(true)
  stopMicTracks()
}

function onToolVoiceDown(e: PointerEvent) { void onRecordPointerDown(e) }
function onToolVoiceUp(e: PointerEvent) { onRecordPointerUp(e); showTools.value = false }
function onToolVoiceCancel(e: PointerEvent) { onRecordPointerCancel(e); showTools.value = false }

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

watch(() => store.messages.length, () => { void scrollBottom() })
watch(() => store.messages.map(m => m.id).join(','), () => { void scrollBottom(); void refreshReadTable(); void maybeSendReadReceipt() })
watch(id, () => {
  sentReceiptFor = ''; readTable.value = {}; followBottom.value = true
  draft.value = readChatDraft(id.value)
  void refreshReadTable(); void maybeSendReadReceipt()
})
// 设置页打开自动翻译后，本聊天页对已有消息补一次翻译
watch(autoTranslate, (on) => { if (on) void onAutoTranslateEnabled() })

onMounted(async () => {
  if (typeof window !== 'undefined') {
    window.addEventListener('nochat:message-recalled', onMessageRecalledEvent)
    window.addEventListener('nochat:read-receipt', onReadReceiptEvent)
    window.addEventListener('resize', onMenuViewportChange)
    window.addEventListener('scroll', onMenuViewportChange, true)
  }
  if (autoTranslate.value) void onAutoTranslateEnabled()
  store.onDirectState((s) => { directState.value = s })
  if (isSelf.value) void store.refresh()
  try {
    const p = await getProfile(store.myPub)
    myProfileData.value = { displayName: p?.displayName || '', avatar: p?.avatar || '' }
    void saveMyProfileSnapshot({ displayName: p?.displayName || '', avatar: p?.avatar || '', bio: p?.bio || '' }).catch(() => {})
  } catch { /* 还没资料 */ }
  draft.value = readChatDraft(id.value)
  await store.loadMessages(id.value)
  await refreshReadTable()
  await scrollBottom(true)
  void maybeSendReadReceipt()
  await nextTick()
  autoResize()
})
onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('nochat:message-recalled', onMessageRecalledEvent)
    window.removeEventListener('nochat:read-receipt', onReadReceiptEvent)
    window.removeEventListener('resize', onMenuViewportChange)
    window.removeEventListener('scroll', onMenuViewportChange, true)
  }
  abortRecording()
  store.resetDirect()
})
</script>

<template>
  <section class="nc-page nc-page--chat">
    <header class="nc-header nc-header--chat">
      <button class="nc-icon-btn nc-back" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="22" />
      </button>
      <div class="nc-chat__headtext">
        <span class="nc-header__title">{{ title }}</span>
        <span class="nc-chat__sub">{{ t('about.e2ee') }}</span>
      </div>
      <div class="nc-header__actions">
        <button type="button" class="nc-icon-btn" :aria-label="t('aria.more')" @click="router.push('/chat/' + id + '/detail')">
          <NcIcon name="more-horizontal" :size="24" />
        </button>
      </div>
    </header>

    <button v-if="isSelf && store.directAvailable" class="nc-direct-entry nc-direct-fab" @click="openDirect">
      <NcIcon name="bolt" :size="16" />
      {{ t('chat.direct.title') }}
    </button>

    <div v-if="selectMode" class="nc-select-bar">
      <span class="nc-select-bar__count">{{ t('chat.select.count', { n: selectedCount }) }}</span>
      <button type="button" class="nc-select-bar__all" @click="selectAllVisible">{{ allVisibleSelected ? t('chat.select.cancelAll') : t('chat.select.all') }}</button>
    </div>

    <button v-if="showMutual && mutuals.length" type="button" class="nc-mutual-bar" @click="openMutual">
      <NcIcon name="users" :size="14" />
      <span>{{ t('mutual.chatBar', { n: mutuals.length }) }}：{{ mutualNames }}{{ mutuals.length > 3 ? t('mutual.more') : '' }}</span>
      <NcIcon name="chevron-right" :size="14" />
    </button>

    <div ref="listEl" class="nc-chat__messages" @scroll.passive="onListScroll">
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
        @touchmove.passive="onTouchMove" @touchend.passive="onTouchEnd" @touchcancel.passive="onTouchEnd">
        <span class="nc-avatar nc-avatar--sm">
          <img v-if="m.from === store.myPub && (storeProfile(store.myPub)?.avatar || myProfileData?.avatar)" :src="storeProfile(store.myPub)?.avatar || myProfileData?.avatar" alt="" />
          <img v-else-if="m.from !== store.myPub && (storeProfile(m.from)?.avatar || peer?.profile?.avatar)" :src="storeProfile(m.from)?.avatar || peer?.profile?.avatar" alt="" />
          <template v-else>{{ m.from === store.myPub ? (storeProfile(store.myPub)?.displayName || myProfileData?.displayName || t('me.title')).slice(0, 1) : title.slice(0, 1) }}</template>
        </span>
        <span v-if="selectMode" class="nc-select-check" :class="{ 'is-on': selectedIds.has(m.id) }" @click.stop="toggleSelect(m.id)" aria-hidden="true">
          <NcIcon v-if="selectedIds.has(m.id)" name="check" :size="14" />
        </span>
        <div class="nc-msg__body">
          <span v-if="selectMode" class="nc-msg__select-hit" @click.stop="toggleSelect(m.id)"></span>
          <!-- 画布 .mname：只有对方的消息显示名字；自己的气泡不挂名字（时间在顶部 chat-time） -->
          <div v-if="m.from !== store.myPub" class="nc-msg__sender">{{ title }}</div>
          <!-- 已撤回：保留时间与气泡位置，不显示原文/媒体 -->
          <div v-if="m.recalled" class="nc-bubble nc-bubble--recalled">
            <span>{{ m.from === store.myPub ? t('chat.recalled.self') : t('chat.recalled.other', { name: senderLabel(m) }) }}</span>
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
              <span class="nc-fwd-badge">{{ t('chat.menu.forward') }}</span>
              <span v-if="m.forwardFrom" class="nc-fwd-from">{{ m.forwardFrom }}</span>
            </div>
            <!-- 位置：真实坐标 + 地图预览；点击用系统/高德地图打开 -->
            <button v-if="m.location" type="button" class="nc-bubble nc-location" @click.stop="openLocation(m.location)">
              <span class="nc-location__map">
                <img :src="mapSrc(m.location)" alt="" loading="lazy" @error="onMapError($event, m.location!)" />
                <span class="nc-location__pin"><NcIcon name="location" :size="20" /></span>
              </span>
              <span class="nc-location__meta">
                <span class="nc-location__name">{{ m.location.name || m.plaintext }}</span>
                <span class="nc-location__coord">{{ coordText(m.location) }}</span>
              </span>
            </button>
            <!-- text（长按可翻译，1:1 微信：气泡内译文细线分隔 + 原文/译文切换） -->
            <div v-else-if="m.type === 'text'" class="nc-bubble" :class="{ 'nc-bubble--forwarded': m.forwarded }">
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
            <button v-else-if="m.type === 'image'" type="button" class="nc-bubble nc-bubble--image nc-bubble--attachment"
              @click.stop="openAttachment(m)" @contextmenu.stop.prevent="openAttachment(m)">
              <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" :alt="t('group.chat.imageAlt')" />
              <span v-else class="nc-attachment-empty">{{ t('chat.image.placeholder') }}</span>
            </button>
            <!-- file -->
            <button v-else-if="m.type === 'file' && m.media?.dataUrl" type="button" class="nc-bubble nc-file nc-file--attachment"
              @click.stop="openAttachment(m)">
              <span class="nc-file__icon">
                <NcIcon name="file" :size="20" />
              </span>
              <span class="nc-file__body">
                <span class="nc-file__name">{{ m.media.fileName || t('chat.file.defaultName') }}</span>
                <span class="nc-file__size">{{ fileSize(m.media.dataUrl) }} · {{ t('chat.file.tapSave') }}</span>
              </span>
              <NcIcon name="download" :size="18" />
            </button>
            <div v-else-if="m.type === 'file'" class="nc-bubble">{{ m.media?.fileName || t('chat.file.placeholder') }}</div>
            <!-- voice -->
            <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click.stop="playVoice(m)">
              <span class="nc-voice__play">
                <NcIcon name="play" :size="16" />
              </span>
              <span>{{ voiceLabel(m) }}</span>
            </button>
            <div v-else class="nc-bubble">{{ m.plaintext || t('chat.msg.placeholder') }}</div>
          </template>
          <div v-if="!m.recalled" class="nc-msg__time">{{ timeLabel(m.ts) }}</div>
          <span v-if="isGroup && m.from === store.myPub && lastOwn && m.id === lastOwn.id" class="nc-read-state">{{ readLabel }}</span>
        </div>
      </div>
    </div>

    <div v-if="!selectMode" class="nc-compose">
      <div v-if="replyDraft" class="nc-reply-bar">
        <span class="nc-reply-bar__line"></span>
        <span class="nc-reply-bar__text">{{ t('chat.reply.bar', { name: senderLabel(replyDraft), text: messageSummary(replyDraft) }) }}</span>
        <button type="button" class="nc-reply-bar__close" :aria-label="t('chat.reply.cancel')" @click="replyDraft = null"><NcIcon name="x" :size="18" /></button>
      </div>
      <div v-if="recording" class="nc-compose__recording" :class="{ 'is-cancel': recordCancelling }">
        <template v-if="recordCancelling">{{ t('common.cancel') }}</template>
        <template v-else>{{ t('chat.holdHint') }} · {{ recordingSeconds }}″</template>
      </div>
      <div class="nc-compose__row">
        <button type="button" class="nc-compose__circle nc-compose__mode" :aria-label="voiceMode ? t('chat.input.placeholder') : t('chat.holdToTalk')" @click="toggleVoiceMode">
          <NcIcon :name="voiceMode ? 'keyboard' : 'voice-wave'" :size="22" />
        </button>
        <div v-if="!voiceMode" class="nc-compose__field">
          <textarea ref="inputEl" v-model="draft" class="nc-compose__input" rows="1" :placeholder="t('chat.input.placeholder')"
            @input="onDraftInput" @paste="onPaste" @contextmenu="openInputMenu" @keydown="onInputKeydown" @compositionstart="onCompositionStart" @compositionend="onCompositionEnd" />
          <button type="button" class="nc-compose__inline-mic" :aria-label="t('chat.holdToTalk')" @click="voiceMode = true">
            <NcIcon name="mic" :size="22" />
          </button>
        </div>
        <button v-else type="button" class="nc-compose__voice-pad" :class="{ 'nc-u-danger': recording, 'is-cancel': recordCancelling }"
          :aria-label="t('chat.holdToTalk')" @pointerdown.prevent="onRecordPointerDown" @pointermove.prevent="onRecordPointerMove"
          @pointerup.prevent="onRecordPointerUp" @pointercancel="onRecordPointerCancel" @contextmenu.prevent>
          {{ recording ? (recordCancelling ? t('common.cancel') : `${recordingSeconds}″`) : t('chat.holdToTalk') }}
        </button>
        <button type="button" class="nc-compose__circle" :aria-label="t('aria.emoji')" @click="showEmoji = !showEmoji; showTools = false">
          <NcIcon name="smile" :size="22" />
        </button>
        <button v-if="!draft.trim()" type="button" class="nc-compose__circle" :aria-label="t('chat.tools.more')" :aria-expanded="showTools ? 'true' : 'false'" @click="showTools = !showTools; showEmoji = false">
          <NcIcon name="plus" :size="22" />
        </button>
        <button v-if="draft.trim()" class="nc-compose__send" :disabled="sending" @click="sendText">{{ t('chat.send') }}</button>
      </div>
      <div v-if="showTools" class="nc-compose__tools">
        <div class="nc-compose__pages">
          <div v-show="toolPage === 0" class="nc-compose__grid">
            <label class="nc-compose__tool nc-u-cursor">
              <span class="nc-compose__toolicon"><NcIcon name="image" :size="26" /></span>
              <span>{{ t('aria.image') }}</span>
              <input type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
            </label>
            <label class="nc-compose__tool nc-u-cursor">
              <span class="nc-compose__toolicon"><NcIcon name="camera" :size="26" /></span>
              <span>{{ t('chat.tools.capture') }}</span>
              <input type="file" accept="image/*" capture="environment" class="nc-u-hidden" @change="onImage" />
            </label>
            <button type="button" class="nc-compose__tool" @click="startCall(true); showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="video" :size="26" /></span>
              <span>{{ t('call.video') }}</span>
            </button>
            <button type="button" class="nc-compose__tool" @click="shareLocation">
              <span class="nc-compose__toolicon"><NcIcon name="location" :size="26" /></span>
              <span>{{ t('chat.tools.location') }}</span>
            </button>
            <label class="nc-compose__tool nc-u-cursor">
              <span class="nc-compose__toolicon"><NcIcon name="file" :size="26" /></span>
              <span>{{ t('aria.file') }}</span>
              <input ref="fileInput" type="file" multiple class="nc-u-hidden" @change="onFiles" />
            </label>
            <button type="button" class="nc-compose__tool" @click="router.push('/add-friend/scan'); showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="scan-line" :size="26" /></span>
              <span>{{ t('aria.scan') }}</span>
            </button>
          </div>
          <div v-show="toolPage === 1" class="nc-compose__grid">
            <button type="button" class="nc-compose__tool" @click="startCall(false); showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="volume-2" :size="26" /></span>
              <span>{{ t('call.voice') }}</span>
            </button>
            <button type="button" class="nc-compose__tool" @click="showEmoji = true; showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="smile" :size="26" /></span>
              <span>{{ t('aria.emoji') }}</span>
            </button>
          </div>
        </div>
        <div class="nc-compose__pager">
          <div class="nc-compose__dots">
            <button type="button" class="nc-compose__dot" :class="{ 'is-on': toolPage === 0 }" :aria-label="t('chat.tools.page', { n: 1 })" @click="toolPage = 0"></button>
            <button type="button" class="nc-compose__dot" :class="{ 'is-on': toolPage === 1 }" :aria-label="t('chat.tools.page', { n: 2 })" @click="toolPage = 1"></button>
          </div>
        </div>
      </div>
      <div v-if="showEmoji" class="nc-emoji-panel">
        <button v-for="e in EMOJIS" :key="e" @click="sendEmoji(e)">{{ e }}</button>
      </div>
    </div>
    <div v-if="selectMode" class="nc-select-actions">
      <button type="button" class="nc-select-actions__danger" @click="deleteSelected">{{ t('common.delete') }}</button>
      <button type="button" @click="openBatchForward">{{ t('chat.menu.forward') }}</button>
      <button type="button" @click="exitSelectMode">{{ t('common.cancel') }}</button>
    </div>
    <!-- 直连传文件：同一 WiFi 下设备间直连，不经服务器 -->
    <div v-if="directOpen" class="nc-overlay" @click.self="directOpen = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('chat.direct.title') }}</div>

        <NcEmptyState v-if="!store.deviceList.length" :title="t('chat.direct.noDevice')" size="compact" />
        <template v-else>
          <div class="nc-direct-devices">
            <button v-for="d in store.deviceList" :key="d.id" class="nc-direct-device"
              :class="{ 'nc-direct-device--on': directSelected === d.id }" @click="directSelected = d.id">
              <span class="nc-device__icon">
                <NcIcon v-if="d.type === 'phone'" name="phone-device" :size="20" />
                <NcIcon v-else-if="d.type === 'tablet'" name="tablet" :size="20" />
                <NcIcon v-else name="monitor" :size="20" />
              </span>
              <span class="nc-direct-device__name">{{ deviceName(d) }}</span>
              <NcIcon v-if="directSelected === d.id" name="check" :size="18" />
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
        <div class="nc-sheet__title">{{ t('chat.forward.title') }}</div>
        <div v-if="!forwardConversations.length" class="nc-hint">{{ t('chat.forward.empty') }}</div>
        <div v-else class="nc-forward-list">
          <button v-for="c in forwardConversations" :key="c.id" type="button" class="nc-forward-item"
            :class="{ 'is-on': forwardTarget === c.id }" @click="forwardTarget = c.id">
            <span class="nc-forward-item__name">{{ c.name }}</span>
            <span class="nc-forward-item__kind">{{ c.kind === 'group' ? t('chat.forward.kind.group') : t('chat.forward.kind.dm') }}</span>
          </button>
        </div>
        <div class="nc-forward-actions">
          <button type="button" class="nc-btn nc-btn--ghost" @click="forwardOpen = false">{{ t('common.cancel') }}</button>
          <button type="button" class="nc-btn nc-btn--primary" :disabled="!forwardTarget" @click="confirmForward">{{ t('chat.forward.confirm') }}</button>
        </div>
      </div>
    </div>

    <!-- 删除确认（不展示说明文案） -->
    <div v-if="deleteTarget" class="nc-overlay" @click.self="deleteTarget = null">
      <div class="nc-sheet nc-delete-sheet">
        <div class="nc-sheet__title">{{ t('common.delete') }}</div>
        <div class="nc-forward-actions">
          <button type="button" class="nc-btn nc-btn--ghost" @click="deleteTarget = null">{{ t('common.cancel') }}</button>
          <button type="button" class="nc-btn nc-btn--primary" @click="confirmDelete">{{ t('common.delete') }}</button>
        </div>
      </div>
    </div>

    <!-- 长按/右键消息菜单（微信式）：传送到 body，不受祖先 overflow/transform 影响 -->
    <Teleport to="body">
      <div v-if="transMenu" class="nc-trans-menu-overlay" @click="closeTransMenu" @contextmenu.prevent="closeTransMenu" @touchmove.self.prevent @wheel.self.prevent>
        <div ref="transMenuEl" class="nc-trans-menu" role="menu" :style="{ left: transMenu.x + 'px', top: transMenu.y + 'px' }" @click.stop>
          <template v-if="menuMessage && !menuMessage.recalled">
            <button @click="copyMessage(transMenu.id); closeTransMenu()">{{ t('common.copy') }}</button>
            <button v-if="menuMessage.type === 'text'" class="nc-trans-menu__hi" @click="findMessageAndTranslate(transMenu!.id)">{{ t('chat.trans.short') }}</button>
            <button @click="startQuote(transMenu.id)">{{ t('chat.menu.quote') }}</button>
            <button @click="openForward(transMenu.id)">{{ t('chat.menu.forward') }}</button>
            <button @click="startMulti(transMenu.id)">{{ t('chat.menu.select') }}</button>
            <button v-if="menuMessage.from === store.myPub && !recallExpired(menuMessage)" @click="doRecall(menuMessage!)">{{ t('chat.menu.recall') }}</button>
          </template>
          <button class="nc-u-danger" @click="deleteSingle(transMenu.id)">{{ t('chat.menu.delete') }}</button>
          <button @click="closeTransMenu()">{{ t('common.cancel') }}</button>
        </div>
      </div>
    </Teleport>

    <AttachmentViewer
      v-if="viewer"
      :data-url="viewer.dataUrl"
      :file-name="viewer.fileName"
      :mime="viewer.mime"
      :is-image="viewer.isImage"
      @close="viewer = null"
    />

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
  <InputContextMenu
    :visible="inputMenuVisible" :x="inputMenuX" :y="inputMenuY"
    :has-selection="inputMenuHasSelection" :can-paste="inputMenuCanPaste"
    @close="closeInputMenu" @copy="copyInput" @cut="cutInput" @paste="pasteInput" @select-all="selectAllInput"
  />
</template>

<style scoped>
/* 气泡文本长按由自定义菜单接管，避免与系统选择菜单叠加 */
.nc-msg { -webkit-touch-callout: none; }
/* 批次2视觉接线 */

/* #1105：气泡样式统一走 theme.css 的 AgentChat 同款（不再局部覆盖成灰底方泡） */
.nc-page--chat .nc-chat__time { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
/* 返回显示上一级标题；右上操作统一收进 .nc-header__actions */
.nc-page--chat { position: relative; }
.nc-page--chat .nc-header--chat { justify-content: flex-start; gap: 6px; min-height: 56px; }
.nc-page--chat .nc-header--chat .nc-header__title {
  flex: none; text-align: left; font-size: calc(16px * var(--font-scale)); font-weight: 600; line-height: 21px;
}
.nc-chat__headtext { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 1px; }
.nc-chat__sub { font-size: calc(11px * var(--font-scale)); line-height: 15px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-page--chat .nc-header .nc-back { width: 34px; min-width: 34px; height: 44px; padding: 0 2px; gap: 2px; border-radius: 8px; }
.nc-page--chat .nc-header__actions { display: flex; align-items: center; flex: none; margin-left: auto; }
.nc-page--chat .nc-header__actions .nc-icon-btn { width: 44px; height: 44px; }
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
.nc-msg__time { display: block; margin-top: 4px; font-size: calc(11px * var(--font-scale)); line-height: 14px; color: var(--text-tertiary); }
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
/* 微信式输入区：语音/键盘切换、圆角输入框、圆形表情/加号、两页工具面板 */
.nc-compose { padding: 8px 10px calc(var(--safe-bottom) + 8px); background: var(--surface); border-top: 1px solid var(--row-line); }
.nc-compose__row { display: flex; gap: 8px; min-height: 52px; align-items: center; }
.nc-compose__circle {
  flex: 0 0 32px; width: 32px; height: 32px; min-width: 32px; padding: 0;
  display: grid; place-items: center; border: 0; border-radius: 50%;
  background: transparent; color: var(--text); cursor: pointer;
}
.nc-compose__circle:active { opacity: .6; }
.nc-compose__field { position: relative; flex: 1; min-width: 0; }
.nc-compose__input {
  width: 100%; height: 40px; min-height: 40px; max-height: 120px;
  padding: 8px 38px 8px 12px; border: 0; border-radius: 8px;
  background: var(--bg-subtle, #f5f6f8); color: var(--text); resize: none;
  font-family: inherit; font-size: calc(16px * var(--font-scale)); line-height: 1.4;
  outline: none; box-sizing: border-box; overflow-y: hidden;
  -webkit-appearance: none; appearance: none;
  scrollbar-width: none; -ms-overflow-style: none;
}
.nc-compose__input::-webkit-scrollbar { display: none; width: 0; height: 0; }
.nc-compose__input::placeholder { color: var(--text-tertiary); }
.nc-compose__inline-mic {
  position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
  display: grid; place-items: center; width: 26px; height: 26px; padding: 0;
  border: 0; background: transparent; color: var(--text-secondary); cursor: pointer;
}
.nc-compose__voice-pad {
  flex: 1; height: 40px; min-width: 0; border: 0; border-radius: 8px;
  background: var(--bg-subtle, #f5f6f8); color: var(--text); font-family: inherit;
  font-size: calc(16px * var(--font-scale)); cursor: pointer;
  -webkit-touch-callout: none; user-select: none;
}
.nc-compose__send {
  flex: none; height: 38px; min-height: 38px; padding: 0 14px; border: 0; border-radius: 8px;
  background: var(--success); color: var(--on-primary);
  font-family: inherit; font-size: calc(14px * var(--font-scale)); font-weight: 600;
  line-height: 1; white-space: nowrap; cursor: pointer;
  -webkit-appearance: none; appearance: none;
}
.nc-compose__send:active { opacity: .82; }
.nc-compose__tools { padding: 12px 4px 6px; border-top: 1px solid var(--row-line); background: var(--tabbar-bg); }
.nc-compose__pages { width: 100%; }
.nc-compose__grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px 6px; }
.nc-compose__tool {
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  min-width: 0; padding: 0; border: 0; background: transparent;
  color: var(--text-secondary); font-family: inherit;
  font-size: calc(12px * var(--font-scale)); cursor: pointer;
}
.nc-compose__toolicon {
  width: 52px; height: 52px; display: grid; place-items: center;
  border-radius: 10px; background: var(--surface); color: var(--text);
}
.nc-compose__pager { display: flex; align-items: center; justify-content: center; min-height: 24px; margin-top: 8px; }
.nc-compose__dots { display: flex; align-items: center; gap: 6px; }
.nc-compose__dot {
  width: 6px; height: 6px; padding: 0; border: 0; border-radius: 50%;
  background: var(--border-strong, var(--border)); cursor: pointer;
}
.nc-compose__dot.is-on { width: 14px; border-radius: 3px; background: var(--text-secondary); }
/* 图片/文件消息做成可点按钮：去掉原生按钮外观，保留气泡与文件卡片布局 */
.nc-bubble--attachment {
  border: 0; font: inherit; cursor: pointer; text-align: left;
  -webkit-tap-highlight-color: transparent; appearance: none;
}
.nc-bubble--image.nc-bubble--attachment { padding: 0; }
.nc-file--attachment { max-width: 100%; }
.nc-attachment-empty { display: inline-block; padding: 10px 14px; }
/* ===== P2-B：微信气泡口径（颜色/圆角/尖角） ===== */
.nc-page--chat .nc-bubble {
  background: #fff; border: 0; color: #111318;
  border-radius: 8px; box-shadow: none;
  padding: 9px 12px;
  font-size: calc(15px * var(--font-scale)); line-height: 1.5;
}
.nc-page--chat .nc-msg--self .nc-bubble {
  background: #2f6fed; border: 0; color: #ffffff;
  border-radius: 8px; box-shadow: none;
}
.nc-page--chat .nc-bubble:not(.nc-bubble--image):not(.nc-bubble--emoji):not(.nc-bubble--recalled)::after {
  content: ''; display: block; position: absolute; top: 12px;
  width: 0; height: 0; border-style: solid;
}
.nc-page--chat .nc-msg:not(.nc-msg--self) .nc-bubble::after {
  left: -6px; border-width: 6px 6px 6px 0; border-color: transparent #fff transparent transparent;
}
.nc-page--chat .nc-msg--self .nc-bubble::after {
  right: -6px; border-width: 6px 0 6px 6px; border-color: transparent transparent transparent #2f6fed;
}
.nc-page--chat .nc-bubble.nc-bubble--image,
.nc-page--chat .nc-msg--self .nc-bubble.nc-bubble--image {
  padding: 0; background: transparent; border: 0; border-radius: 8px; box-shadow: none;
}
.nc-page--chat .nc-bubble.nc-bubble--image::after,
.nc-page--chat .nc-bubble.nc-bubble--emoji::after,
.nc-page--chat .nc-bubble.nc-bubble--recalled::after { display: none; }

.nc-location { display: flex; flex-direction: column; width: min(220px, 64vw); padding: 0 !important; overflow: hidden; text-align: left; cursor: pointer; }
.nc-location__map { position: relative; display: block; width: 100%; height: 110px; background: linear-gradient(135deg, #dbe8f7, #c7d9ee); overflow: hidden; }
.nc-location__map img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-location__pin { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -60%); width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: rgba(47,111,237,.95); color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,.25); }
.nc-location__pin svg { width: 20px; height: 20px; }
.nc-location__meta { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; color: inherit; }
.nc-location__name { font-size: calc(14px * var(--font-scale)); font-weight: 600; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.nc-location__coord { font-size: calc(11px * var(--font-scale)); opacity: .72; }
.nc-page--chat .nc-bubble.nc-location::after { display: none; }
</style>




