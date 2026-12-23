<script setup lang="ts">
import InputContextMenu from '../components/InputContextMenu.vue'
import { filesFromPasteEvent, readClipboardImageFile } from '../core/clipboard'
import { useInputContextMenu } from '../composables/useInputContextMenu'
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import AttachmentViewer from '../components/AttachmentViewer.vue'
import PcScreenshotOverlay from '../components/PcScreenshotOverlay.vue'
// PC · 主界面（画布 #pc-main + #pc-window，01 篇 S37 / §4.1 / §4.5）
//
// 画布口径（980×684 → 完整三栏）：
//   窗口条 38：logo 19 + 「NoChat · 主界面」13-600 + 右上「— □ ×」（× 红）
//   图标栏 64：logo 30 + 消息 / 通讯录 / 圈子 / 设置，选中 = --brand on --brand-soft
//   会话栏 250：搜索 30 + 「+」、分组标题「置顶会话」、行 = 头像 40 + 名字 14-600
//              + 摘要 12 --text-3 + 时间 11 --text-3 + 未读红点
//   聊天区 flex：.chat-top 50（标题 16-600 + 小字副标）、消息区 --chat-bg、工具栏 50
//   资料栏 238/286：头像 62 + 名字 17-600 + NC号 12、三个等宽按钮、备注/地区/共同群聊、聊天文件
//
// 真实数据：会话与消息走 store.contactList / groupList / messages，摘要在挂载时回读 db.listMessages；
// 资料栏的备注、共同群聊、聊天文件都是真值，没有就整行不渲染——画布里的「阿舟 / 杭州」是示例，不照抄。
//
// 窗口按钮只在桌面外壳（Tauri / Electron）里出现；Web 上整条窗口条不渲染，不留空带（§4.5 第 6 条）。
import { computed, onMounted, onUnmounted, ref, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { resolvePane } from '../composables/useLayout'
import { useAppStore } from '../stores/app'
import * as db from '../core/db'
import { compressImage } from '../core/image'
import { readMyProfileSnapshot, saveMyProfileSnapshot } from '../core/profile-cache'
import { useI18n } from '../i18n/composables/useI18n'
import { mapTilePrimary, mapTileFallback, openMapUrl, formatCoord } from '../core/location-map'
import type { Message, Contact, LocationPayload } from '../core/types'

/** logo 与 App / 欢迎页同一约定：外壳可覆盖，否则用内置圆标 */
const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || import.meta.env.BASE_URL + 'nc-logo-vector.svg'

const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

const router = useRouter()
function mapSrc(loc: LocationPayload): string { return mapTilePrimary(loc) }
function onMapError(e: Event, loc: LocationPayload) {
  const img = e.target as HTMLImageElement | null
  if (!img || img.dataset.fallback === '1') return
  img.dataset.fallback = '1'; img.src = mapTileFallback(loc)
}
function openLocation(loc: LocationPayload) { try { window.open(openMapUrl(loc), '_blank', 'noopener,noreferrer') } catch { /* ignore */ } }
function coordText(loc: LocationPayload): string { return formatCoord(loc) }
const route = useRoute()
const { t } = useI18n()
const activePath = computed(() => {
  const p = route.path
  if (p === '/pc' || p === '/pc/') return '/messages'
  return p.startsWith('/pc/') ? p.slice(3) : p
})
const pane = computed(() => resolvePane(activePath.value, !!route.query.c))
function railActive(key: 'messages' | 'contacts' | 'circles' | 'me'): boolean {
  return pane.value.section === key
}
const totalUnread = computed(() => Object.values(store.unread || {}).reduce((n, v) => n + (Number(v) || 0), 0))
function badgeText(n: number) { return n > 99 ? '99+' : String(n) }

const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

/* ---------- 桌面外壳判定：Web 上没有窗口按钮 ---------- */
const isDesktopShell = (() => {
  const w = window as unknown as Record<string, unknown>
  return !!(w.__TAURI__ || w.__TAURI_INTERNALS__ || w.__ELECTRON__)
})()

function winAction(kind: 'min' | 'max' | 'close') {
  const w = window as unknown as Record<string, any>
  try {
    const cur = w.__TAURI__?.window?.getCurrentWindow?.()
    if (cur) {
      if (kind === 'min') cur.minimize()
      else if (kind === 'max') cur.toggleMaximize()
      else cur.close()
      return
    }
    const e = w.__ELECTRON__
    if (e) (kind === 'min' ? e.minimize : kind === 'max' ? e.maximize : e.close)?.()
  } catch { /* 外壳没给这个能力就什么也不做 */ }
}

/* ---------- 数据 ---------- */
const convId = ref('')
const search = ref('')
const draft = ref('')
const showEmoji = ref(false)
const toast = ref('')
const listEl = ref<HTMLElement | null>(null)
const lastById = ref<Record<string, Message>>({})
const myAvatar = ref('')
const myName = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null

const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024
const INPUT_MIN_HEIGHT = 40
const INPUT_MAX_HEIGHT = 120
const inputEl = ref<HTMLTextAreaElement | null>(null)
const {
  visible: inputMenuVisible, x: inputMenuX, y: inputMenuY,
  hasSelection: inputMenuHasSelection, canPaste: inputMenuCanPaste,
  open: openInputMenu, close: closeInputMenu,
  copy: copyInput, cut: cutInput, paste: pasteInput, selectAll: selectAllInput
} = useInputContextMenu(() => inputEl.value)
const sending = ref(false)
const followBottom = ref(true)
let composing = false
let lastCompositionEnd = 0
const viewer = ref<{ dataUrl: string; mime: string; fileName: string; isImage: boolean } | null>(null)

/* ---------- PC 文件拖拽：真实读取进度 + 失败重试（不伪造已送达） ---------- */
type UploadPhase = 'reading' | 'sending' | 'done' | 'failed'
interface UploadItem {
  id: string
  file: File
  convId: string
  name: string
  size: number
  progress: number
  phase: UploadPhase
  error: string
}
const uploads = ref<UploadItem[]>([])
const dragDepth = ref(0)
const dragOver = computed(() => dragDepth.value > 0)
const screenshotOpen = ref(false)
const screenshotSrc = ref('')
const screenshotW = ref(0)
const screenshotH = ref(0)
const screenshotSupported = computed(() => {
  if (typeof window !== 'undefined' && (window as any).nochatDesktop?.captureScreen) return true
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia
})

function flash(msg: string) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2600)
}

