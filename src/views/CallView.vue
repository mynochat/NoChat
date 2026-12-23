<script setup lang="ts">
// 通话 · 语音 / 视频（画布 #chat-voice-call、#chat-video-call，01 篇 S67 / S101）
//
// 真实 WebRTC：进入本页即向对端发起通话信令（CALL_SIGNAL 1050，经中继交换 SDP/ICE），
// 收到 answer 且 ICE 连通后才显示「已接通」并开始计时。未接通不谎报。
// 被叫端由 App.vue 的来电浮层接听后跳转进来，此时会话已建立，本页只挂 UI。
// 媒体点对点直连，不经中继；信令密文封装，中继只见密文与路由标签。
import NcIcon from '../components/NcIcon.vue'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import {
  callAvailable, startOutgoing, setMuted, setSpeaker, endCall, reset,
  onState, onLocalStream, onRemoteStream, getState, getLocalStream, getRemoteStream,
  prewarmIce, onCallQuality, switchCallMode, flipCamera, getFacingMode, onVideoMode,
  type CallState,
} from '../core/call'
import type { CallQuality } from '../core/call-turn'
import {
  MAX_GROUP_SIZE, startGroupCall, leaveGroupCall, setGroupMuted, setGroupSpeaker,
  onGroupState, onGroupLocalStream, onGroupRemoteStream, onGroupParticipants, onGroupNotice, onGroupEnded,
  getGroupState, getGroupParticipants, getGroupRemoteStreams, flipGroupCamera, getGroupFacingMode,
  type GroupCallState,
} from '../core/call-group'
import CallGroupInvite from '../components/CallGroupInvite.vue'
// P2-D：可选能力用命名空间调用，旧 mock 只导出部分函数时也不会炸。
import * as callCore from '../core/call'
import * as groupCore from '../core/call-group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

const { t } = useI18n()

const convId = computed(() => String(route.params.convId || ''))
// 通话中可真实切换，因此用本地 ref 而不是一次性读路由；路由只负责初始模式。
const isVideo = ref(String(route.query.video || '') === '1')
/** 被叫接听后跳进来：会话已在 App.vue 的 acceptIncoming 建立，本页不再发 offer。 */
const isIncoming = computed(() => String(route.query.incoming || '') === '1')
/** 群来电：从 CallGroupInvite 带 sid/from 进来，必须沿用同一会话接听。 */
const isGroupIncoming = computed(() => isGroup.value && isIncoming.value && String(route.query.groupInvite || '') === '1')
const groupInviteSid = computed(() => String(route.query.sid || ''))
const groupInviteFrom = computed(() => String(route.query.from || ''))
const answerHint = computed(() => {
  if (typeof callCore.callAnswerSurface !== 'function') return 'PWA 请打开应用接听'
  return callCore.callAnswerSurface() === 'native-fullscreen'
    ? '原生壳显示全屏来电页'
    : 'PWA 请打开应用接听'
})
/** convId 命中本地群记录 → 走多人 mesh；否则完全沿用原 1:1 路径。 */
const group = computed(() => store.groupList.find(g => g.id === convId.value))
const isGroup = computed(() => !!group.value)
const groupName = computed(() => group.value?.name || '群聊')

const peer = computed(() => store.contactList.find(c => c.pubkey === convId.value))
const peerName = computed(() => {
  if (isGroup.value) return groupName.value
  return peer.value ? (peer.value.remark || storeProfile(convId.value)?.displayName || peer.value.profile?.displayName || t('common.unnamedFriend')) : (storeProfile(convId.value)?.displayName || t('common.unnamedFriend'))
})
const peerAvatar = computed(() => storeProfile(convId.value)?.avatar || peer.value?.profile?.avatar || '')

const muted = ref(false)
const speakerOn = ref(true)
const flipped = ref(isVideo.value) // 仅前置摄像头预览做镜像；翻转本身切 facingMode
const seconds = ref(0)
const status = ref<CallState>(getState())
const toast = ref('')
const localVideo = ref<HTMLVideoElement | null>(null)
const remoteVideo = ref<HTMLVideoElement | null>(null)
const remoteAudio = ref<HTMLAudioElement | null>(null)
const audioBlocked = ref(false)

