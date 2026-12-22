<script setup lang="ts">
import InputContextMenu from '../components/InputContextMenu.vue'
import { filesFromPasteEvent, readClipboardImageFile } from '../core/clipboard'
import { useInputContextMenu } from '../composables/useInputContextMenu'
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import AttachmentViewer from '../components/AttachmentViewer.vue'
// 平板消息页 · 画布 #tablet-portrait / #tablet-landscape / #tablet-resize
//
// 复用规则（01 篇 §4 断点 + 画布 #dt-tablet-portrait-as-phone / #dt-tablet-landscape-as-pc）：
//   <760px       单栏：平板竖屏 = 手机竖屏消息页（顶栏 + 搜索 + 会话列表）
//   760–899px    两栏：会话列表 + 聊天，右资料栏自动收起（画布 #tablet-resize 800×560 口径）
//   ≥900px       三栏：会话列表 262 + 聊天 flex + 右资料栏 230（画布 #tablet-landscape）
// 全部颜色取自 theme.css 变量，不写死任何旧色值。
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { compressImage } from '../core/image'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import * as db from '../core/db'
import { mapTilePrimary, mapTileFallback, openMapUrl, formatCoord } from '../core/location-map'
import type { Message, Contact, Group, LocationPayload } from '../core/types'

const store = useAppStore()
const router = useRouter()
function mapSrc(loc: LocationPayload): string { return mapTilePrimary(loc) }
function onMapError(e: Event, loc: LocationPayload) {
  const img = e.target as HTMLImageElement | null
  if (!img || img.dataset.fallback === '1') return
  img.dataset.fallback = '1'; img.src = mapTileFallback(loc)
}
function openLocation(loc: LocationPayload) { try { window.open(openMapUrl(loc), '_blank', 'noopener,noreferrer') } catch { /* ignore */ } }
function coordText(loc: LocationPayload): string { return formatCoord(loc) }
const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || (import.meta.env.BASE_URL + 'nc-logo-vector.svg')

const activeId = ref('')
const lastById = ref<Record<string, Message>>({})
const draft = ref('')
const inputEl = ref<HTMLTextAreaElement | null>(null)
const {
  visible: inputMenuVisible, x: inputMenuX, y: inputMenuY,
  hasSelection: inputMenuHasSelection, canPaste: inputMenuCanPaste,
  open: openInputMenu, close: closeInputMenu,
  copy: copyInput, cut: cutInput, paste: pasteInput, selectAll: selectAllInput
} = useInputContextMenu(() => inputEl.value)
const toast = ref('')
const listEl = ref<HTMLElement | null>(null)
const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024
const EMOJIS = ['😀', '😂', '🥹', '😍', '🤔', '😎', '😭', '😡', '👍', '👎', '👏', '🙏', '💪', '❤️', '✨', '🎉', '🔥', '🌹', '☕', '🍺', '🐶', '🐱', '🌈', '🚀']
const showTools = ref(false)
const showEmoji = ref(false)
const viewer = ref<{ dataUrl: string; mime: string; fileName: string; isImage: boolean } | null>(null)
const recording = ref(false)
const recordingSeconds = ref(0)
const recordCancelling = ref(false)
let recorder: MediaRecorder | null = null
let recordedChunks: Blob[] = []
let recStart = 0
let recTimer: number | undefined
let recPointerId: number | null = null
let recPointerY = 0
let recAbort = false
let recCancelled = false
let recStream: MediaStream | null = null

function flash(msg: string, ms = 2600) {
  toast.value = msg
  window.setTimeout(() => { if (toast.value === msg) toast.value = '' }, ms)
}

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

watch(draft, () => { void nextTick(autoResize) })

/** 会话列表：置顶会话（发给自己 + 群）在前，联系人按最近消息排序 */
interface Row {
  id: string
  name: string
  summary: string
  time: string
  unread: number
  avatar: string
  pinned: boolean
  isGroup: boolean
}

function nameOf(c: Contact): string { return c.remark || c.profile?.displayName || '未命名好友' }

function summaryOf(m?: Message): string {
  if (!m) return '暂无消息'
  if (m.type === 'text' || m.type === 'emoji') return m.plaintext || '[消息]'
  if (m.type === 'image') return '[图片]'
  if (m.type === 'voice') return '[语音]'
  if (m.type === 'file') return m.media?.fileName ? `[文件] ${m.media.fileName}` : '[文件]'
  return '[消息]'
}

