<script setup lang="ts">
import InputContextMenu from '../components/InputContextMenu.vue'
import { filesFromPasteEvent, readClipboardImageFile } from '../core/clipboard'
import { useInputContextMenu } from '../composables/useInputContextMenu'
import NcEmptyState from '../components/NcEmptyState.vue'
import { locateCurrentPlace } from '../core/meet-location'
import { mapTilePrimary, mapTileFallback, openMapUrl, formatCoord } from '../core/location-map'
import NcIcon from '../components/NcIcon.vue'
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { compressImage } from '../core/image'
import { getGroupRoles, requestGroupJoin, type GroupRoles, type GroupInviteInfo } from '../core/group'
import type { Message, Contact, LocationPayload } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import { getConversationPref, setConversationPref } from '../core/conversation-prefs'

const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const gid = computed(() => String(route.params.gid || ''))

const draft = ref('')
const inputEl = ref<HTMLTextAreaElement | null>(null)
const {
  visible: inputMenuVisible, x: inputMenuX, y: inputMenuY,
  hasSelection: inputMenuHasSelection, canPaste: inputMenuCanPaste,
  open: openInputMenu, close: closeInputMenu,
  copy: copyInput, cut: cutInput, paste: pasteInput, selectAll: selectAllInput
} = useInputContextMenu(() => inputEl.value)
let composing = false
let lastCompositionEnd = 0
const INPUT_MIN_HEIGHT = 40
const INPUT_MAX_HEIGHT = 120
const RECORD_CANCEL_DISTANCE = 56
const sending = ref(false)
const followBottom = ref(true)
const showEmoji = ref(false)
const showTools = ref(false)
const toolPage = ref(0)
const voiceMode = ref(false)
const showManage = ref(false)
const groupPrefs = ref<{ pinned?: boolean; muted?: boolean }>({})
const showEntries = ref(false) // W3：群聊页四入口菜单（资料/公告/成员/管理）
const showInvite = ref(false)
const toast = ref('')
const pendingConfirm = ref<{ kind: 'rotate' | 'leave' | 'kick'; pub?: string } | null>(null)
const confirmText = computed(() => {
  const action = pendingConfirm.value
  if (!action) return ''
  if (action.kind === 'rotate') return t('group.chat.rotateKeyConfirm')
  if (action.kind === 'leave') return t('group.chat.leaveConfirm')
  return t('group.chat.kickConfirm')
})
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