// 群通话网格状态：每个远端一格，stream 一到就挂到对应的 video/audio 元素上。
interface GroupTile { edPub: string; name: string; avatar: string; stream: MediaStream | null }
const groupTiles = ref<GroupTile[]>([])
const groupRemoteEls = new Map<string, HTMLMediaElement>()
const groupCount = computed(() => isGroup.value ? groupTiles.value.length + 1 : 0)

let timer: number | undefined
let startedAt = 0
let offState: (() => void) | null = null
let offLocal: (() => void) | null = null
let offRemote: (() => void) | null = null
let offVideo: (() => void) | null = null
let offGroupState: (() => void) | null = null
let offGroupLocal: (() => void) | null = null
let offGroupRemote: (() => void) | null = null
let offGroupParticipants: (() => void) | null = null
let offGroupNotice: (() => void) | null = null
let offGroupEnded: (() => void) | null = null

const clock = computed(() => {
  const m = String(Math.floor(seconds.value / 60)).padStart(2, '0')
  const s = String(seconds.value % 60).padStart(2, '0')
  return `${m}:${s}`
})

const statusText = computed(() => {
  if (isGroup.value) {
    switch (status.value) {
      case 'connecting': return '正在接通群通话…'
      case 'connected': return `群通话中 · ${groupCount.value} 人`
      case 'ended': return '群通话已结束'
      case 'error': return '群通话未接通'
      default: return '准备群通话…'
    }
  }
  switch (status.value) {
    case 'connecting': return '正在呼叫…'
    case 'connected': return '已接通'
    case 'ended': return isIncoming.value ? '通话已结束' : '对方未接听'
    case 'error': return '通话未接通'
    default: return '准备中…'
  }
})

/** 主叫超时后显示：预约通话 + 重拨。 */
const showRetry = computed(() => !isGroup.value && !isIncoming.value && (status.value === 'ended' || status.value === 'error'))

const callQuality = ref<CallQuality>('unknown')
let offQuality: (() => void) | null = null

const qualityText = computed(() => {
  switch (callQuality.value) {
    case 'direct-fast': return t('call.quality.fast')
    case 'direct': return t('call.quality.direct')
    case 'relay': return t('call.quality.relay')
    default: return ''
  }
})
/** 重拨：发完 offer 回到等待（保留媒体，重建 pc）。 */
function retry() {
  status.value = 'connecting'
  flipped.value = isVideo.value
  void doStartOutgoing()
}

/** CALL-14：发消息预约通话。App.vue 已监听 nochat:book-call，这里只负责派发。 */
function sendBookMsg() {
  window.dispatchEvent(new CustomEvent('nochat:book-call', {
    detail: { peer: convId.value, video: isVideo.value }
  }))
  void router.replace({ path: '/chat/' + convId.value })
}

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2400)
}

function stopTimer() {
  if (timer) { clearInterval(timer); timer = undefined }
}

function applyState(s: CallState) {
  status.value = s
  if (s === 'connected' && !startedAt) {
    startedAt = Date.now()
    seconds.value = 0
    stopTimer()
    timer = window.setInterval(() => { seconds.value = Math.floor((Date.now() - startedAt) / 1000) }, 1000)
  } else if (s === 'ended' || s === 'error') {
    stopTimer()
  }
}

function tryPlay(el: HTMLMediaElement | null): void {
  if (!el) return
  const ret = el.play?.()
  if (ret && typeof ret.catch === 'function') {
    ret.then(() => { audioBlocked.value = false }).catch(() => { audioBlocked.value = true })
  }
}
function enableRemoteAudio(): void {
  tryPlay(remoteAudio.value)
  tryPlay(remoteVideo.value)
}
function bindStreams() {
  if (localVideo.value) {
    const s = getLocalStream()
    if (s) localVideo.value.srcObject = s
  }
  if (remoteVideo.value) {
    const s = getRemoteStream()
    if (s) { remoteVideo.value.srcObject = s; tryPlay(remoteVideo.value) }
  }
  if (remoteAudio.value) {
    const s = getRemoteStream()
    if (s && remoteAudio.value.srcObject !== s) {
      remoteAudio.value.srcObject = s
      tryPlay(remoteAudio.value)
    }
  }
}