function nameOf(c: Contact): string {
  return c.remark || storeProfile(c.pubkey)?.displayName || c.profile?.displayName || '未命名好友'
}
function avatarOf(c: Contact): string { return storeProfile(c.pubkey)?.avatar || c.profile?.avatar || '' }
function unreadOf(id: string): number { return store.unread[id] || 0 }

const isSelf = computed(() => convId.value === store.SELF_CONV)
const isGroup = computed(() => store.groupList.some(g => g.id === convId.value))
const peer = computed(() => store.contactList.find(c => c.pubkey === convId.value) || null)
const group = computed(() => store.groupList.find(g => g.id === convId.value) || null)

const title = computed(() => {
  if (isSelf.value) return '多端传输助手'
  if (isGroup.value) return group.value?.name || '群聊'
  const prof = storeProfile(convId.value)
  return peer.value ? (peer.value.remark || prof?.displayName || nameOf(peer.value)) : (prof?.displayName || '未命名好友')
})
function memberName(pub: string): string {
  if (pub === store.myPub) return myName.value || '我'
  const gm = group.value?.members.find(m => m.pubkey === pub) as { groupNick?: string } | undefined
  return (gm?.groupNick || '').trim() || storeProfile(pub)?.displayName || store.contactList.find(c => c.pubkey === pub)?.remark || pub.slice(0, 8)
}
function msgAvatar(m: Message): string {
  if (m.from === store.myPub) return myAvatar.value || storeProfile(store.myPub)?.avatar || ''
  return storeProfile(m.from)?.avatar || peer.value?.profile?.avatar || ''
}
function timeLabel(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 副标题：加密口径永远说真话；NC号只有自己的会话才拿得到（对端没有反查接口）。 */
const subtitle = computed(() => {
  if (isSelf.value) return store.myNC ? `端到端加密 · NC号 ${store.myNC}` : '端到端加密 · 只你能看到'
  return '端到端加密 · 密钥只在这两台设备上'
})

const peerNC = computed(() => (isSelf.value ? store.myNC : ''))

/** 共同群聊：真数，不在同一个群里就不显示这一行。 */
const commonGroups = computed(() => {
  if (!peer.value) return 0
  const pub = peer.value.pubkey
  return store.groupList.filter(g => g.members.some(m => m.pubkey === pub)).length
})

/** 聊天文件：只取真消息里的图片/文件，最多三张。 */
const chatFiles = computed(() => store.messages
  .filter(m => (m.type === 'image' || m.type === 'file') && m.media?.dataUrl)
  .slice(-3)
  .reverse()
  .map(m => ({
    id: m.id,
    name: m.type === 'image' ? '图片' : (m.media?.fileName || '文件'),
    src: m.media?.dataUrl as string
  })))

function summary(id: string): string {
  const m = lastById.value[id]
  if (!m) return '暂无消息'
  if (m.type === 'text') return m.plaintext || '[消息]'
  if (m.type === 'emoji') return m.plaintext || '[表情]'
  if (m.type === 'image') return '[图片]'
  if (m.type === 'voice') return '[语音]'
  if (m.type === 'file') return m.media?.fileName || '[文件]'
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

const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  const day = sameDay ? '今天' : isYest ? '昨天' : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

async function loadLast() {
  const ids = [...store.contactList.map(c => c.pubkey), ...store.groupList.map(g => g.id)]
  const map: Record<string, Message> = {}
  await Promise.all(ids.map(async id => {
    try {
      const ms = await db.listMessages(id)
      if (ms.length) map[id] = ms[ms.length - 1]
    } catch { /* 单个会话读不到不影响整列 */ }
  }))
  lastById.value = map
}

const q = computed(() => search.value.trim().toLowerCase())
const contacts = computed(() => q.value
  ? store.contactList.filter(c => nameOf(c).toLowerCase().includes(q.value))
  : store.contactList)
const groups = computed(() => q.value
  ? store.groupList.filter(g => (g.name || '群聊').toLowerCase().includes(q.value))
  : store.groupList)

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
  if (value.trim()) showEmoji.value = false
  autoResize()
}

watch(draft, () => { void nextTick(autoResize) })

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

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(blob)
  })
}