const group = computed(() => store.groupList.find(g => g.id === gid.value))
const memberCount = computed(() => group.value?.members.length || 0)
const groupName = computed(() => group.value?.name || t('group.defaultName'))
const announcement = computed(() => group.value?.announcement || '')
const editingName = ref(false)
const nameDraft = ref('')
const editingAnn = ref(false)
const annDraft = ref('')

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }
async function loadGroupPrefs() { groupPrefs.value = await getConversationPref(gid.value) }
async function toggleMute() {
  const muted = !groupPrefs.value.muted
  await setConversationPref(gid.value, { muted })
  groupPrefs.value = { ...groupPrefs.value, muted }
  flash(t(muted ? 'chatDetail.muteOn' : 'chatDetail.muteOff'))
}
async function togglePin() {
  const pinned = !groupPrefs.value.pinned
  await setConversationPref(gid.value, { pinned })
  groupPrefs.value = { ...groupPrefs.value, pinned }
  flash(t(pinned ? 'chatDetail.pinOn' : 'chatDetail.pinOff'))
}
// W2 群昵称真源：IndexedDB group.members[].groupNick（core/group.ts setGroupNick 写入）。
// Member 类型未声明该字段，用局部类型转换读取；群昵称优先于通讯录名。
function groupNickOf(pub: string): string {
  const ms = (group.value?.members || []) as Array<{ pubkey: string; groupNick?: string }>
  const m = ms.find(x => x.pubkey === pub)
  return (m?.groupNick || '').trim()
}
function nameOf(c: Contact) { return c.remark || storeProfile(c.pubkey)?.displayName || c.profile?.displayName || t('common.unnamedFriend') }
function memberName(pub: string) {
  if (pub === store.myPub) return '我'
  const gn = groupNickOf(pub)
  if (gn) return gn
  const c = store.contactList.find(c => c.pubkey === pub)
  return c ? nameOf(c) : (storeProfile(pub)?.displayName || t('common.unnamedFriend'))
}
function memberAvatar(pub: string): string {
  return storeProfile(pub)?.avatar || store.contactList.find(c => c.pubkey === pub)?.profile?.avatar || ''
}
function timeLabel(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const roles = ref<GroupRoles | null>(null)

// W3：群资料/群公告/群成员/群管理统一走 /group/:gid/* 路由
function go(path: string) { router.push(`/group/${gid.value}/${path}`) }

// W3/GRP-18：i18n 的 group.manage.hint 含"只能移出自己邀请的成员"，对群主不成立。
// 群主可移出任何其他成员；普通成员仅可移出自己邀请的非管理员——此处按角色覆盖提示，不越界改 i18n。
const manageHint = computed(() => {
  if (roles.value?.isOwner) return '作为群主，你可以移出群内任何其他成员；移出后群钥匙将更换。'
  return t('group.manage.hint')
})
async function loadRoles() {
  try { roles.value = await getGroupRoles(gid.value, store.myPub) } catch { roles.value = null }
}
function canKick(pub: string): boolean {
  if (pub === store.myPub || !roles.value) return false
  if (roles.value.isOwner) return pub !== roles.value.owner // 群主可踢其他任何成员
  // GRP-18：普通成员不能踢群主/管理员，即使 invitedBy 是自己
  if (pub === roles.value.owner || roles.value.admins.includes(pub)) return false
  const m = group.value?.members.find(x => x.pubkey === pub)
  return !!m && m.invitedBy === store.myPub
}

// 扫码入群：GroupView 作为「申请页」承接；未入群时不进入聊天室，只显示申请状态。
const joinPhase = ref<'sending' | 'sent' | 'error' | ''>('')
const joinText = ref('')
async function handleJoinFromScan(): Promise<boolean> {
  if (String(route.query.join || '') !== '1' || !gid.value) return false
  joinPhase.value = 'sending'
  joinText.value = '正在提交入群申请…'
  const info: GroupInviteInfo = {
    gid: gid.value,
    token: String(route.query.t || ''),
    expiresAtSec: Number(route.query.x || 0),
    owner: String(route.query.o || ''),
    ownerXpub: route.query.ox ? String(route.query.ox) : undefined
  }
  try {
    const r = await requestGroupJoin(info)
    if (r.status === 'already-member') {
      joinPhase.value = ''
      await router.replace({ path: `/group/${gid.value}` })
      return false
    }
    joinPhase.value = 'sent'
    joinText.value = r.published
      ? '入群申请已发送，等待群主或管理员确认'
      : '网络暂时不可用，申请已保存在本机；联网后请重新扫码提交'
    await router.replace({ path: `/group/${gid.value}` })
    return true
  } catch (e) {
    joinPhase.value = 'error'
    joinText.value = e instanceof Error && e.message ? e.message : '入群申请发送失败'
    await router.replace({ path: `/group/${gid.value}` })
    return true
  }
}

function startEditName() { nameDraft.value = groupName.value; editingName.value = true }
async function saveName() { await store.renameGroup(gid.value, nameDraft.value); editingName.value = false; flash(t('group.chat.nameUpdated')) }
function startEditAnn() { annDraft.value = announcement.value; editingAnn.value = true }
async function saveAnn() { await store.setGroupAnnouncement(gid.value, annDraft.value); editingAnn.value = false; flash(t('group.chat.noticeUpdated')) }
function rotateKey() { pendingConfirm.value = { kind: 'rotate' } }
function leave() { pendingConfirm.value = { kind: 'leave' } }
async function doConfirm() {
  const action = pendingConfirm.value
  pendingConfirm.value = null
  if (!action) return
  if (action.kind === 'rotate') {
    const ok = await store.rotateGroupKey(gid.value)
    flash(ok ? t('group.chat.keyRotated') : t('group.chat.keyRotateFail'))
    return
  }
  if (action.kind === 'leave') {
    await store.leaveGroup(gid.value)
    router.push('/messages')
    return
  }
  if (!action.pub) return
  const ok = await store.kick(gid.value, action.pub)
  flash(ok ? t('group.chat.kicked') : t('group.chat.kickFail'))
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(blob)
  })
}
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