function toggleMute() {
  muted.value = !muted.value
  if (isGroup.value) {
    setGroupMuted(muted.value)
    flash(muted.value ? '已静音' : '已取消静音')
    return
  }
  setMuted(muted.value)
  flash(muted.value ? t('call.muted') : t('call.unmuted'))
}
function toggleSpeaker() {
  speakerOn.value = !speakerOn.value
  if (isGroup.value) {
    setGroupSpeaker(speakerOn.value)
    flash(speakerOn.value ? '已打开扬声器' : '已关闭扬声器')
    return
  }
  setSpeaker(speakerOn.value)
  flash(speakerOn.value ? t('call.speakerOn') : t('call.speakerOff'))
}
/** CALL-08：真正切前后摄像头（facingMode + replaceTrack），不是 CSS 镜像。 */
async function toggleFlip() {
  if (!isVideo.value) return
  if (isGroup.value) {
    const ok = await flipGroupCamera()
    if (!ok) { flash('无法切换摄像头，请检查权限'); return }
    flipped.value = getGroupFacingMode() === 'user'
    flash(flipped.value ? '已切换到前置摄像头' : '已切换到后置摄像头')
    await nextTick()
    bindGroupMedia()
    return
  }
  const ok = await flipCamera()
  if (!ok) { flash('无法切换摄像头，请检查权限'); return }
  flipped.value = getFacingMode() === 'user'
  flash(flipped.value ? '已切换到前置摄像头' : '已切换到后置摄像头')
  await nextTick()
  bindStreams()
}

/** CALL-09：语音↔视频真实切换：重新取媒体、replaceTrack、必要时重协商。 */
async function switchMode() {
  if (isGroup.value) { flash('群通话暂不支持中途切换语音/视频，请重新发起'); return }
  const target = !isVideo.value
  const ok = await switchCallMode(target)
  if (!ok) { flash(target ? '无法切换到视频通话' : '无法切换到语音通话'); return }
  isVideo.value = target
  flipped.value = getFacingMode() === 'user'
  flash(target ? '已切换到视频通话' : '已切换到语音通话')
  await nextTick()
  bindStreams()
}

function hangup() {
  if (isGroup.value) leaveGroupCall()
  else endCall()
  router.replace(`/chat/${convId.value}`)
}
function backToChat() { hangup() }

function contactOf(pub: string) { return store.contactList.find(c => c.pubkey === pub) }
// W2 群昵称真源：IndexedDB group.members[].groupNick（core/group.ts setGroupNick 写入）。
// Member 类型未声明该字段，用局部类型转换读取；群昵称优先于通讯录名。
function groupNickOf(pub: string): string {
  const ms = (group.value?.members || []) as Array<{ pubkey: string; groupNick?: string }>
  const m = ms.find(x => x.pubkey === pub)
  return (m?.groupNick || '').trim()
}
function contactNameOf(pub: string): string {
  const c = contactOf(pub)
  return c?.remark || storeProfile(pub)?.displayName || c?.profile?.displayName || ''
}
function nameOf(pub: string) {
  const gn = groupNickOf(pub)
  if (gn) return gn
  return contactNameOf(pub) || pub.slice(0, 8)
}
function avatarOf(pub: string) { return storeProfile(pub)?.avatar || contactOf(pub)?.profile?.avatar || '' }

function seedGroupTiles() {
  const members = group.value?.members.filter(m => m.pubkey !== store.myPub) || []
  groupTiles.value = members.slice(0, MAX_GROUP_SIZE - 1).map(m => ({
    edPub: m.pubkey, name: nameOf(m.pubkey), avatar: avatarOf(m.pubkey), stream: null
  }))
}