function timeOf(id: string): string {
  const m = lastById.value[id]
  if (!m) return ''
  const d = new Date(m.ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  if (isYest) return '昨天'
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const rows = computed<Row[]>(() => {
  const list: Row[] = [{
    id: store.SELF_CONV,
    name: '多端传输助手',
    summary: summaryOf(lastById.value[store.SELF_CONV]) === '暂无消息'
      ? '多端传输助手 · 消息 · 文件 · 图片'
      : summaryOf(lastById.value[store.SELF_CONV]),
    time: timeOf(store.SELF_CONV),
    unread: 0,
    avatar: '',
    pinned: true,
    isGroup: false
  }]
  for (const g of store.groupList as Group[]) {
    list.push({
      id: g.id,
      name: g.name || '群聊',
      summary: summaryOf(lastById.value[g.id]),
      time: timeOf(g.id),
      unread: store.unread[g.id] || 0,
      avatar: '',
      pinned: !!g.announcement,
      isGroup: true
    })
  }
  for (const c of store.contactList as Contact[]) {
    list.push({
      id: c.pubkey,
      name: nameOf(c),
      summary: summaryOf(lastById.value[c.pubkey]),
      time: timeOf(c.pubkey),
      unread: store.unread[c.pubkey] || 0,
      avatar: c.profile?.avatar || '',
      pinned: false,
      isGroup: false
    })
  }
  const stamp = (id: string) => lastById.value[id]?.ts || 0
  return list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return stamp(b.id) - stamp(a.id)
  })
})

const active = computed<Row | null>(() => rows.value.find(r => r.id === activeId.value) || null)
const activeContact = computed<Contact | null>(() => {
  const a = active.value
  if (!a || a.isGroup || a.id === store.SELF_CONV) return null
  return (store.contactList as Contact[]).find(c => c.pubkey === a.id) || null
})
const activeGroup = computed<Group | null>(() => {
  const a = active.value
  if (!a || !a.isGroup) return null
  return (store.groupList as Group[]).find(g => g.id === a.id) || null
})

/** 右栏「NC号」：联系人资料里没有 NC 字段时如实显示未设置，不编造 */
const peerNC = computed(() => (activeContact.value ? '未设置' : '—'))
const peerRemark = computed(() => activeContact.value?.remark || '未设置')
const commonGroups = computed(() => {
  const c = activeContact.value
  if (!c) return 0
  return (store.groupList as Group[]).filter(g => g.members.some(m => m.pubkey === c.pubkey)).length
})
const groupMemberCount = computed(() => activeGroup.value?.members.length || 0)

/** 聊天文件：从本地消息里挑出图片/文件，取最近 3 个 */
const files = computed(() => {
  const id = activeId.value
  if (!id) return [] as { msg: Message; name: string; type: string }[]
  return store.messages
    .filter(m => m.type === 'image' || m.type === 'file')
    .slice(-3)
    .reverse()
    .map(m => ({
      msg: m,
      name: m.media?.fileName || (m.type === 'image' ? '图片' : '文件'),
      type: m.type,
    }))
})