async function sendText() {
  const text = draft.value.trim()
  if (!text || sending.value) return
  sending.value = true
  draft.value = ''
  showEmoji.value = false
  void nextTick(autoResize)
  try {
    await store.send(gid.value, { type: 'text', text })
    await scrollBottom(true)
  } catch {
    flash(t('group.chat.sendFail'))
    restoreDraft(text)
  } finally {
    sending.value = false
  }
}

async function sendEmoji(e: string) {
  if (sending.value) return
  sending.value = true
  showEmoji.value = false
  try {
    await store.send(gid.value, { type: 'emoji', text: e })
    await scrollBottom(true)
  } catch {
    flash(t('group.chat.sendFail'))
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

async function shareLocation() {
  try {
    const place = await locateCurrentPlace()
    await store.send(gid.value, {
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
  img.dataset.fallback = '1'; img.src = mapTileFallback(loc)
}
function openLocation(loc: LocationPayload) { try { window.open(openMapUrl(loc), '_blank', 'noopener,noreferrer') } catch { /* ignore */ } }
function coordText(loc: LocationPayload): string { return formatCoord(loc) }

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
    await store.send(gid.value, { type: 'image', media: { mime, dataUrl } })
    await scrollBottom(true)
  } catch {
    flash(t('group.chat.imageFail'))
  } finally {
    sending.value = false
  }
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
    flash(t('group.chat.record.unsupported'))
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
  if (!stream) { releaseRecPointer(); flash(t('group.chat.record.micDenied')); return }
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
        await store.send(gid.value, { type: 'voice', media: { mime: blob.type || 'audio/webm', dataUrl, durationMs } })
        await scrollBottom(true)
      } catch { flash(t('group.chat.record.sendFail')) }
    }
    recStart = Date.now()
    mr.start()
    recording.value = true
    timer = window.setInterval(() => (recordingSeconds.value = Math.floor((Date.now() - recStart) / 1000)), 500)
  } catch {
    recorder = null
    stopMicTracks()
    flash(t('group.chat.record.micDenied'))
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
function playVoice(m: Message) {
  if (!m.media?.dataUrl) return
  new Audio(m.media.dataUrl).play().catch(() => flash(t('group.chat.record.playFail')))
}
function voiceLabel(m: Message) { return t('group.chat.voiceSeconds', { n: Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000)) }) }
/** 画布 .chat-time：消息区顶部居中一条「今天 09:18」 */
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

function kick(pub: string) { pendingConfirm.value = { kind: 'kick', pub } }
async function invite(pub: string) {
  try { await store.invite(gid.value, pub); showInvite.value = false; flash(t('group.chat.invited')) }
  catch { flash(t('group.chat.inviteFail')) }
}

const invitable = computed(() => store.contactList.filter(c => !group.value?.members.some(m => m.pubkey === c.pubkey)))