function rebuildGroupTiles() {
  const streams = getGroupRemoteStreams()
  groupTiles.value = getGroupParticipants().map(m => ({
    edPub: m.edPub,
    name: groupNickOf(m.edPub) || contactNameOf(m.edPub) || m.name,
    avatar: avatarOf(m.edPub),
    stream: streams.get(m.edPub) || null
  }))
  void nextTick(bindGroupMedia)
}

function setGroupRemoteEl(el: unknown, edPub: string) {
  if (el instanceof HTMLMediaElement) {
    groupRemoteEls.set(edPub, el)
    const tile = groupTiles.value.find(t => t.edPub === edPub)
    if (tile?.stream && el.srcObject !== tile.stream) el.srcObject = tile.stream
  } else {
    groupRemoteEls.delete(edPub)
  }
}

function bindGroupMedia() {
  for (const tile of groupTiles.value) {
    const el = groupRemoteEls.get(tile.edPub)
    if (el && tile.stream && el.srcObject !== tile.stream) el.srcObject = tile.stream
  }
}

/** 群状态映射到现有 CallState，复用计时/状态文案，不碰 1:1 会话。 */
function applyGroupState(s: GroupCallState) {
  const mapped: CallState =
    s === 'joining' || s === 'connecting' ? 'connecting'
      : s === 'connected' ? 'connected'
        : s === 'ended' ? 'ended'
          : s === 'error' ? 'error' : 'idle'
  applyState(mapped)
}

async function startGroupFlow() {
  const g = group.value
  if (!g) return
  if (!callAvailable()) { applyState('error'); flash('当前环境不支持群通话'); return }

  const invite = isGroupIncoming.value && groupInviteSid.value && typeof groupCore.findGroupInvite === 'function'
    ? groupCore.findGroupInvite(groupInviteSid.value, convId.value)
    : null

  const others = g.members.filter(m => m.pubkey !== store.myPub)
  const callable = others.map(m => ({
    edPub: m.pubkey,
    xPub: storeProfile(m.pubkey)?.xpub || contactOf(m.pubkey)?.profile?.xpub || (m.pubkey === groupInviteFrom.value ? invite?.fromXPub || '' : ''),
    name: nameOf(m.pubkey)
  })).filter(p => !!p.xPub)

  // 邀请者不在本地群成员表时，仍用邀请信令里的 xPub 建一条真实连接。
  if (invite && !callable.some(p => p.edPub === invite.fromPub) && invite.fromXPub) {
    callable.unshift({ edPub: invite.fromPub, xPub: invite.fromXPub, name: invite.name || nameOf(invite.fromPub) })
  }

  const skipped = others.length - callable.length
  if (skipped > 0) flash(`${skipped} 位成员还没公开加密公钥，已跳过`)
  if (!callable.length) { applyState('error'); flash('暂时没有可加入群通话的成员'); return }

  const invited = callable.slice(0, MAX_GROUP_SIZE - 1)
  if (callable.length > MAX_GROUP_SIZE - 1) flash(`群通话最多 ${MAX_GROUP_SIZE} 人，已邀请前 ${MAX_GROUP_SIZE - 1} 位成员`)

  const ok = await startGroupCall({
    groupId: convId.value,
    participants: invited,
    video: invite?.video ?? isVideo.value,
    sid: invite?.sid || groupInviteSid.value || undefined,
    invite: invite || undefined
  })
  if (!ok) { applyState('error'); flash('群通话启动失败，请检查麦克风/摄像头权限'); return }
  rebuildGroupTiles()
  await nextTick(bindGroupMedia)
}