const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return `${sameDay ? '今天' : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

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

function restoreDraft(text: string) {
  if (draft.value) return
  draft.value = text
  void nextTick(() => { autoResize(); focusInput() })
}

async function loadLast() {
  const ids = [
    store.SELF_CONV,
    ...(store.groupList as Group[]).map(g => g.id),
    ...(store.contactList as Contact[]).map(c => c.pubkey)
  ]
  const map: Record<string, Message> = {}
  await Promise.all(ids.map(async id => {
    try {
      const ms = await db.listMessages(id)
      if (ms.length) map[id] = ms[ms.length - 1]
    } catch { /* 单个会话读失败不影响列表 */ }
  }))
  lastById.value = map
}

async function select(id: string) {
  activeId.value = id
  draft.value = ''
  followBottom.value = true
  void nextTick(autoResize)
  await store.loadMessages(id)
  await scrollBottom(true)
}

async function sendText() {
  const text = draft.value.trim()
  const id = activeId.value
  if (!text || !id || sending.value) return
  sending.value = true
  draft.value = ''
  void nextTick(autoResize)
  try {
    await store.send(id, { type: 'text', text })
    await loadLast()
    await scrollBottom(true)
  } catch {
    restoreDraft(text)
    flash('没能发出去，检查网络后再试一次')
  } finally {
    sending.value = false
  }
}

function openConvFull() {
  const id = activeId.value
  if (!id) return
  router.push(id === store.SELF_CONV ? `/chat/${store.SELF_CONV}` : (activeGroup.value ? `/group/${id}` : `/chat/${id}`))
}

function openAttachment(m: Message) {
  if (!m.media?.dataUrl) {
    flash(m.type === 'image' ? '[图片]' : (m.media?.fileName || '[文件]'))
    return
  }
  viewer.value = {
    dataUrl: m.media.dataUrl,
    mime: m.media.mime || '',
    fileName: m.media.fileName || '',
    isImage: m.type === 'image',
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(blob)
  })
}

async function sendEmoji(e: string) {
  showEmoji.value = false
  showTools.value = false
  if (!activeId.value || sending.value) return
  sending.value = true
  try {
    await store.send(activeId.value, { type: 'emoji', text: e })
    await loadLast()
    await scrollBottom(true)
  } catch { flash('没能发出去，检查网络后再试一次') }
  finally { sending.value = false }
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
  if (!file || !activeId.value || sending.value) return
  sending.value = true
  try {
    const { dataUrl, mime } = await compressImage(file)
    await store.send(activeId.value, { type: 'image', media: { mime, dataUrl } })
    await loadLast()
    showTools.value = false
    await scrollBottom(true)
  } catch { flash('图片发送失败') }
  finally { sending.value = false }
}

async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length || !activeId.value || sending.value) return
  sending.value = true
  let ok = 0
  let failed = 0
  try {
    for (const file of files) {
      if (file.size > MAX_CHAT_FILE_BYTES) {
        failed++
        flash(`${file.name} 超过 25 MB 上限`)
        continue
      }
      try {
        const dataUrl = await blobToDataUrl(file)
        await store.send(activeId.value, {
          type: 'file',
          media: { mime: file.type || 'application/octet-stream', dataUrl, fileName: file.name },
        } as unknown as Parameters<typeof store.send>[1])
        ok++
      } catch { failed++ }
    }
    showTools.value = false
    if (failed) flash(`已发送 ${ok} 个，失败 ${failed} 个`)
    else if (ok) flash(`已发送 ${ok} 个文件`)
    await loadLast()
    if (ok) await scrollBottom(true)
  } finally {
    sending.value = false
  }
}

function stopMicTracks() {
  if (recTimer) { window.clearInterval(recTimer); recTimer = undefined }
  if (recStream) {
    try { recStream.getTracks().forEach(t => t.stop()) } catch { /* 已停止 */ }
    recStream = null
  }
  recording.value = false
  recordCancelling.value = false
}

function stopRecord(cancel: boolean) {
  recCancelled = cancel
  if (recTimer) { window.clearInterval(recTimer); recTimer = undefined }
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

async function onRecordPointerDown(e: PointerEvent) {
  if (sending.value || recording.value || recPointerId !== null) return
  if (e.button !== undefined && e.button !== 0) return
  if (!activeId.value) return
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    flash('当前浏览器不支持语音录制')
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
  if (!stream) { releaseRecPointer(); flash('没有麦克风权限'); return }
  if (recAbort || recPointerId === null) {
    try { stream.getTracks().forEach(t => t.stop()) } catch { /* 已停止 */ }
    return
  }
  recStream = stream
  recordedChunks = []
  try {
    const mr = new MediaRecorder(stream)
    recorder = mr
    mr.ondataavailable = ev => { if (ev.data.size > 0) recordedChunks.push(ev.data) }
    mr.onstop = async () => {
      if (recTimer) { window.clearInterval(recTimer); recTimer = undefined }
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
      const blob = new Blob(recordedChunks, { type: mr.mimeType || 'audio/webm' })
      if (!blob.size) return
      try {
        const dataUrl = await blobToDataUrl(blob)
        await store.send(activeId.value, { type: 'voice', media: { mime: blob.type || 'audio/webm', dataUrl, durationMs } })
        await loadLast()
        await scrollBottom(true)
      } catch { flash('语音发送失败') }
    }
    recStart = Date.now()
    mr.start()
    recording.value = true
    showTools.value = false
    showEmoji.value = false
    recTimer = window.setInterval(() => (recordingSeconds.value = Math.floor((Date.now() - recStart) / 1000)), 500)
  } catch {
    recorder = null
    stopMicTracks()
    flash('没有麦克风权限')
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

function startCall(video: boolean) {
  const id = activeId.value
  if (!id) return
  if (id === store.SELF_CONV) { flash('不能和自己通话'); return }
  if (activeGroup.value) { flash('群聊暂不支持通话'); return }
  if (!activeContact.value) { flash('对方不在通讯录'); return }
  router.push(`/call/${id}${video ? '?video=1' : ''}`)
}

/** Esc：先关附件预览，再退出聊天回到会话列表（微信式返回） */
function onGlobalKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (viewer.value) {
    viewer.value = null
    e.preventDefault()
    return
  }
  if (!activeId.value) return
  activeId.value = ''
  showTools.value = false
  showEmoji.value = false
  draft.value = ''
  e.preventDefault()
}

onMounted(async () => {
  window.addEventListener('keydown', onGlobalKeydown)
  await loadLast()
  const first = rows.value[0]
  if (first) await select(first.id)
  await nextTick()
  autoResize()
})

watch(() => store.messages.map(m => m.id).join(','), () => { void scrollBottom() })

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  toast.value = ''
  abortRecording()
})
</script>

<template>
  <div class="tc">
    <!-- 顶栏：画布 #tablet-landscape 44px / --tabbar-bg；竖屏同款（平板竖屏 = 手机消息页） -->
    <header class="tc__top">
      <img class="tc__logo" :src="logoSrc" alt="" />
      <span class="tc__brand">NoChat</span>
      <div class="tc__search" role="search">
        <NcIcon name="search" :size="15" />
        <span>搜索会话、联系人、聊天记录</span>
      </div>
      <span class="tc__topacts">
        <button class="tc__topact" aria-label="加好友" @click="router.push('/add-friend/no')">
          <NcIcon name="plus" :size="18" />
        </button>
        <button class="tc__topact" aria-label="搜索" @click="router.push('/search')">
          <NcIcon name="search" :size="18" />
        </button>
        <button class="tc__topact" aria-label="我" title="我 / 设置" @click="router.push('/me')">
          <NcIcon name="user" :size="18" />
        </button>
      </span>
    </header>

    <!-- 竖屏搜索行：画布 #tablet-portrait .search -->
    <div class="tc__searchrow">
      <NcIcon name="search" :size="16" />
      <span>搜索</span>
    </div>

    <div class="tc__body">
      <!-- 左栏：会话列表（三栏时 262px，两栏时 224px） -->
      <aside class="tc__list">
        <div class="tc__listhead">置顶会话</div>
        <button
          v-for="r in rows"
          :key="r.id"
          class="nc-list-item tc__row"
          :class="{ 'nc-list-item--pinned': r.pinned && r.id !== activeId, 'tc__row--active': r.id === activeId }"
          @click="select(r.id)"
        >
          <span class="nc-avatar">
            <img v-if="r.avatar" :src="r.avatar" alt="" />
            <template v-else>{{ r.name.slice(0, 1) }}</template>
          </span>
          <span class="nc-list-item__body">
            <span class="nc-list-item__l1">
              <span class="nc-list-item__title">{{ r.name }}</span>
              <span class="nc-list-item__ags">
                <span class="nc-list-item__time">{{ r.time }}</span>
                <span v-if="r.unread" class="nc-badge">{{ r.unread > 99 ? '99+' : r.unread }}</span>
              </span>
            </span>
            <span class="nc-list-item__desc">{{ r.summary }}</span>
          </span>
        </button>
        <NcEmptyState
          v-if="!rows.length"
          class="tc__listempty"
          icon="message-square"
          title="还没有会话"
          size="compact"
        />
      </aside>

      <!-- 中栏：聊天（Esc 返回后只留会话列表） -->
      <section v-if="activeId" class="tc__chat">
        <header class="tc__chathead">
          <span class="tc__chattitle">
            {{ active?.name || '选择一个会话' }}
            <small v-if="activeGroup">端到端加密 · {{ groupMemberCount }} 人</small>
            <small v-else-if="activeContact">端到端加密 · NC号 {{ peerNC === '未设置' ? '未设置' : peerNC }}</small>
            <small v-else-if="active">端到端加密 · 只有你能看到</small>
          </span>
          <button class="tc__chatact" aria-label="会话详情" @click="openConvFull">
            <NcIcon name="more-vertical" :size="18" />
          </button>
        </header>

        <div ref="listEl" class="tc__msgs" @scroll.passive="onListScroll">
          <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>
          <NcEmptyState
            v-if="!store.messages.length"
            class="tc__chatempty"
            icon="message-square"
            title="还没有消息"
          />
          <div
            v-for="m in store.messages"
            :key="m.id"
            class="nc-msg"
            :class="{ 'nc-msg--self': m.from === store.myPub }"
          >
            <span class="nc-avatar nc-avatar--sm">
              <template v-if="m.from === store.myPub">我</template>
              <template v-else>{{ (active?.name || '对').slice(0, 1) }}</template>
            </span>
            <div class="nc-msg__body">
              <div v-if="m.from !== store.myPub && activeGroup" class="nc-msg__sender">{{ active?.name }}</div>
              <button v-if="m.location" type="button" class="nc-bubble tc__location" @click="openLocation(m.location)">
                <span class="nc-location__map">
                  <img :src="mapSrc(m.location)" alt="" loading="lazy" @error="onMapError($event, m.location!)" />
                  <span class="nc-location__pin"><NcIcon name="location" :size="20" /></span>
                </span>
                <span class="nc-location__meta">
                  <span class="nc-location__name">{{ m.location.name || m.plaintext }}</span>
                  <span class="nc-location__coord">{{ coordText(m.location) }}</span>
                </span>
              </button>
              <button
                v-else-if="m.type === 'image' && m.media?.dataUrl"
                type="button"
                class="nc-bubble tc__imgbtn"
                @click="openAttachment(m)"
              >
                <img class="tc__img" :src="m.media.dataUrl" alt="图片" />
              </button>
              <button
                v-else-if="m.type === 'file' && m.media?.dataUrl"
                type="button"
                class="nc-bubble tc__filemsg"
                @click="openAttachment(m)"
              >
                <span class="nc-file__icon"><NcIcon name="file" :size="20" /></span>
                <span class="nc-file__body">
                  <span class="nc-file__name">{{ m.media.fileName || '文件' }}</span>
                  <span class="nc-file__size">点击打开 / 保存</span>
                </span>
              </button>
              <div v-else class="nc-bubble">
                <template v-if="m.type === 'image'">[图片]</template>
                <template v-else-if="m.type === 'voice'">语音 · {{ Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000)) }} 秒</template>
                <template v-else-if="m.type === 'file'">{{ m.media?.fileName || '文件' }}</template>
                <template v-else>{{ m.plaintext }}</template>
              </div>
            </div>
          </div>
        </div>

        <div class="tc__composer">
          <div v-if="recording" class="tc__recording" :class="{ 'is-cancel': recordCancelling }">
            <template v-if="recordCancelling">松开取消</template>
            <template v-else>松开发送 · 上滑取消 · {{ recordingSeconds }}″</template>
          </div>
          <div class="tc__compose">
            <button type="button" class="tc__tool tc__voice" :class="{ 'tc__tool--rec': recording }" aria-label="按住 说话"
              @pointerdown.prevent="onRecordPointerDown" @pointermove.prevent="onRecordPointerMove"
              @pointerup.prevent="onRecordPointerUp" @pointercancel="onRecordPointerCancel" @contextmenu.prevent>
              <NcIcon name="mic" :size="20" />
            </button>
            <textarea
              ref="inputEl"
              v-model="draft"
              class="tc__input"
              rows="1"
              placeholder="发消息…"
              :disabled="!activeId"
              @input="onDraftInput" @paste="onPaste" @contextmenu="openInputMenu"
              @keydown="onInputKeydown"
              @compositionstart="onCompositionStart"
              @compositionend="onCompositionEnd"
            />
            <button class="tc__tool" aria-label="表情" :aria-expanded="showEmoji ? 'true' : 'false'" @click="showEmoji = !showEmoji; showTools = false">
              <NcIcon name="smile" :size="20" />
            </button>
            <button v-if="!draft.trim()" class="tc__tool" aria-label="更多功能" :aria-expanded="showTools ? 'true' : 'false'" @click="showTools = !showTools; showEmoji = false">
              <NcIcon name="plus-circle" :size="20" />
            </button>
            <button v-if="draft.trim()" class="tc__send" :disabled="!draft.trim() || !activeId || sending" @click="sendText">发送</button>
          </div>

          <div v-if="showTools" class="tc__tools">
            <div class="tc__toolsgrid">
              <label class="tc__toolitem nc-u-cursor">
                <span class="tc__toolicon"><NcIcon name="image" :size="22" /></span>
                <span>图片</span>
                <input type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
              </label>
              <label class="tc__toolitem nc-u-cursor">
                <span class="tc__toolicon"><NcIcon name="paperclip" :size="22" /></span>
                <span>文件</span>
                <input type="file" multiple class="nc-u-hidden" @change="onFiles" />
              </label>
              <label class="tc__toolitem nc-u-cursor">
                <span class="tc__toolicon"><NcIcon name="image" :size="22" /></span>
                <span>拍摄</span>
                <input type="file" accept="image/*" capture="environment" class="nc-u-hidden" @change="onImage" />
              </label>
              <button type="button" class="tc__toolitem" @click="showEmoji = true; showTools = false">
                <span class="tc__toolicon"><NcIcon name="smile" :size="22" /></span>
                <span>表情</span>
              </button>
            </div>
            <button type="button" class="tc__toolscollapse" aria-label="收起" @click="showTools = false">
              <NcIcon name="chevron-right" :size="16" />
            </button>
          </div>

          <div v-if="showEmoji" class="tc__emoji-panel">
            <button v-for="e in EMOJIS" :key="e" type="button" class="tc__emoji" @click="sendEmoji(e)">{{ e }}</button>
          </div>
        </div>
      </section>

      <div v-if="!activeId" class="tc__placeholder">
        <NcIcon name="message-square" :size="30" />
        <span>选择一个会话开始聊天</span>
        <small>按 Esc 可返回这一步</small>
      </div>
    </div>

    <AttachmentViewer
      v-if="viewer"
      :data-url="viewer.dataUrl"
      :file-name="viewer.fileName"
      :mime="viewer.mime"
      :is-image="viewer.isImage"
      @close="viewer = null"
    />

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </div>
  <InputContextMenu
    :visible="inputMenuVisible" :x="inputMenuX" :y="inputMenuY"
    :has-selection="inputMenuHasSelection" :can-paste="inputMenuCanPaste"
    @close="closeInputMenu" @copy="copyInput" @cut="cutInput" @paste="pasteInput" @select-all="selectAllInput"
  />
</template>

<style scoped>
/* 单栏（<760）：平板竖屏 = 手机竖屏消息页 */
.tc {
  display: flex; flex-direction: column;
  height: 100%; min-height: 0; overflow: hidden;
  background: var(--list-bg);
}

/* 顶栏 44px：画布 --tabbar-bg + 底部 1px --border */
.tc__top {
  flex: 0 0 44px; display: flex; align-items: center; gap: 10px;
  padding: 0 12px; background: var(--tabbar-bg);
  border-bottom: 1px solid var(--border);
}
.tc__logo {
  width: 24px; height: 24px; flex: none; border-radius: 8px; display: block; object-fit: cover;
}
.tc__brand { font-size: calc(15px * var(--font-scale)); font-weight: 700; color: var(--brand-deep); }
/* 搜索框：max 290 / 高 30 / --search-bg / radius 7 / 13 --text-3 */
.tc__search {
  margin-left: 10px; flex: 1; max-width: 290px; height: 30px;
  display: flex; align-items: center; gap: 6px; padding: 0 10px;
  background: var(--search-bg); border-radius: 8px;
  font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary);
  overflow: hidden; white-space: nowrap;
}
.tc__topacts { margin-left: auto; display: flex; align-items: center; gap: 4px; color: var(--text-secondary); }
.tc__topact {
  width: 34px; height: 34px; display: grid; place-items: center;
  border: 0; border-radius: 8px; background: transparent;
  color: inherit; cursor: pointer;
}
.tc__topact:hover { background: var(--surface-tint); }

/* 竖屏搜索行（<760 才显示，横屏顶栏已内嵌搜索框） */
.tc__searchrow {
  flex: none; display: flex; align-items: center; gap: 6px;
  height: 34px; padding: 0 12px;
  background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
  font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary);
}

.tc__body { flex: 1; display: flex; min-height: 0; }

/* 左栏 */
.tc__list {
  width: 100%; flex: none; display: flex; flex-direction: column;
  min-width: 0; overflow-y: auto; overflow-x: hidden;
  background: var(--tabbar-bg);
}
.tc__listhead {
  flex: none; padding: 10px 12px 8px;
  font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary);
  border-bottom: 1px solid var(--border);
}
.tc__row { border-radius: 0; }
.tc__row--active { background: var(--primary-wash); }
.tc__listempty { padding-top: 12px; }
.tc__chatempty { padding-top: 40px; }

/* 中栏：默认不出现（单栏时只有列表） */
.tc__chat { display: none; }

/* 平板固定两栏：会话列表 + 聊天，不再出现第三栏资料 */
.tc__placeholder {
  display: none; flex: 1; min-width: 0; flex-direction: column;
  align-items: center; justify-content: center; gap: 8px;
  background: var(--chat-bg); color: var(--text-tertiary);
  font-size: calc(14px * var(--font-scale));
}
.tc__placeholder small { font-size: calc(11px * var(--font-scale)); }

/* ---------- ≥760：两栏（列表 248 + 聊天），资料细节并入会话详情，不占第三栏 ---------- */
@media (min-width: 760px) {
  .tc__searchrow { display: none; }
  .tc__list { width: 248px; flex: 0 0 248px; border-right: 1px solid var(--border); }
  .tc__chat {
    flex: 1; min-width: 0; display: flex; flex-direction: column;
    background: var(--chat-bg);
  }
  .tc__placeholder { display: flex; }
  .tc__listhead { font-size: calc(12px * var(--font-scale)); }
  .tc__row .nc-list-item__title { font-size: calc(13px * var(--font-scale)); font-weight: 600; }
  .tc__row .nc-list-item__desc { font-size: calc(11px * var(--font-scale)); margin-top: 2px; }
  .tc__row { min-height: 62px; padding: 9px 11px; }
}

/* 宽屏仍保持两栏，只加宽会话列 */
@media (min-width: 1200px) {
  .tc__list { width: 300px; flex: 0 0 300px; }
}

/* 聊天头部：标题 + 副标题，底部 1px --border */
.tc__chathead {
  flex: none; display: flex; align-items: center; gap: 8px;
  min-height: 46px; padding: 0 12px;
  background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.tc__chattitle {
  flex: 1; min-width: 0; font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tc__chattitle small {
  display: block; font-size: calc(11px * var(--font-scale)); font-weight: 400;
  color: var(--text-tertiary); margin-top: 1px;
}
.tc__chatact {
  width: 30px; height: 30px; flex: none; display: grid; place-items: center;
  border: 0; border-radius: 8px; background: transparent;
  color: var(--text-secondary); cursor: pointer;
}
.tc__chatact:hover { background: var(--surface-tint); }

/* 消息区：底 --chat-bg，气泡间距 14 */
.tc__msgs {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 14px;
  padding: 14px 12px 6px;
  background: var(--chat-bg);
}
.tc__img { display: block; max-width: 200px; border-radius: 8px; }
.tc__imgbtn {
  padding: 0; border: 0; background: transparent; cursor: pointer; line-height: 0;
  -webkit-tap-highlight-color: transparent; appearance: none;
}
.tc__filemsg {
  display: flex; align-items: center; gap: 10px; min-width: 190px; max-width: 100%;
  border: 0; font: inherit; text-align: left; cursor: pointer;
  -webkit-tap-highlight-color: transparent; appearance: none;
}

/* 输入栏：画布 .chat-tools 三件套 + 发送 */
.tc__composer {
  flex: none; display: flex; flex-direction: column;
  background: var(--tabbar-bg); border-top: 1px solid var(--border);
  padding-bottom: var(--safe-bottom);
}
.tc__recording {
  padding: 6px 12px 0; font-size: calc(12px * var(--font-scale));
  color: var(--primary); text-align: center;
}
.tc__compose {
  flex: none; display: flex; align-items: flex-end; gap: 8px;
  padding: 8px 10px;
  background: transparent;
}
.tc__tool {
  width: 36px; height: 40px; flex: none; display: grid; place-items: center;
  border: 0; border-radius: 8px; background: transparent;
  color: var(--text); cursor: pointer;
}
.tc__tool:hover { background: var(--surface-tint); }
.tc__tool--rec { color: #fff; background: var(--danger, #e5484d); }
.tc__tool--rec:hover { background: var(--danger, #e5484d); }
.tc__tools {
  position: relative; display: flex; align-items: flex-start;
  padding: 10px 12px 8px; border-top: 1px solid var(--border);
}
.tc__toolsgrid {
  flex: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px 6px;
}
.tc__toolitem {
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  min-width: 0; padding: 0; border: 0; background: transparent;
  color: var(--text-secondary); font-family: inherit;
  font-size: calc(11px * var(--font-scale)); cursor: pointer;
}
.tc__toolicon {
  width: 48px; height: 48px; display: grid; place-items: center;
  border-radius: 12px; background: var(--surface-tint); color: var(--text);
}
.tc__toolscollapse {
  flex: none; align-self: center; display: grid; place-items: center;
  width: 24px; height: 24px; padding: 0; border: 0; background: transparent;
  color: var(--text-tertiary); cursor: pointer; transform: rotate(90deg);
}
.tc__emoji-panel {
  display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px;
  padding: 8px 12px; border-top: 1px solid var(--border);
  max-height: 150px; overflow-y: auto;
}
.tc__emoji {
  display: grid; place-items: center; height: 34px; padding: 0;
  border: 0; border-radius: 8px; background: transparent; cursor: pointer;
  font-size: calc(20px * var(--font-scale));
}
.tc__emoji:hover { background: var(--surface-tint); }
.tc__input {
  flex: 1; min-width: 0; height: 40px; min-height: 40px; max-height: 120px;
  padding: 8px 10px; font-family: inherit;
  font-size: calc(15px * var(--font-scale)); line-height: 1.4;
  color: var(--text); background: var(--surface);
  border: 1px solid var(--border); border-radius: 8px;
  outline: none; resize: none; box-sizing: border-box; overflow-y: hidden;
  -webkit-appearance: none; appearance: none;
  scrollbar-width: none; -ms-overflow-style: none;
  transition: border-color .15s ease;
}
.tc__input::-webkit-scrollbar { display: none; width: 0; height: 0; }
.tc__input:focus { border-color: var(--border-strong); outline: none; }
.tc__input::placeholder { color: var(--text-tertiary); }
.tc__send {
  flex: none; height: 40px; min-height: 40px; padding: 0 14px;
  font-family: inherit; font-size: calc(14px * var(--font-scale)); font-weight: 600;
  color: var(--on-primary); background: var(--success);
  border: 0; border-radius: 6px; line-height: 1; white-space: nowrap; cursor: pointer;
  -webkit-appearance: none; appearance: none;
}
.tc__send:active:not(:disabled) { opacity: .82; }
.tc__send:disabled { opacity: .45; cursor: default; }

/* 右栏内部 */
.tc__infoname { font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); text-align: center; }
.tc__infonc {
  font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary);
  text-align: center; line-height: 1.6; word-break: break-all;
}
.tc__btnline { display: flex; gap: 6px; width: 100%; margin-top: 2px; }
.tc__linebtn {
  flex: 1; min-height: 32px; padding: 8px 0;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  font-family: inherit; font-size: calc(13px * var(--font-scale)); font-weight: 600;
  color: var(--primary-deep); background: var(--surface);
  border: 1px solid var(--brand-line); border-radius: 8px;
  cursor: pointer;
}
.tc__linebtn:hover { background: var(--primary-wash); }
.tc__linebtn--full { width: 100%; flex: none; }
.tc__infocells {
  width: 100%; margin-top: 8px; padding-top: 4px;
  border-top: 1px solid var(--row-line);
}
.tc__cell {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; padding: 8px 0; font-size: calc(12px * var(--font-scale));
}
.tc__celllabel { color: var(--text-tertiary); flex: none; }
.tc__cellvalue {
  color: var(--text); text-align: right;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tc__infofiles {
  width: 100%; margin-top: 6px; padding-top: 10px;
  border-top: 1px solid var(--row-line);
}
.tc__fileslabel { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); margin-bottom: 7px; }
.tc__filesempty { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.tc__files { display: flex; gap: 6px; }
.tc__file {
  width: 52px; flex: 0 0 52px; padding: 0; border: 0; background: transparent;
  font: inherit; text-align: center; cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.tc__filethumb {
  width: 52px; height: 40px; border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); border: 1px solid var(--border);
  color: var(--text-secondary);
}
.tc__fileicon { width: 20px; height: 20px; }
.tc__filethumb--file { background: var(--bg-subtle); }
.tc__filename {
  margin-top: 3px; font-size: calc(9px * var(--font-scale)); line-height: 1.3;
  color: var(--text-tertiary); text-align: center;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.tc__location { display: flex; flex-direction: column; width: 220px; padding: 0 !important; overflow: hidden; text-align: left; cursor: pointer; }
.nc-location__map { position: relative; display: block; width: 100%; height: 110px; background: linear-gradient(135deg, #dbe8f7, #c7d9ee); overflow: hidden; }
.nc-location__map img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-location__pin { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -60%); width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: rgba(47,111,237,.95); color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,.25); }
.nc-location__meta { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; color: inherit; }
.nc-location__name { font-size: calc(14px * var(--font-scale)); font-weight: 600; }
.nc-location__coord { font-size: calc(11px * var(--font-scale)); opacity: .72; }
</style>