function openAttachment(m: Message) {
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

async function select(id: string) {
  convId.value = id
  showEmoji.value = false
  draft.value = ''
  followBottom.value = true
  void nextTick(autoResize)
  try { await store.loadMessages(id) } catch { flash('这段会话暂时读不出来') }
  await scrollBottom(true)
}

async function sendText() {
  const text = draft.value.trim()
  const id = convId.value
  if (!text || !id || sending.value) return
  sending.value = true
  draft.value = ''
  showEmoji.value = false
  void nextTick(autoResize)
  try {
    await store.send(id, { type: 'text', text })
    await scrollBottom(true)
    await loadLast()
  } catch {
    flash(t('chat.send.failed'))
    restoreDraft(text)
  } finally {
    sending.value = false
  }
}

async function sendEmoji(e: string) {
  const id = convId.value
  if (!id || sending.value) return
  sending.value = true
  showEmoji.value = false
  try {
    await store.send(id, { type: 'emoji', text: e })
    await scrollBottom(true)
    await loadLast()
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
  const id = convId.value
  if (!file || !id || sending.value) return
  sending.value = true
  try {
    const { dataUrl, mime } = await compressImage(file)
    await store.send(id, { type: 'image', media: { mime, dataUrl } })
    await loadLast()
    await scrollBottom(true)
  } catch {
    flash(t('chat.image.failed'))
  } finally {
    sending.value = false
  }
}

function uploadLabel(u: UploadItem): string {
  if (u.phase === 'reading') return `读取 ${u.progress}%`
  if (u.phase === 'sending') return '发送中…'
  if (u.phase === 'done') return '已发送'
  return '发送失败'
}

function removeUpload(id: string) {
  uploads.value = uploads.value.filter(u => u.id !== id)
}

function readWithProgress(file: File, onProgress: (p: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onprogress = ev => {
      if (ev.lengthComputable && ev.total > 0) onProgress(Math.min(95, Math.round((ev.loaded / ev.total) * 100)))
    }
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(file)
  })
}

async function sendUpload(u: UploadItem) {
  const id = u.convId || convId.value
  if (!id) return
  u.convId = id
  u.error = ''
  u.phase = 'reading'
  u.progress = 0
  try {
    if (u.file.size > MAX_CHAT_FILE_BYTES) throw new Error('文件超过 25 MB 上限')
    // 进度来自 FileReader 的真实字节读取；图片发送前再走同一套压缩，避免把原图塞进消息。
    await readWithProgress(u.file, p => { u.progress = p })
    u.phase = 'sending'
    u.progress = 96
    let media: { mime: string; dataUrl: string; fileName?: string }
    if (u.name.toLowerCase().endsWith('.png') || u.name.toLowerCase().endsWith('.jpg')
      || u.name.toLowerCase().endsWith('.jpeg') || u.name.toLowerCase().endsWith('.webp')
      || /^image\//i.test(u.file.type)) {
      const compressed = await compressImage(u.file)
      media = { mime: compressed.mime, dataUrl: compressed.dataUrl }
    } else {
      media = {
        mime: u.file.type || 'application/octet-stream',
        dataUrl: await blobToDataUrl(u.file),
        fileName: u.name,
      }
    }
    await store.send(id, {
      type: media.fileName ? 'file' : 'image',
      media,
    } as unknown as Parameters<typeof store.send>[1])
    u.phase = 'done'
    u.progress = 100
    await loadLast()
    await scrollBottom(true)
    window.setTimeout(() => removeUpload(u.id), 1600)
  } catch (e) {
    u.phase = 'failed'
    u.error = e instanceof Error && e.message ? e.message : '发送失败'
    flash(`${u.name}：${u.error}`)
  }
}

function queueFiles(files: FileList | File[]) {
  const list = Array.from(files || [])
  const id = convId.value
  if (!list.length) return
  if (!id) { flash('先选一个会话再发文件'); return }
  for (const file of list) {
    const item: UploadItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      convId: id,
      name: file.name || '未命名文件',
      size: file.size,
      progress: 0,
      phase: 'reading',
      error: '',
    }
    uploads.value.push(item)
    void sendUpload(item)
  }
}

function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  queueFiles(input.files || [])
  input.value = ''
}

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types || []).includes('Files')
}
function onDragEnter(e: DragEvent) {
  if (!hasFiles(e) || !convId.value) return
  e.preventDefault()
  dragDepth.value += 1
}
function onDragOver(e: DragEvent) {
  if (!hasFiles(e) || !convId.value) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}
function onDragLeave(e: DragEvent) {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragDepth.value = Math.max(0, dragDepth.value - 1)
}
function onDrop(e: DragEvent) {
  if (!hasFiles(e)) return
  e.preventDefault()
  dragDepth.value = 0
  queueFiles(e.dataTransfer?.files || [])
}

let screenshotVideo: HTMLVideoElement | null = null
async function captureScreen() {
  if (!screenshotSupported.value || screenshotOpen.value) return
  try {
    const desktop = (window as unknown as { nochatDesktop?: { captureScreen?: () => Promise<{ dataUrl?: string; width?: number; height?: number }> } }).nochatDesktop
    if (desktop?.captureScreen) {
      const shot = await desktop.captureScreen()
      if (shot?.dataUrl) {
        screenshotSrc.value = shot.dataUrl
        screenshotW.value = Number(shot.width) || 0
        screenshotH.value = Number(shot.height) || 0
        screenshotOpen.value = true
        return
      }
    }
    const md = navigator.mediaDevices as MediaDevices & {
      getDisplayMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>
    }
    let stream: MediaStream | null = null
    try {
      stream = await md.getDisplayMedia!({ video: true, audio: false })
      const track = stream.getVideoTracks()[0]
      if (!track) throw new Error('没有视频画面')
      const video = document.createElement('video')
      screenshotVideo = video
      video.srcObject = stream
      video.muted = true
      video.playsInline = true
      await video.play()
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const w = video.videoWidth || 1280
      const h = video.videoHeight || 720
      const canvas = document.createElement('canvas')
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('浏览器不支持画布截图')
      ctx.drawImage(video, 0, 0, w, h)
      const shotBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86))
      if (!shotBlob) throw new Error('截图编码失败')
      screenshotSrc.value = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader()
        fr.onload = () => resolve(String(fr.result || ''))
        fr.onerror = () => reject(new Error('截图读取失败'))
        fr.readAsDataURL(shotBlob)
      })
      screenshotW.value = w
      screenshotH.value = h
      screenshotOpen.value = true
    } finally {
      stream?.getTracks().forEach(t => t.stop())
      if (screenshotVideo) { screenshotVideo.srcObject = null; screenshotVideo = null }
    }
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    flash(name === 'NotAllowedError' ? '已取消屏幕共享，没有截图' : '截图失败：当前平台未授权或不支持屏幕共享')
  }
}

function onScreenshotSend(file: File) {
  screenshotOpen.value = false
  screenshotSrc.value = ''
  queueFiles([file])
  flash('截图已加入发送队列')
}
function onScreenshotCopy() {
  flash('截图已复制到剪贴板')
}
function onScreenshotShortcut(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault()
    void captureScreen()
  }
}
let offScreenshotShortcut: (() => void) | null = null