onMounted(async () => {
  await store.refresh().catch(() => { /* 离线也能看到名字 */ })
  prewarmIce() // 层 0：通话页进入即预热候选

  // 挂全局 handler（单例会话，主叫/被叫共用）
  if (isGroup.value) {
    seedGroupTiles()
    applyGroupState(getGroupState())
    offGroupState = onGroupState(applyGroupState)
    offGroupLocal = onGroupLocalStream(s => {
      if (localVideo.value) localVideo.value.srcObject = s
      void nextTick(() => { if (localVideo.value) localVideo.value.srcObject = s })
    })
    offGroupRemote = onGroupRemoteStream((pub, s) => {
      const tile = groupTiles.value.find(t => t.edPub === pub)
      if (tile) tile.stream = s
      void nextTick(bindGroupMedia)
    })
    offGroupParticipants = onGroupParticipants(() => rebuildGroupTiles())
    offGroupNotice = onGroupNotice(msg => flash(msg))
    offGroupEnded = onGroupEnded(() => applyGroupState('ended'))
    await startGroupFlow()
    await nextTick(bindGroupMedia)
    return
  }

  offState = onState(applyState)
  offVideo = onVideoMode(v => { isVideo.value = v; void nextTick(bindStreams) })
  offQuality = onCallQuality(q => { callQuality.value = q })
  offLocal = onLocalStream(s => { if (localVideo.value && s) localVideo.value.srcObject = s })
  offRemote = onRemoteStream(s => {
    if (remoteVideo.value && s) { remoteVideo.value.srcObject = s; tryPlay(remoteVideo.value) }
    if (remoteAudio.value && s) {
      if (remoteAudio.value.srcObject !== s) remoteAudio.value.srcObject = s
      tryPlay(remoteAudio.value)
    }
  })

  if (isIncoming.value) {
    // 被叫：会话已在 App.vue 接听时建好，只回填状态与流
    applyState(getState())
    requestAnimationFrame(bindStreams)
    return
  }

  // 主叫：校验对端 + 能力，然后发起
  if (!peer.value) { applyState('error'); return }
  if (!callAvailable()) { applyState('error'); flash('当前环境不支持通话'); return }
  void doStartOutgoing()
})

async function doStartOutgoing() {
  const ensure = (store as unknown as { ensureProfile?: (p: string) => Promise<{ xpub?: string } | undefined> }).ensureProfile
  let prof: { xpub?: string } | undefined
  if (typeof ensure === 'function') { try { prof = await ensure.call(store, convId.value) } catch { /* 回退本地缓存 */ } }
  const xpub = prof?.xpub || storeProfile(convId.value)?.xpub || peer.value?.profile?.xpub || ''
  if (!xpub) { applyState('error'); flash('对方还没公开加密公钥')
    return
  }
  const ok = await startOutgoing({ video: isVideo.value, peer: { edPub: convId.value, xPub: xpub } })
  if (!ok) { applyState('error'); return }
}

onUnmounted(() => {
  stopTimer()
  if (isGroup.value) {
    offGroupState?.(); offGroupLocal?.(); offGroupRemote?.()
    offGroupParticipants?.(); offGroupNotice?.(); offGroupEnded?.()
    leaveGroupCall()
    return
  }
  offState?.(); offLocal?.(); offRemote?.(); offVideo?.(); offVideo = null
  // 通话页卸载即挂断（除非是被叫还没接听就退回——那种情况 App.vue 会清浮层）
  if (getState() === 'connecting' || getState() === 'connected') endCall()
  else reset()
})
</script>