watch(() => store.messages.map(m => m.id).join(','), () => { void scrollBottom() })
onMounted(async () => {
  await store.refresh()
  const applying = await handleJoinFromScan()
  if (applying) return
  await loadRoles()
  await loadGroupPrefs()
  await store.loadMessages(gid.value)
  await scrollBottom(true)
  await nextTick()
  autoResize()
  // group-leave 兜底路由以 ?sub=leave 跳到本页，自动触发页内退群确认
  if (route.query.sub === 'leave' && gid.value) void leave()
})
onUnmounted(() => {
  abortRecording()
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <section v-if="joinPhase" class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.replace('/messages')">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">入群申请</span>
      <span class="nc-header__spacer" />
    </header>
    <div class="nc-page__body nc-page__scroll g-body">
      <div class="nc-profile-hero">
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ joinPhase === 'sending' ? '正在申请加入群聊' : joinPhase === 'sent' ? '申请已提交' : '申请未发出' }}</div>
          <div class="nc-profile-hero__id">{{ joinText }}</div>
        </div>
      </div>
      <button class="nc-btn nc-btn--primary nc-btn--block" @click="router.replace('/messages')">返回消息</button>
    </div>
  </section>
  <section v-else class="nc-page nc-page--chat">
    <header class="nc-header nc-header--group">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <div class="nc-u-clickable-title" @click="showManage = true">
        <div class="g-head__name">{{ groupName }}</div>
        <div class="g-head__sub">{{ t('group.memberCount', { count: memberCount }) }} · {{ t('about.e2ee') }}</div>
      </div>
      <div class="nc-header__actions">
        <button type="button" class="nc-icon-btn" :aria-label="t('group.settings.title')" @click="showManage = true"><NcIcon name="more-horizontal" :size="22" /></button>
      </div>
    </header>
    <div ref="listEl" class="nc-chat__messages" @scroll.passive="onListScroll">
      <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>
      <NcEmptyState
        v-if="!store.messages.length"
        :title="t('group.chat.emptyTitle')"
        :action-label="t('group.chat.inviteButton')"
        icon="message-square"
        @action="showInvite = true"
      />
      <div v-for="m in store.messages" :key="m.id" class="nc-msg" :class="{ 'nc-msg--self': m.from === store.myPub }">
        <span class="nc-avatar nc-avatar--sm">
          <img v-if="memberAvatar(m.from)" :src="memberAvatar(m.from)" alt="" />
          <template v-else>{{ memberName(m.from).slice(0, 1) }}</template>
        </span>
        <div class="nc-msg__body">
          <div v-if="m.from !== store.myPub" class="nc-msg__sender">{{ memberName(m.from) }}</div>
          <button v-if="m.location" type="button" class="nc-bubble nc-location" @click="openLocation(m.location)">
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
          <div v-else-if="m.type === 'image'" class="nc-bubble nc-bubble--image">
            <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" :alt="t('group.chat.imageAlt')" /><span v-else>{{ t('group.chat.imagePlaceholder') }}</span>
          </div>
          <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click="playVoice(m)">
            <span class="nc-voice__play"><NcIcon name="play" :size="16" /></span>
            <span>{{ voiceLabel(m) }}</span>
          </button>
          <div v-else class="nc-bubble">{{ m.plaintext || t('group.chat.messagePlaceholder') }}</div>
          <div class="nc-msg__time">{{ timeLabel(m.ts) }}</div>
        </div>
      </div>
    </div>

    <div class="nc-compose">
      <div v-if="recording" class="nc-compose__recording" :class="{ 'is-cancel': recordCancelling }">
        <template v-if="recordCancelling">{{ t('common.cancel') }}</template>
        <template v-else>{{ t('chat.holdHint') }} · {{ recordingSeconds }}″</template>
      </div>
      <div class="nc-compose__row">
        <button type="button" class="nc-compose__circle nc-compose__mode" :aria-label="voiceMode ? t('group.chat.placeholder') : t('chat.holdToTalk')" @click="toggleVoiceMode">
          <NcIcon :name="voiceMode ? 'keyboard' : 'voice-wave'" :size="22" />
        </button>
        <div v-if="!voiceMode" class="nc-compose__field">
          <textarea ref="inputEl" v-model="draft" class="nc-compose__input" rows="1" :placeholder="t('group.chat.placeholder')"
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
      </div>      <div v-if="showTools" class="nc-compose__tools">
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
            <button type="button" class="nc-compose__tool" @click="showEmoji = true; showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="smile" :size="26" /></span>
              <span>{{ t('aria.emoji') }}</span>
            </button>
            <button type="button" class="nc-compose__tool" @click="showEntries = true; showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="users" :size="26" /></span>
              <span>{{ t('group.manage.title') }}</span>
            </button>
          </div>
          <div v-show="toolPage === 1" class="nc-compose__grid">
            <button type="button" class="nc-compose__tool" @click="voiceMode = true; showTools = false">
              <span class="nc-compose__toolicon"><NcIcon name="mic" :size="26" /></span>
              <span>{{ t('chat.holdToTalk') }}</span>
            </button>
            <button type="button" class="nc-compose__tool" @click="shareLocation">
              <span class="nc-compose__toolicon"><NcIcon name="location" :size="26" /></span>
              <span>{{ t('chat.tools.location') }}</span>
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

    <!-- 群聊设置：NC-227/228 微信式八宫格 -->
    <div v-if="showManage" class="nc-overlay" @click.self="showManage = false">
      <div class="g-sheet">
        <div class="g-sheet__grab" aria-hidden="true"></div>
        <div class="g-sheet__title">{{ t('group.settings.title') }}</div>
        <div class="g-sheet__grid">
          <button type="button" class="g-sheet__item" @click="showManage=false; go('notice')"><span class="g-sheet__ico"><NcIcon name="clipboard" :size="20" /></span><span>{{ t('group.notice') }}</span></button>
          <button type="button" class="g-sheet__item" @click="showManage=false; go('nickname')"><span class="g-sheet__ico"><NcIcon name="user" :size="20" /></span><span>{{ t('group.myNickname') }}</span></button>
          <button type="button" class="g-sheet__item" @click="toggleMute"><span class="g-sheet__ico"><NcIcon name="bell" :size="20" /></span><span>{{ t('group.mute') }}</span></button>
          <button type="button" class="g-sheet__item" @click="togglePin"><span class="g-sheet__ico"><NcIcon name="star" :size="20" /></span><span>{{ t('group.pinned') }}</span></button>
          <button type="button" class="g-sheet__item" @click="showManage=false; go('members')"><span class="g-sheet__ico"><NcIcon name="users" :size="20" /></span><span>{{ t('group.members') }}</span></button>
          <button type="button" class="g-sheet__item" @click="showManage=false; showInvite=true"><span class="g-sheet__ico"><NcIcon name="user-plus" :size="20" /></span><span>{{ t('group.chat.inviteShort') }}</span></button>
          <button type="button" class="g-sheet__item" @click="showManage=false; go('qr')"><span class="g-sheet__ico"><NcIcon name="qr-code" :size="20" /></span><span>{{ t('group.qrCode') }}</span></button>
          <button type="button" class="g-sheet__item g-sheet__item--danger" @click="showManage=false; leave()"><span class="g-sheet__ico"><NcIcon name="trash" :size="20" /></span><span>{{ t('group.leave.confirm') }}</span></button>
        </div>
      </div>
    </div>
    <!-- W3：群聊页四入口（群资料/群公告/群成员/群管理），统一跳 /group/:gid/* -->
    <div v-if="showEntries" class="nc-overlay" @click.self="showEntries = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('group.info.title') }}</div>
        <div class="nc-menu">
          <button @click="go('info')">{{ t('group.info.title') }}</button>
          <button @click="go('notice')">{{ t('group.notice') }}</button>
          <button @click="go('members')">{{ t('group.members') }}</button>
          <button v-if="roles?.isOwner" @click="go('manage')">{{ t('group.manage.title') }}</button>
        </div>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="showEntries=false">{{ t('common.cancel') }}</button>
      </div>
    </div>

    <!-- 邀请好友 -->
    <div v-if="showInvite" class="nc-overlay" @click.self="showInvite = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('group.chat.inviteButton') }}</div>
        <div v-if="!invitable.length" class="nc-empty">{{ t('group.chat.inviteEmpty') }}</div>
        <div class="nc-menu">
          <button v-for="c in invitable" :key="c.pubkey" @click="invite(c.pubkey)">
            <span class="nc-avatar nc-avatar--sm">{{ nameOf(c).slice(0,1) }}</span>
            {{ nameOf(c) }}
          </button>
        </div>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="showInvite=false">{{ t('common.cancel') }}</button>
      </div>
    </div>

    <div v-if="pendingConfirm" class="nc-modal-scrim" @click.self="pendingConfirm = null">
      <div class="nc-modal">
        <p class="nc-modal__text">{{ confirmText }}</p>
        <div class="nc-modal__actions">
          <button class="nc-btn nc-btn--ghost" @click="pendingConfirm = null">{{ t('common.cancel') }}</button>
          <button class="nc-btn nc-btn--primary" @click="doConfirm">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
  <InputContextMenu
    :visible="inputMenuVisible" :x="inputMenuX" :y="inputMenuY"
    :has-selection="inputMenuHasSelection" :can-paste="inputMenuCanPaste"
    @close="closeInputMenu" @copy="copyInput" @cut="cutInput" @paste="pasteInput" @select-all="selectAllInput"
  />
</template>

<style scoped>
/* UI 接线批次3：顶栏 / 列表 / 按钮统一走设计 Token */
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-choice { display: block; width: 100%; min-height: 46px; margin-top: 8px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); color: var(--text); font-size: calc(16px * var(--font-scale)); font-weight: 600; text-align: center; cursor: pointer; font-family: inherit; }
.nc-choice--on { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-dev-lead { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-input, .nc-textarea { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
.nc-sheet { border-radius: 12px; border: 1px solid var(--border); }

.g-body { padding: 16px; }
.nc-page--chat { position: relative; }
.nc-bubble--image img { border-radius: 8px; }

/* 微信式输入区（群聊）：与单聊保持同一手感 */
.nc-compose { padding: 8px 10px calc(var(--safe-bottom) + 8px); background: var(--tabbar-bg); }
.nc-compose__row { display: flex; gap: 8px; min-height: 52px; align-items: center; }
.nc-compose__circle {
  flex: 0 0 32px; width: 32px; height: 32px; min-width: 32px; padding: 0;
  display: grid; place-items: center; border: 1px solid var(--border-strong, #b7b7b7); border-radius: 50%;
  background: transparent; color: var(--text); cursor: pointer;
}
.nc-compose__circle:active { opacity: .6; }
.nc-compose__field { position: relative; flex: 1; min-width: 0; }
.nc-compose__input {
  width: 100%; height: 40px; min-height: 40px; max-height: 120px; padding: 8px 38px 8px 12px;
  border: 0; border-radius: 6px; background: var(--surface); color: var(--text); resize: none;
  font-family: inherit; font-size: calc(16px * var(--font-scale)); line-height: 1.4;
  outline: none; box-sizing: border-box; overflow-y: hidden; -webkit-appearance: none; appearance: none;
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
  flex: 1; height: 40px; min-width: 0; border: 0; border-radius: 6px; background: var(--surface);
  color: var(--text); font-family: inherit; font-size: calc(16px * var(--font-scale));
  cursor: pointer; -webkit-touch-callout: none; user-select: none;
}
.nc-compose__send {
  flex: none; height: 40px; min-height: 40px; padding: 0 14px; border: 0; border-radius: 6px;
  background: var(--success); color: var(--on-primary); font-family: inherit;
  font-size: calc(14px * var(--font-scale)); font-weight: 600; line-height: 1;
  white-space: nowrap; cursor: pointer; -webkit-appearance: none; appearance: none;
}
.nc-compose__send:active { opacity: .82; }
.nc-compose__tools { padding: 12px 4px 6px; border-top: 1px solid var(--row-line); background: var(--tabbar-bg); }
.nc-compose__pages { width: 100%; }
.nc-compose__grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px 6px; }
.nc-compose__tool {
  display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 0; padding: 0;
  border: 0; background: transparent; color: var(--text-secondary); font-family: inherit;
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

.nc-location { display: flex; flex-direction: column; width: min(220px, 64vw); padding: 0 !important; overflow: hidden; text-align: left; cursor: pointer; }
.nc-location__map { position: relative; display: block; width: 100%; height: 110px; background: linear-gradient(135deg, #dbe8f7, #c7d9ee); overflow: hidden; }
.nc-location__map img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-location__pin { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -60%); width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: rgba(47,111,237,.95); color: #fff; box-shadow: 0 4px 12px rgba(0,0,0,.25); }
.nc-location__pin svg { width: 20px; height: 20px; }
.nc-location__meta { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; color: inherit; }
.nc-location__name { font-size: calc(14px * var(--font-scale)); font-weight: 600; line-height: 1.35; }
.nc-location__coord { font-size: calc(11px * var(--font-scale)); opacity: .72; }
.nc-page--chat .nc-bubble.nc-location::after { display: none; }
/* NC-227/228 群聊主态：按 FigCraft 节点 1:1 对齐 */
.nc-page--chat .nc-header--group { min-height: 56px; padding: 0 11px; background: #EDEDED; border-bottom-color: #E5E5E5; }
.nc-page--chat .nc-header--group .nc-icon-btn { width: 34px; min-width: 34px; padding: 0; color: #111318; }
.nc-page--chat .nc-header--group .nc-u-clickable-title { display: flex; flex-direction: column; justify-content: center; gap: 2px; min-width: 0; flex: 1; }
.g-head__name { font-size: 16px; line-height: 21px; font-weight: 600; color: #111318; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.g-head__sub { font-size: 11px; line-height: 15px; color: #5F6772; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-page--chat .nc-chat__messages { background: #EDEDED; padding: 12px 16px; gap: 14px; }
.nc-page--chat .nc-msg { gap: 0; align-items: flex-start; }
.nc-page--chat .nc-msg__body { max-width: 219px; width: 100%; }
.nc-page--chat .nc-msg--self .nc-msg__body { align-items: flex-end; }
.nc-page--chat .nc-msg__sender { font-size: 11px; line-height: 15px; color: #5F6772; margin: 0 0 6px; }
.nc-page--chat .nc-msg__time { font-size: calc(11px * var(--font-scale)); line-height: 14px; color: var(--text-tertiary); margin-top: 4px; }
.nc-page--chat .nc-bubble { width: fit-content; max-width: 100%; padding: 10px 12px; border: 0; border-radius: 8px; background: #FFFFFF; color: #111318; box-shadow: none; font-size: 14px; line-height: 18px; }
.nc-page--chat .nc-msg--self .nc-bubble { background: #2F6FED; color: #FFFFFF; border-radius: 8px; }
.nc-page--chat .nc-bubble::after { display: block !important; content: ''; position: absolute; top: 12px; left: -8px; width: 0; height: 0; border-top: 6px solid transparent; border-bottom: 6px solid transparent; border-right: 9px solid #FFFFFF; }
.nc-page--chat .nc-msg--self .nc-bubble::after { left: auto; right: -8px; border-right: 0; border-left: 9px solid #2F6FED; }
.nc-page--chat .nc-bubble.nc-bubble--image, .nc-page--chat .nc-bubble.nc-bubble--emoji { background: transparent; }
.nc-page--chat .nc-bubble.nc-bubble--image::after, .nc-page--chat .nc-bubble.nc-bubble--emoji::after { display: none !important; }
.nc-page--chat .nc-compose { background: #FFFFFF; padding: 8px 15px calc(var(--safe-bottom) + 8px); }
.nc-page--chat .nc-compose__row { gap: 8px; }
.nc-page--chat .nc-compose__input { background: #F5F6F8; border-radius: 8px; padding-right: 38px; }
.nc-page--chat .nc-compose__send { width: 44px; height: 36px; min-height: 36px; padding: 0; border-radius: 18px; background: #2F6FED; display: grid; place-items: center; }
.nc-page--chat .nc-compose__send:disabled { opacity: .45; }
.g-sheet { position: absolute; left: 0; right: 0; bottom: 0; width: min(390px, 100vw); min-height: 392px; margin: 0 auto; padding: 10px 20px 24px; border-radius: 14px 14px 0 0; background: #FFFFFF; box-shadow: 0 -8px 30px rgba(0,0,0,.12); }
.g-sheet__grab { width: 36px; height: 4px; margin: 0 auto 14px; border-radius: 2px; background: #E5E5E5; }
.g-sheet__title { height: 21px; margin: 0 0 11px; font-size: 16px; line-height: 21px; font-weight: 600; color: #111318; }
.g-sheet__grid { display: grid; grid-template-columns: repeat(4, 1fr); column-gap: 10px; row-gap: 10px; }
.g-sheet__item { min-width: 0; height: 70px; padding: 0; border: 0; border-radius: 8px; background: #EDEDED; color: #111318; font-family: inherit; font-size: 11px; line-height: 15px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; cursor: pointer; }
.g-sheet__item--danger { color: #E5484D; }
.g-sheet__ico { width: 20px; height: 20px; display: grid; place-items: center; }
</style>