function playVoice(m: Message) {
  if (!m.media?.dataUrl) return
  const a = new Audio(m.media.dataUrl)
  a.play().catch(() => flash('播放失败'))
}
function voiceLabel(m: Message): string {
  return `${Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000))} 秒`
}

function openProfile() {
  if (isSelf.value) { flash('这是多端传输助手，没有对方资料'); return }
  if (isGroup.value) { router.push(`/group/${convId.value}`); return }
  if (peer.value) { router.push({ path: '/contacts', query: { c: peer.value.pubkey } }); return }
  flash('对方还没在通讯录里')
}

function call(kind: 'voice' | 'video') {
  if (isSelf.value) { flash('自己跟自己通话就免了吧'); return }
  const id = convId.value
  if (!id) return
  router.push(kind === 'video' ? `/call/${id}?video=1` : `/call/${id}`)
}

watch(() => store.messages.map(m => m.id).join(','), () => { void scrollBottom() })

async function reloadMyProfile() {
  const snap = await readMyProfileSnapshot()
  if (snap) {
    myAvatar.value = snap.avatar
    myName.value = (snap.displayName || '').trim() || '我'
  }
  if (store.myPub) {
    try {
      const prof = await db.getProfile(store.myPub)
      myAvatar.value = prof?.avatar || myAvatar.value
      myName.value = (prof?.displayName || '').trim() || myName.value || '我'
      if (prof) await saveMyProfileSnapshot({ displayName: myName.value, avatar: myAvatar.value, bio: prof.bio || '' })
    } catch { /* 没资料就用本机快照 */ }
  }
}
function onProfileUpdated() { void reloadMyProfile() }
function onSyncApplied() { void reloadMyProfile() }

onMounted(async () => {
  window.addEventListener('keydown', onScreenshotShortcut)
  window.addEventListener('nochat:profile-updated', onProfileUpdated)
  window.addEventListener('nochat:sync-applied', onSyncApplied)
  const desktop = (window as unknown as { nochatDesktop?: { onScreenshotShortcut?: (cb: () => void) => () => void } }).nochatDesktop
  offScreenshotShortcut = desktop?.onScreenshotShortcut?.(() => { void captureScreen() }) || null
  const snap = await readMyProfileSnapshot()
  if (snap) {
    myAvatar.value = snap.avatar
    myName.value = (snap.displayName || '').trim() || '我'
  }
  void reloadMyProfile()
  await store.refresh()
  await loadLast()
  await reloadMyProfile()
  const first = store.contactList[0]?.pubkey
    || store.groupList[0]?.id
    || store.SELF_CONV
  await select(first)
})

onUnmounted(() => {
  window.removeEventListener('nochat:profile-updated', onProfileUpdated)
  window.removeEventListener('nochat:sync-applied', onSyncApplied)
  if (toastTimer) clearTimeout(toastTimer)
  viewer.value = null
  window.removeEventListener('keydown', onScreenshotShortcut)
  offScreenshotShortcut?.()
  offScreenshotShortcut = null
})
</script>