<template>
  <section class="call" :class="{ 'call--video': isVideo }">
    <CallGroupInvite />
    <!-- 语音：白底顶栏「语音通话」左返回 -->
    <header v-if="!isVideo" class="call__nav">
      <button class="call__back" :aria-label="t('aria.back')" @click="backToChat">
        <NcIcon name="arrow-left" :size="22" />
      </button>
      <span class="call__ttl">{{ isGroup ? '群通话' : t('call.voice') }}</span>
      <span class="call__act" />
    </header>

    <div class="call__screen">
      <!-- 群通话：2–4 人 mesh 网格；语音挂音频元素，视频每人一格 -->
      <template v-if="isGroup">
        <div class="call__group">
          <div class="call__group-head">
            <span class="call__name">{{ groupName }}</span>
            <span class="call__sub">群通话 · {{ groupCount }} 人 · 端到端加密 · {{ clock }}</span>
            <div class="call__stat" :class="'is-' + status">{{ statusText }}</div>
          </div>
          <div class="call__tiles" :class="{ 'call__tiles--voice': !isVideo }">
            <div class="call__tile call__tile--self">
              <video v-if="isVideo" ref="localVideo" class="call__tile-video" :class="{ 'is-flip': flipped }" autoplay playsinline muted />
              <div v-else class="call__tile-avatar"><span>我</span></div>
              <span class="call__tile-name">我</span>
            </div>
            <div v-for="p in groupTiles" :key="p.edPub" class="call__tile">
              <video v-if="isVideo" :ref="(el) => setGroupRemoteEl(el, p.edPub)" class="call__tile-video" autoplay playsinline />
              <audio v-else :ref="(el) => setGroupRemoteEl(el, p.edPub)" autoplay />
              <div v-if="!isVideo" class="call__tile-avatar">
                <img v-if="p.avatar" :src="p.avatar" alt="" />
                <span v-else>{{ p.name.slice(0, 1) }}</span>
              </div>
              <span class="call__tile-name">{{ p.name }}</span>
              <span v-if="!p.stream" class="call__tile-wait">等待接通…</span>
            </div>
          </div>
          <div v-if="!groupTiles.length" class="call__group-hint">正在邀请群成员…</div>
        </div>
      </template>

      <!-- 视频：整屏对方画面 + 右下自己的小画面 -->
      <template v-else-if="isVideo">
        <video ref="remoteVideo" class="call__remote" autoplay playsinline />
        <video v-if="isIncoming || status !== 'idle'" ref="localVideo" class="call__self" :class="{ 'is-flip': flipped }" autoplay playsinline muted />
        <div class="call__video-top">
          <span class="call__name">{{ peerName }}</span>
          <span class="call__sub">{{ statusText }} · 端到端加密 · {{ clock }}</span>
        </div>
      </template>

      <!-- 语音：竖排头像 + 名字 + 状态 -->
      <template v-else>
        <audio ref="remoteAudio" class="call__remote-audio" autoplay playsinline />
        <div class="call__avatar">
          <img v-if="peerAvatar" :src="peerAvatar" alt="" />
          <span v-else class="call__avatar-ph">{{ peerName.slice(0, 1) }}</span>
        </div>
        <div class="call__who">
          <div class="call__name">{{ peerName }}</div>
          <div class="call__sub">{{ t('call.voice') }} · 端到端加密 · {{ clock }}</div>
          <div class="call__stat" :class="'is-' + status">{{ statusText }}<span v-if="qualityText && status === 'connected'" class="call__quality">{{ qualityText }}</span></div>
        </div>
      </template>

      <button v-if="audioBlocked" type="button" class="call__audio-tap" @click.stop="enableRemoteAudio">
        <NcIcon name="volume-2" :size="16" /> 点击开启通话声音
      </button>
      <!-- CALL-13/14：未接通或结束后可重拨 / 发消息预约；文案直写中文 -->
      <div v-if="showRetry" class="call__retry">
        <button class="call__retry-btn" type="button" @click="retry">重拨</button>
        <button class="call__retry-btn call__retry-btn--primary" type="button" @click="sendBookMsg">发消息预约</button>
      </div>
      <div v-if="isIncoming" class="call__answer-hint">{{ answerHint }}</div>
    </div>

    <!-- 操作条：微信式图标 + 可见文字，状态一眼可读 -->
    <div class="call__acts">
      <button class="call__btn" :class="{ 'call__btn--on': !muted }" :aria-label="muted ? '取消静音' : '静音'" @click="toggleMute">
        <span class="call__btn-ico"><NcIcon v-if="!muted" name="mic" :size="24" /><NcIcon v-else name="mic-off" :size="24" /></span>
        <span class="call__btn-label">{{ muted ? '取消静音' : '静音' }}</span>
      </button>
      <button class="call__btn" :class="{ 'call__btn--on': speakerOn }" :aria-label="speakerOn ? '免提' : '听筒'" @click="toggleSpeaker">
        <span class="call__btn-ico"><NcIcon v-if="speakerOn" name="volume-2" :size="24" /><NcIcon v-else name="volume-x" :size="24" /></span>
        <span class="call__btn-label">{{ speakerOn ? '免提' : '听筒' }}</span>
      </button>
      <button v-if="isVideo" class="call__btn" :class="{ 'call__btn--on': flipped }" aria-label="摄像头" @click="toggleFlip">
        <span class="call__btn-ico"><NcIcon name="video" :size="24" /></span>
        <span class="call__btn-label">摄像头</span>
      </button>
      <button class="call__btn call__btn--switch" :aria-label="isVideo ? '切到语音' : '摄像头'" @click="switchMode">
        <span class="call__btn-ico"><NcIcon v-if="isVideo" name="video-off" :size="24" /><NcIcon v-else name="video" :size="24" /></span>
        <span class="call__btn-label">{{ isVideo ? '语音' : '摄像头' }}</span>
      </button>
      <button class="call__btn call__btn--hang" aria-label="挂断" @click="hangup">
        <span class="call__btn-ico"><NcIcon name="phone-off" :size="24" /></span>
        <span class="call__btn-label">挂断</span>
      </button>
    </div>

    <transition name="fade">
      <div v-if="toast" class="call__toast">{{ toast }}</div>
    </transition>
  </section>
</template>

<style scoped>
.call {
  position: fixed; inset: 0; z-index: 120;
  display: flex; flex-direction: column;
  background: var(--surface);
}
.call__nav {
  flex: 0 0 56px; display: flex; align-items: center; justify-content: space-between;
  padding: 0 12px; background: var(--surface); border-bottom: 1px solid var(--row-line);
}
.call__back { border: 0; background: none; color: var(--text); cursor: pointer; display: flex; }
.call__ttl { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.call__act { width: 32px; }
.call__screen {
  flex: 1 1 auto; position: relative; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  background: var(--bg);
}
.call--video .call__screen { background: #10141c; }
.call__remote {
  position: absolute; inset: 0; width: 100%; height: 100%;
  object-fit: cover; background: #10141c;
}
.call__self {
  position: absolute; right: 16px; bottom: 132px;
  width: 96px; height: 132px; object-fit: cover;
  border-radius: 12px; background: #202532;
  border: 1px solid rgba(255, 255, 255, 0.25);
}
.call__self.is-flip { transform: scaleX(-1); }
.call__video-top {
  position: absolute; top: 0; left: 0; right: 0;
  padding: 20px 24px; text-align: center;
  background: rgba(0, 0, 0, 0.42);
  color: #fff;
}
.call__name { font-size: calc(19px * var(--font-scale)); font-weight: 600; }
.call__sub { font-size: calc(13px * var(--font-scale)); color: rgba(255, 255, 255, 0.82); margin-top: 4px; }
.call__avatar {
  width: 132px; height: 132px; border-radius: 24px; overflow: hidden;
  background: var(--primary-soft); display: flex; align-items: center; justify-content: center;
}
.call__avatar img { width: 100%; height: 100%; object-fit: cover; }
.call__avatar-ph { font-size: calc(40px * var(--font-scale)); color: var(--primary); font-weight: 600; }
.call__who { margin-top: 28px; text-align: center; }
.call__who .call__name { color: var(--text); }
.call__who .call__sub { color: var(--muted); margin-top: 8px; }
.call__stat { margin-top: 10px; font-size: calc(14px * var(--font-scale)); color: var(--muted); }
.call__stat.is-connected { color: var(--primary); }
.call__stat.is-error, .call__stat.is-ended { color: var(--danger); }
.call__quality { margin-left: 8px; padding: 1px 8px; border-radius: 4px; background: var(--primary-soft); color: var(--primary); font-size: calc(11px * var(--font-scale)); font-weight: 500; }
.call__retry { display: flex; gap: 12px; margin-top: 20px; }
.call__retry-btn { min-width: 112px; height: 40px; border: 1px solid var(--border-strong); border-radius: 20px; background: var(--surface); color: var(--text-secondary); font-size: calc(14px * var(--font-scale)); cursor: pointer; }
.call__retry-btn--primary { border-color: var(--primary); background: var(--primary); color: var(--on-primary); }
.call__acts {
  flex: 0 0 116px; min-height: 116px;
  display: flex; align-items: center; justify-content: center; gap: 18px;
  background: var(--surface);
  border-top: 1px solid var(--row-line);
  padding: 6px 10px calc(6px + var(--safe-bottom));
}
.call__btn {
  width: 62px; flex: none;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  border: 0; background: transparent; color: var(--text-secondary);
  cursor: pointer;
}
.call__btn-ico {
  width: 52px; height: 52px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--text);
}
.call__btn-label { font-size: calc(11px * var(--font-scale)); color: var(--text-secondary); white-space: nowrap; }
.call__btn--on .call__btn-ico { background: var(--primary); color: var(--on-primary); }
.call__btn--hang .call__btn-ico { background: var(--danger); color: var(--on-danger); }
.call__btn--switch .call__btn-ico { background: var(--surface-2, var(--primary-soft)); }
.call__answer-hint {
  position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%);
  padding: 4px 10px; border-radius: 12px;
  background: var(--surface-tint); color: var(--text-secondary);
  font-size: calc(11px * var(--font-scale)); white-space: nowrap;
}
.call--video .call__acts { border-top-color: var(--border); }
.call__toast {
  position: absolute; left: 50%; bottom: 130px; transform: translateX(-50%);
  background: rgba(0, 0, 0, 0.78); color: #fff;
  padding: 8px 16px; border-radius: 18px; font-size: calc(13px * var(--font-scale));
  pointer-events: none; max-width: 80%; text-align: center;
}
.call__group {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  background: var(--bg);
}
.call--video .call__group { background: #10141c; }
.call__group-head {
  flex: 0 0 auto; padding: 18px 24px 10px; text-align: center;
  display: flex; flex-direction: column; gap: 4px;
}
.call__group-head .call__name { color: var(--text); }
.call__group-head .call__sub { color: var(--muted); }
.call__group-head .call__stat { margin-top: 2px; }
.call--video .call__group-head { background: rgba(0, 0, 0, 0.42); color: #fff; }
.call--video .call__group-head .call__name { color: #fff; }
.call--video .call__group-head .call__sub { color: rgba(255, 255, 255, 0.82); }
.call__tiles {
  flex: 1 1 auto; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px; padding: 12px 16px 20px; align-content: center; overflow: hidden;
}
.call__tile {
  position: relative; min-height: 150px; border-radius: 16px; overflow: hidden;
  background: #202532; display: flex; align-items: center; justify-content: center;
  border: 1px solid transparent;
}
.call__tile--self { border-color: var(--primary); }
.call__tile-video { width: 100%; height: 100%; object-fit: cover; }
.call__tile-video.is-flip { transform: scaleX(-1); }
.call__tile-avatar {
  width: 64px; height: 64px; border-radius: 50%; overflow: hidden;
  background: var(--primary-soft); color: var(--primary);
  display: flex; align-items: center; justify-content: center; font-size: calc(24px * var(--font-scale)); font-weight: 600;
}
.call__tile-avatar img { width: 100%; height: 100%; object-fit: cover; }
.call__tile-name {
  position: absolute; left: 10px; bottom: 8px; max-width: 70%;
  color: #fff; font-size: calc(13px * var(--font-scale)); text-shadow: 0 1px 3px rgba(0, 0, 0, 0.55);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.call__tiles--voice .call__tile-name { color: var(--text); text-shadow: none; }
.call__tile-wait {
  position: absolute; right: 10px; bottom: 8px; font-size: calc(11px * var(--font-scale)); color: var(--muted);
}
.call__group-hint { text-align: center; color: var(--muted); font-size: calc(13px * var(--font-scale)); padding-bottom: 28px; }
.fade-enter-active, .fade-leave-active { transition: opacity 0.2s; }
.fade-enter-from, .fade-leave-to { opacity: 0; }

.call__remote-audio { position: absolute; width: 0; height: 0; opacity: 0; pointer-events: none; }
.call__audio-tap { position: absolute; left: 50%; bottom: 118px; transform: translateX(-50%); z-index: 4; display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border: 1px solid rgba(255,255,255,.28); border-radius: 999px; background: rgba(20,26,38,.82); color: #fff; font-family: inherit; font-size: calc(13px * var(--font-scale)); cursor: pointer; }
</style>