<template>
  <section class="pc">
    <!-- 窗口条：只在桌面外壳里出现（Web 上整条不渲染，不留空带） -->
    <div v-if="isDesktopShell" class="pc-win">
      <img class="pc-win__logo" :src="logoSrc" alt="" />
      <span class="pc-win__title">NoChat · 主界面</span>
      <span class="pc-win__btns">
        <button class="pc-win__btn" aria-label="最小化" @click="winAction('min')">
          <NcIcon name="chevron-right" :size="14" class="pc-win__min" />
        </button>
        <button class="pc-win__btn" aria-label="最大化" @click="winAction('max')">
          <NcIcon name="monitor" :size="13" />
        </button>
        <button class="pc-win__btn pc-win__btn--close" aria-label="关闭" @click="winAction('close')">
          <NcIcon name="x" :size="14" />
        </button>
      </span>
    </div>

    <div class="pc__body">
      <!-- 图标栏 64 -->
      <nav class="pc-rail" aria-label="主导航">
        <img class="pc-rail__logo" :src="logoSrc" alt="NoChat" />
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('messages') }"
          :aria-current="railActive('messages') ? 'page' : undefined" title="消息" aria-label="消息" @click="router.push('/messages')">
          <NcIcon name="message-square" :size="19" />
          <span v-if="totalUnread" class="nc-badge pc-rail__badge">{{ badgeText(totalUnread) }}</span>
        </button>
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('contacts') }"
          :aria-current="railActive('contacts') ? 'page' : undefined" title="通讯录" aria-label="通讯录" @click="router.push('/contacts')">
          <NcIcon name="users" :size="19" />
        </button>
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('circles') }"
          :aria-current="railActive('circles') ? 'page' : undefined" title="发现" aria-label="发现" @click="router.push('/circle')">
          <NcIcon name="circle" :size="19" />
        </button>
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('me') }"
          :aria-current="railActive('me') ? 'page' : undefined" title="我" aria-label="我" @click="router.push('/me')">
          <NcIcon name="user" :size="19" />
        </button>
      </nav>

      <!-- 会话栏 -->
      <aside class="pc-list">
        <div class="pc-list__title">消息</div>
        <div class="pc-list__search">
          <label class="pc-list__field">
            <NcIcon name="search" :size="14" />
            <input v-model="search" type="search" placeholder="搜索" aria-label="搜索会话" />
          </label>
          <button class="pc-list__add" aria-label="发起会话" @click="router.push('/add-friend/no')">
            <NcIcon name="plus" :size="15" />
          </button>
        </div>

        <div class="pc-list__scroll">
          <div class="pc-list__sec">置顶会话</div>
          <button class="pc-row pc-row--pinned" :class="{ 'pc-row--on': isSelf }" @click="select(store.SELF_CONV)">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <img v-if="myAvatar" :src="myAvatar" alt="" />
              <template v-else>我</template>
            </span>
            <span class="pc-row__body">
              <span class="pc-row__name">多端传输助手</span>
              <span class="pc-row__desc">{{ summary(store.SELF_CONV) }}</span>
            </span>
            <span class="pc-row__aside">
              <span class="pc-row__time">{{ timeOf(store.SELF_CONV) }}</span>
            </span>
          </button>

          <template v-if="contacts.length || groups.length">
            <div class="pc-list__sec">全部会话</div>
            <button v-for="c in contacts" :key="c.pubkey" class="pc-row" :class="{ 'pc-row--on': convId === c.pubkey }" @click="select(c.pubkey)">
              <span class="nc-avatar nc-avatar--cell">
                <img v-if="avatarOf(c)" :src="avatarOf(c)" :alt="nameOf(c)" />
                <template v-else>{{ nameOf(c).slice(0, 1) }}</template>
              </span>
              <span class="pc-row__body">
                <span class="pc-row__name">{{ nameOf(c) }}</span>
                <span class="pc-row__desc">{{ summary(c.pubkey) }}</span>
              </span>
              <span class="pc-row__aside">
                <span class="pc-row__time">{{ timeOf(c.pubkey) }}</span>
                <span v-if="unreadOf(c.pubkey)" class="nc-badge">{{ badgeText(unreadOf(c.pubkey)) }}</span>
              </span>
            </button>
            <button v-for="g in groups" :key="g.id" class="pc-row" :class="{ 'pc-row--on': convId === g.id }" @click="select(g.id)">
              <span class="nc-avatar nc-avatar--cell nc-avatar--tint">群</span>
              <span class="pc-row__body">
                <span class="pc-row__name">{{ g.name || '群聊' }}（{{ g.members.length }} 人）</span>
                <span class="pc-row__desc">{{ summary(g.id) }}</span>
              </span>
              <span class="pc-row__aside">
                <span class="pc-row__time">{{ timeOf(g.id) }}</span>
                <span v-if="unreadOf(g.id)" class="nc-badge">{{ badgeText(unreadOf(g.id)) }}</span>
              </span>
            </button>
          </template>

          <NcEmptyState
            v-else
            class="pc-list__empty"
            icon="inbox"
            title="还没有会话。"
            action-label="去加好友"
            size="compact"
            @action="router.push('/add-friend/no')"
          />
        </div>
      </aside>

      <!-- 聊天区 -->
      <main class="pc-chat" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
        <div v-if="dragOver" class="pc-drop" aria-hidden="true">
          <NcIcon name="file" :size="28" />
          <span>松开即可发送文件到「{{ title }}」</span>
        </div>
        <header class="pc-chat__top">
          <span class="pc-chat__title">
            {{ title }}
            <small>{{ subtitle }}</small>
          </span>
          <button class="pc-icon" aria-label="会话资料" @click="openProfile">
            <NcIcon name="bell" :size="20" />
          </button>
          <button class="pc-icon" aria-label="语音通话" @click="call('voice')">
            <NcIcon name="phone" :size="20" />
          </button>
          <button class="pc-icon" aria-label="更多" @click="openProfile">
            <NcIcon name="more-horizontal" :size="20" />
          </button>
        </header>

        <div ref="listEl" class="pc-chat__msgs" @scroll.passive="onListScroll">
          <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>

          <NcEmptyState
            v-if="!store.messages.length"
            class="pc-chat__empty"
            icon="message-square"
            title="还没有消息"
          />

          <div v-for="m in store.messages" :key="m.id" class="nc-msg" :class="{ 'nc-msg--self': m.from === store.myPub }">
            <span class="nc-avatar nc-avatar--sm">
              <img v-if="msgAvatar(m)" :src="msgAvatar(m)" alt="" />
              <template v-else>{{ (m.from === store.myPub ? (myName || '我') : (isGroup ? memberName(m.from) : title)).slice(0, 1) }}</template>
            </span>
            <div class="nc-msg__body">
              <div v-if="m.from === store.myPub" class="nc-msg__sender nc-msg__sender--self">{{ myName || '我' }}</div>
              <div v-else class="nc-msg__sender">{{ isGroup ? memberName(m.from) : title }}</div>
              <button v-if="m.location" type="button" class="nc-bubble pc-location" @click="openLocation(m.location)">
                <span class="nc-location__map">
                  <img :src="mapSrc(m.location)" alt="" loading="lazy" @error="onMapError($event, m.location!)" />
                  <span class="nc-location__pin"><NcIcon name="location" :size="20" /></span>
                </span>
                <span class="nc-location__meta">
                  <span class="nc-location__name">{{ m.location.name || m.plaintext }}</span>
                  <span class="nc-location__coord">{{ coordText(m.location) }}</span>
                </span>
              </button>
              <div v-else-if="m.type === 'text'" class="nc-bubble">{{ m.plaintext }}</div>
              <div v-else-if="m.type === 'emoji'" class="nc-bubble nc-bubble--emoji">{{ m.plaintext }}</div>
              <button v-else-if="m.type === 'image'" type="button" class="nc-bubble nc-bubble--image nc-bubble--attachment" @click="openAttachment(m)">
                <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" alt="图片消息" />
                <span v-else class="nc-attachment-empty">[图片]</span>
              </button>
              <button v-else-if="m.type === 'file' && m.media?.dataUrl" type="button" class="nc-bubble nc-file nc-bubble--attachment" @click="openAttachment(m)">
                <span class="nc-file__icon">
                  <NcIcon name="file" :size="20" />
                </span>
                <span class="nc-file__body">
                  <span class="nc-file__name">{{ m.media.fileName || '文件' }}</span>
                  <span class="nc-file__size">点一下查看</span>
                </span>
              </button>
              <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click="playVoice(m)">
                <span class="nc-voice__play">
                  <NcIcon name="play" :size="16" />
                </span>
                <span>{{ voiceLabel(m) }}</span>
              </button>
              <div v-else class="nc-bubble">{{ m.plaintext || '[消息]' }}</div>
              <div class="nc-msg__time">{{ timeLabel(m.ts) }}</div>
            </div>
          </div>
        </div>

        <div class="pc-chat__tools">
          <div class="pc-chat__row">
            <button class="pc-icon pc-icon--lg" aria-label="表情" @click="showEmoji = !showEmoji">
              <NcIcon name="smile" :size="25" />
            </button>
            <label class="pc-icon pc-icon--lg nc-u-cursor" aria-label="图片">
              <NcIcon name="image" :size="24" />
              <input type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
            </label>
            <label class="pc-icon pc-icon--lg nc-u-cursor" aria-label="文件">
              <NcIcon name="paperclip" :size="24" />
              <input type="file" multiple class="nc-u-hidden" @change="onFiles" />
            </label>
            <button v-if="screenshotSupported" class="pc-icon pc-icon--lg" aria-label="屏幕截图" title="屏幕截图（浏览器会请求共享屏幕）" @click="captureScreen">
              <NcIcon name="monitor" :size="23" />
            </button>
            <span v-else class="pc-chat__limit" title="当前浏览器/平台不支持屏幕截图；桌面 Chrome 或 Edge 可授权屏幕共享后截图">截图需桌面浏览器授权</span>
            <textarea
              ref="inputEl"
              v-model="draft"
              class="pc-chat__input"
              rows="1"
              placeholder="发消息…"
              @input="onDraftInput" @paste="onPaste" @contextmenu="openInputMenu"
              @keydown="onInputKeydown"
              @compositionstart="onCompositionStart"
              @compositionend="onCompositionEnd"
            ></textarea>
            <button class="pc-chat__send" :disabled="!draft.trim() || sending" @click="sendText">发送</button>
          </div>
          <div v-if="showEmoji" class="pc-chat__emoji">
            <button v-for="e in EMOJIS" :key="e" @click="sendEmoji(e)">{{ e }}</button>
          </div>
          <div v-if="uploads.length" class="pc-uploads" aria-label="文件发送队列">
            <div v-for="u in uploads" :key="u.id" class="pc-upload" :class="`pc-upload--${u.phase}`">
              <span class="pc-upload__name" :title="u.name">{{ u.name }}</span>
              <span class="pc-upload__state">{{ uploadLabel(u) }}<template v-if="u.phase === 'reading' || u.phase === 'sending'"> · {{ u.progress }}%</template></span>
              <span class="pc-upload__bar"><i :style="{ width: `${u.progress}%` }"></i></span>
              <button v-if="u.phase === 'failed'" class="pc-upload__retry" @click="sendUpload(u)">重试</button>
              <button class="pc-upload__close" aria-label="移除" @click="removeUpload(u.id)">×</button>
            </div>
          </div>
        </div>
      </main>

      <!-- 资料栏：< 900 隐藏 -->
      <aside class="pc-info">
        <span class="nc-avatar pc-info__av">
          <img v-if="peer?.profile?.avatar" :src="peer.profile.avatar" :alt="title" />
          <template v-else>{{ title.slice(0, 1) }}</template>
        </span>
        <div class="pc-info__name">{{ title }}</div>
        <div v-if="peerNC" class="pc-info__id">NC号：{{ peerNC }}</div>
        <div v-else-if="peer?.profile?.bio" class="pc-info__id">{{ peer.profile.bio }}</div>

        <!-- S37：资料栏三个按钮等分不换行 -->
        <div class="pc-info__btns">
          <button class="pc-line" @click="select(convId)">发消息</button>
          <button class="pc-line" @click="call('voice')">语音通话</button>
          <button class="pc-line" @click="call('video')">视频通话</button>
        </div>

        <div class="pc-info__rows">
          <div v-if="peer?.remark" class="pc-info__row">
            <span class="pc-info__k">备注</span>
            <span class="pc-info__v">{{ peer.remark }}</span>
          </div>
          <div v-if="peer?.profile?.bio" class="pc-info__row">
            <span class="pc-info__k">签名</span>
            <span class="pc-info__v">{{ peer.profile.bio }}</span>
          </div>
          <div v-if="commonGroups" class="pc-info__row">
            <span class="pc-info__k">共同群聊</span>
            <span class="pc-info__v">{{ commonGroups }} 个</span>
          </div>
        </div>

        <div v-if="chatFiles.length" class="pc-info__files">
          <div class="pc-info__k">聊天文件</div>
          <div class="pc-info__thumbs">
            <span v-for="f in chatFiles" :key="f.id" class="pc-thumb">
              <img :src="f.src" :alt="f.name" />
              <span class="pc-thumb__name">{{ f.name }}</span>
            </span>
          </div>
        </div>
      </aside>
    </div>

    <AttachmentViewer
      v-if="viewer"
      :data-url="viewer.dataUrl"
      :file-name="viewer.fileName"
      :mime="viewer.mime"
      :is-image="viewer.isImage"
      @close="viewer = null"
    />

    <PcScreenshotOverlay
      v-if="screenshotOpen"
      :src="screenshotSrc"
      :width="screenshotW"
      :height="screenshotH"
      @close="screenshotOpen = false"
      @send="onScreenshotSend"
      @copy="onScreenshotCopy"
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
/* 窗口条 38（画布 #pc-main / #pc-window 顶条） */
.pc-win {
  flex: 0 0 38px; height: 38px; display: flex; align-items: center; gap: 8px;
  padding: 0 10px; background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.pc-win__logo { width: 19px; height: 19px; border-radius: 8px; display: block; }
.pc-win__title { font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-win__btns { margin-left: auto; display: flex; align-items: center; color: var(--text-secondary); }
.pc-win__btn {
  width: 36px; height: 28px; display: flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: inherit; border-radius: 8px; cursor: pointer;
  transition: background .14s ease, color .14s ease;
}
.pc-win__btn:hover { background: var(--search-bg); color: var(--text); }
.pc-win__btn--close { color: var(--danger); }
.pc-win__btn--close:hover { background: var(--danger-soft); color: var(--danger); }

.pc { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface); overflow: hidden; }
.pc__body { flex: 1; min-height: 0; display: flex; }

/* 图标栏 64：微信式导轨，消息/通讯录/发现/我；设置只在「我」里 */
.pc-rail {
  flex: 0 0 64px; display: flex; flex-direction: column; align-items: center;
  gap: 8px; padding: 12px 0;
  background: var(--topbar-bg); border-right: 1px solid var(--border);
}
.pc-rail__logo { width: 30px; height: 30px; border-radius: 8px; margin-bottom: 4px; display: block; }
.pc-rail__item {
  position: relative;
  width: 42px; height: 38px; border: 0; border-radius: 12px; background: transparent;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-secondary); cursor: pointer; transition: background .14s ease, color .14s ease;
}
.pc-rail__item:hover { background: var(--search-bg); color: var(--text); }
.pc-rail__badge { position: absolute; top: 2px; right: 2px; min-width: 18px; height: 18px; padding: 0 5px; background: var(--danger); color: #fff; font-size: calc(11px * var(--font-scale)); }
.pc-win__min { transform: rotate(90deg); }
.pc-rail__item--on { color: var(--primary); background: var(--primary-soft); }
.pc-rail__item--on:hover { color: var(--primary); background: var(--primary-soft); }

/* 会话栏 */
.pc-list {
  flex: 0 0 clamp(280px, 24vw, 320px); min-width: 0; display: flex; flex-direction: column;
  background: var(--tabbar-bg); border-right: 1px solid var(--border); overflow: hidden;
}
.pc-list__title { padding: 12px 14px 0; font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.pc-list__search { padding: 10px 12px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--border); }
.pc-list__field {
  flex: 1; min-width: 0; height: 30px; display: flex; align-items: center; gap: 6px;
  padding: 0 10px; background: var(--search-bg); border-radius: 8px;
  color: var(--text-tertiary); font-size: calc(12px * var(--font-scale));
}
.pc-list__field input {
  flex: 1; min-width: 0; border: 0; outline: none; background: transparent;
  font-size: calc(12px * var(--font-scale)); color: var(--text); font-family: inherit;
}
.pc-list__field input::placeholder { color: var(--text-tertiary); }
.pc-list__add {
  flex: 0 0 28px; width: 28px; height: 28px; border: 1px solid var(--border); border-radius: 8px;
  background: transparent; color: var(--text-secondary); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background .14s ease, color .14s ease;
}
.pc-list__add:hover { background: var(--primary-soft); color: var(--primary); border-color: var(--brand-line); }
.pc-list__scroll { flex: 1; min-height: 0; overflow-y: auto; }
.pc-list__sec { padding: 8px 12px 6px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); border-bottom: 1px solid var(--border); }
.pc-list__empty { padding: 8px 8px 18px; }
.pc-chat__empty { padding-top: 48px; }

.pc-row {
  width: 100%; display: flex; align-items: center; gap: 10px;
  padding: 10px 12px; border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); text-align: left; cursor: pointer;
  transition: background .14s ease;
}
.pc-row:hover { background: var(--surface-tint); }
.pc-row--pinned { background: var(--search-bg); }
.pc-row--on { background: var(--primary-soft); }
.pc-row--on:hover { background: var(--primary-soft); }
.pc-row__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.pc-row__name { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-row__desc { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-row__aside { flex: 0 0 auto; display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.pc-row__time { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); white-space: nowrap; }
.nc-msg__time { display: block; margin-top: 4px; font-size: calc(11px * var(--font-scale)); line-height: 14px; color: var(--text-tertiary); }

/* 聊天区 */
.pc-chat { flex: 1 1 360px; min-width: 0; min-height: 0; height: 100%; overflow: hidden; display: flex; flex-direction: column; background: var(--chat-bg); }
.pc-chat__top {
  flex: 0 0 50px; height: 50px; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; background: var(--topbar-bg); border-bottom: 1px solid var(--row-line);
}
.pc-chat__title { flex: 1; min-width: 0; font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-chat__title small { display: block; font-size: calc(11px * var(--font-scale)); font-weight: 400; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-icon {
  flex: 0 0 auto; width: 30px; height: 30px; border: 0; border-radius: 8px;
  background: transparent; color: var(--text-secondary); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background .14s ease, color .14s ease;
}
.pc-icon:hover { background: var(--search-bg); color: var(--text); }
.pc-icon--lg { width: 32px; height: 32px; }
.pc-chat__msgs {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 14px;
  padding: 14px 12px 6px; background: var(--chat-bg);
}
.pc-chat__tools { flex: 0 0 auto; border-top: 1px solid var(--row-line); background: var(--topbar-bg); }
.pc-chat__row { display: flex; align-items: flex-end; gap: 10px; padding: 7px 10px; }
.pc-chat__input {
  flex: 1; min-width: 0; height: 40px; min-height: 40px; max-height: 120px; resize: none;
  padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface); color: var(--text); font-size: calc(15px * var(--font-scale)); font-family: inherit;
  line-height: 1.4; outline: none; box-sizing: border-box; overflow-y: hidden;
  -webkit-appearance: none; appearance: none; scrollbar-width: none; -ms-overflow-style: none;
  transition: border-color .15s ease, background .15s ease;
}
.pc-chat__input::-webkit-scrollbar { display: none; width: 0; height: 0; }
.pc-chat__input::placeholder { color: var(--text-tertiary); }
.pc-chat__input:focus { border-color: var(--border-strong); background: var(--surface); }
.pc-chat__send {
  flex: 0 0 auto; height: 40px; padding: 0 14px; border: 0; border-radius: 6px;
  background: var(--success); color: var(--on-primary);
  font-size: calc(14px * var(--font-scale)); font-weight: 600; font-family: inherit; line-height: 1; cursor: pointer;
  transition: background .14s ease;
  -webkit-appearance: none; appearance: none;
}
.pc-chat__send:active { opacity: .82; }
.pc-chat__send:disabled { opacity: .42; cursor: not-allowed; }
/* 图片/文件消息做成可点按钮：去掉原生按钮外观，保留气泡与文件卡片布局 */
.nc-bubble--attachment {
  border: 0; font: inherit; cursor: pointer; text-align: left;
  -webkit-tap-highlight-color: transparent; appearance: none;
}
.nc-bubble--image.nc-bubble--attachment { padding: 0; }
.nc-file--attachment { max-width: 100%; }
.nc-attachment-empty { display: inline-block; padding: 10px 14px; }
.pc-chat__emoji {
  display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px;
  padding: 8px; background: var(--surface); border-top: 1px solid var(--row-line);
}
.pc-chat__emoji button {
  border: 0; background: transparent; border-radius: var(--radius-xs);
  min-height: 34px; font-size: calc(21px * var(--font-scale)); line-height: 1; cursor: pointer;
}
.pc-chat__emoji button:hover { background: var(--primary-soft); }

/* 资料栏 */
.pc-info {
  flex: 0 0 clamp(286px, 30vw, 300px); min-width: 0; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; gap: 9px;
  padding: 16px 14px; background: var(--surface); border-left: 1px solid var(--border);
}
.pc-info__av { width: 62px; height: 62px; flex: 0 0 62px; border-radius: 12px; font-size: calc(22px * var(--font-scale)); }
.pc-info__name { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-info__id { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-info__btns { display: flex; gap: 5px; width: 100%; margin-top: 2px; }
.pc-line {
  flex: 1 1 0; min-width: 0; padding: 9px 2px; border-radius: 12px;
  background: var(--surface); color: var(--primary-deep);
  border: 1px solid var(--brand-line); font-size: calc(12px * var(--font-scale)); font-weight: 600;
  font-family: inherit; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  transition: background .14s ease;
}
.pc-line:hover { background: var(--primary-wash); }
.pc-info__rows { width: 100%; border-top: 1px solid var(--row-line); margin-top: 6px; padding-top: 4px; }
.pc-info__row { display: flex; align-items: center; gap: 10px; padding: 8px 0; }
.pc-info__k { flex: 0 0 auto; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.pc-info__v { flex: 1; min-width: 0; font-size: calc(12px * var(--font-scale)); color: var(--text); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-info__files { width: 100%; border-top: 1px solid var(--row-line); margin-top: 4px; padding-top: 10px; }
.pc-info__thumbs { display: flex; gap: 6px; margin-top: 7px; }
.pc-thumb { flex: 0 0 56px; width: 56px; min-width: 0; }
.pc-thumb img { width: 56px; height: 42px; border-radius: 8px; object-fit: cover; display: block; background: var(--search-bg); }
.pc-thumb__name { display: block; margin-top: 3px; font-size: calc(9px * var(--font-scale)); line-height: 1.3; color: var(--text-tertiary); text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.pc-chat { position: relative; }
.pc-drop {
  position: absolute; inset: 8px; z-index: 5; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 8px;
  border: 2px dashed var(--primary); border-radius: 12px;
  background: var(--primary-wash); color: var(--primary-deep);
  font-size: calc(14px * var(--font-scale)); font-weight: 600; pointer-events: none;
}
.pc-chat__limit {
  align-self: center; max-width: 88px; color: var(--text-tertiary);
  font-size: calc(9px * var(--font-scale)); line-height: 1.2; text-align: center;
}
.pc-uploads { border-top: 1px solid var(--row-line); background: var(--surface); padding: 4px 10px 6px; }
.pc-upload { display: grid; grid-template-columns: minmax(0, 1fr) auto 56px auto auto; align-items: center; gap: 8px; min-height: 24px; font-size: calc(11px * var(--font-scale)); }
.pc-upload__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
.pc-upload__state { color: var(--text-tertiary); white-space: nowrap; }
.pc-upload__bar { height: 3px; background: var(--search-bg); border-radius: 3px; overflow: hidden; }
.pc-upload__bar i { display: block; height: 100%; background: var(--primary); transition: width .12s linear; }
.pc-upload--failed .pc-upload__bar i { background: var(--danger); }
.pc-upload--failed .pc-upload__state { color: var(--danger); }
.pc-upload__retry, .pc-upload__close { border: 0; background: transparent; color: var(--primary); font: inherit; cursor: pointer; padding: 2px 4px; }
.pc-upload__close { color: var(--text-tertiary); font-size: calc(14px * var(--font-scale)); }

/* 响应式：≥900 三栏；760–899 两栏（资料栏隐藏）；<760 单栏（会话栏隐藏） */
@media (max-width: 899px) {
  .pc-info { display: none; }
}
@media (max-width: 759px) {
  .pc-list { display: none; }
}
@media (min-width: 1024px) {
  .pc-list { flex-basis: 300px; }
  .pc-info { flex-basis: 290px; }
}
@media (min-width: 1200px) {
  .pc-list { flex-basis: 320px; }
  .pc-info { flex-basis: 300px; }
}

.pc-location { display: flex; flex-direction: column; width: 210px; padding: 0 !important; overflow: hidden; text-align: left; cursor: pointer; }
.nc-location__map { position: relative; display: block; width: 100%; height: 100px; background: linear-gradient(135deg, #dbe8f7, #c7d9ee); overflow: hidden; }
.nc-location__map img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-location__pin { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -60%); width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; background: rgba(47,111,237,.95); color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,.25); }
.nc-location__meta { display: flex; flex-direction: column; gap: 2px; padding: 7px 10px; color: inherit; }
.nc-location__name { font-size: calc(13px * var(--font-scale)); font-weight: 600; }
.nc-location__coord { font-size: calc(10px * var(--font-scale)); opacity: .72; }
</style>

