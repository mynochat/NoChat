// 语音 / 视频通话：WebRTC 媒体 + Nostr 信令。
//
// 信令走 CALL_SIGNAL(1050)：content 用对端加密公钥封装（中继只见密文），
// 标签 p=对端 edPub、s=会话 id。与直连文件(DIRECT_SIGNAL 1014)分离，互不干扰。
// 媒体走 RTCPeerConnection，ICE 候选逐个经中继交换；连上后音视频点对点直连，不经中继。
//
// 会话模型（单例）：整个 App 同时只有一通通话。
//  - 主叫：startOutgoing(peer, video) → 建 pc + getUserMedia → 发 offer → 等 answer。
//  - 被叫：收到 offer → onIncoming 回调弹来电浮层 → acceptIncoming() 才建媒体回 answer，
//          或 rejectIncoming() 发 bye 拒接。绝不偷偷自动接听。
//  - 通话页(CallView) 与 来电浮层(App.vue) 通过全局 handler 注册共享同一会话。
//
// P0-2 通话真实化：默认公共 STUN 池（Google+Cloudflare+Twilio），
// 用户可在设置页自填 TURN 服务器（存 IndexedDB）；getStats 质量分层（直连优/直连/中继）。
//
// 2026-12-14 多管齐下接通（层 0）：
//  - 主叫超时：offer 发出 30 秒无 answer 自动结束，UI 提示「对方可能不在手机旁」。
//  - 未接来电：主叫超时后双方都留一条未接记录，打开 App 可一键回拨。
//  - ICE 预热：App 启动时后台收集候选，真正来电时省 2~4 秒。
//  - 来电预告：主叫同时发一条 DM（kind 1001），接收方即使错过信令也能看到"有人呼叫过"。
import { getIdentity, getKV, setKV } from './db'
import { buildPushHint, publishPushHintEvent } from './push'
import { encryptFor, decryptFrom } from './crypto'
import { buildSignedEvent } from './events'
import { EVENT_KIND, TAGS, firstTag } from './types'
import type { WireEvent } from './types'
import { relay } from './relay'
import { randomUuid } from './capabilities'
import { callkeepReportIncoming, callkeepAvailable } from './callkeep'
import { getIceServers, getCallQuality, type CallQuality } from './call-turn'
import { installGroupCallListener } from './call-group'

export type CallState = 'idle' | 'connecting' | 'connected' | 'ended' | 'error'

export interface CallPeer {
  edPub: string   // 对端身份公钥（路由标签 p）
  xPub: string    // 对端加密公钥（封装信令 content）
}

/** 来电信息：App.vue 用它显示来电浮层。 */
export interface IncomingCall {
  sid: string
  fromPub: string
  fromXPub: string
  video: boolean
}

type Signal =
  | { t: 'offer'; sid: string; sdp: string; fromXPub: string; video: boolean }
  | { t: 'answer'; sid: string; sdp: string }
  | { t: 'ice'; sid: string; candidate: RTCIceCandidateInit }
  | { t: 'bye'; sid: string }

let pc: RTCPeerConnection | null = null
let localStream: MediaStream | null = null
let remoteStream: MediaStream | null = null
let mySession = ''
let peer: CallPeer | null = null
let currentState: CallState = 'idle'
let currentVideo = false
let currentFacingMode: FacingMode = 'user'
let renegotiationQueued = false

export type FacingMode = 'user' | 'environment'

// 全局 handler（App.vue / CallView 注册，单例会话共享）
let stateHandler: ((s: CallState) => void) | null = null
let localHandler: ((s: MediaStream | null) => void) | null = null
let remoteHandler: ((s: MediaStream | null) => void) | null = null
let incomingHandler: ((c: IncomingCall) => void) | null = null
let endedHandler: (() => void) | null = null
let videoModeHandler: ((video: boolean) => void) | null = null

// 被叫待处理 offer：收到后先存着，接听时才 setRemoteDescription + answer
let pendingOfferSdp = ''
let pendingCandidates: RTCIceCandidateInit[] = []
let remoteDescSet = false
let installed = false

// ---------- 层 0：主叫超时 / 未接来电 / ICE 预热 ----------
export const CALL_TIMEOUT_MS = 30 * 1000
/** 旧事件重放不能今天弹昨天来电：超过 2 分钟（或未来 30 秒）的信令一律忽略。 */
export const CALL_SIGNAL_MAX_AGE_MS = 2 * 60 * 1000
export const MISSED_CALLS_KEY = 'missed-calls'
export interface MissedCall {
  sid: string
  peerPub: string
  peerName: string
  video: boolean
  ts: number
  direction: 'in' | 'out'
}
let outgoingTimer: ReturnType<typeof setTimeout> | null = null
let offerRetryTimer: ReturnType<typeof setInterval> | null = null
let prewarmPc: RTCPeerConnection | null = null

// P0-2：iceServers 缓存（避免每次 newPeerConnection 都 await IndexedDB）。
let cachedIceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.qq.com:3478' }, { urls: 'stun:stun.miwifi.com:3478' }]

/** 刷新 iceServers（启动时调一次；用户在设置页改 TURN 后调一次）。 */
export async function refreshIceServers(): Promise<void> {
  try { cachedIceServers = await getIceServers() } catch { /* 保持旧配置 */ }
}

/** 通话质量回调（CallView 订阅显示徽标）。 */
let qualityHandler: ((q: CallQuality) => void) | null = null
export function onCallQuality(cb: (q: CallQuality) => void) { qualityHandler = cb; return () => { if (qualityHandler === cb) qualityHandler = null } }
async function reportQuality(pc: RTCPeerConnection) {
  const q = await getCallQuality(pc)
  qualityHandler?.(q)
}

function clearOutgoingTimer() {
  if (outgoingTimer) { clearTimeout(outgoingTimer); outgoingTimer = null }
  if (offerRetryTimer) { clearInterval(offerRetryTimer); offerRetryTimer = null }
}

/** 记一条未接来电（双方各记各的，打开 App 后消息列表可见，一键回拨）。 */
export async function saveMissedCall(c: MissedCall): Promise<void> {
  try {
    const list = (await getKV<MissedCall[]>(MISSED_CALLS_KEY)) || []
    // 同一 sid 去重
    if (list.some(x => x.sid === c.sid)) return
    list.unshift(c)
    // 只留最近 50 条，按时间倒序
    await setKV(MISSED_CALLS_KEY, list.sort((a, b) => b.ts - a.ts).slice(0, 50))
  } catch { /* 存不进去就算了，不阻断 */ }
}

export async function listMissedCalls(): Promise<MissedCall[]> {
  try {
    const list = (await getKV<MissedCall[]>(MISSED_CALLS_KEY)) || []
    // 超过 7 天的未接来电自动清掉
    const fresh = list.filter(x => Date.now() - x.ts < 7 * 24 * 3600 * 1000)
    if (fresh.length !== list.length) await setKV(MISSED_CALLS_KEY, fresh)
    return fresh
  } catch { return [] }
}

export async function clearMissedCall(sid: string): Promise<void> {
  try {
    const list = (await getKV<MissedCall[]>(MISSED_CALLS_KEY)) || []
    await setKV(MISSED_CALLS_KEY, list.filter(x => x.sid !== sid))
  } catch { /* noop */ }
}

/** ICE 预热：后台建一条不传媒体的 pc，只收集候选，真正来电时连接更快。 */
export function prewarmIce(): void {
  // 群来电/1:1 来电即使没在通话中也要能收到；App 启动调用 prewarmIce 时顺带装监听。
  installGroupCallListener()
  installIncoming() // V080-call-01：空闲端冷启动必须注册 1:1 来电信令监听
  if (!callAvailable() || prewarmPc) return
  void refreshIceServers() // P0-2：预热时刷新
  try {
    prewarmPc = newPeerConnection(false)
    // 无媒体 offer，只为触发 ICE 收集
    prewarmPc.createDataChannel('prewarm')
    void prewarmPc.createOffer().then(async o => {
      await prewarmPc!.setLocalDescription(o)
    }).catch(() => {
      try { prewarmPc?.close() } catch { /* noop */ }
      prewarmPc = null
    })
    // 60 秒后释放，避免空耗
    setTimeout(() => {
      try { prewarmPc?.close() } catch { /* noop */ }
      prewarmPc = null
    }, 60 * 1000)
  } catch { prewarmPc = null }
}


function setVideoMode(video: boolean) {
  currentVideo = video
  videoModeHandler?.(video)
}

/** 统一的媒体约束：视频必须显式带 facingMode，翻转/切换都复用同一套。 */
function mediaConstraints(video: boolean, facingMode: FacingMode = currentFacingMode): MediaStreamConstraints {
  return { audio: true, video: video ? { facingMode } : false }
}

function findOutgoingSender(kind: 'audio' | 'video'): RTCRtpSender | null {
  if (!pc) return null
  try {
    if (typeof pc.getTransceivers === 'function') {
      const transceiver = pc.getTransceivers().find(t =>
        t.receiver?.track?.kind === kind || t.sender?.track?.kind === kind)
      if (transceiver?.sender) return transceiver.sender
    }
  } catch { /* 旧浏览器没有 getTransceivers，退回 getSenders */ }
  try {
    const senders = typeof pc.getSenders === 'function' ? pc.getSenders() : []
    return senders.find(s => s.track?.kind === kind) || null
  } catch { return null }
}

/** 只替换某类轨道；返回 false 表示当前 pc 还没有该类 sender。 */
async function replaceOutgoingTrack(kind: 'audio' | 'video', track: MediaStreamTrack | null): Promise<boolean> {
  const sender = findOutgoingSender(kind)
  if (!sender) return false
  await sender.replaceTrack(track)
  return true
}

/** 把新取的媒体轨道并入现有 localStream，并停掉被替换掉的旧轨。 */
function adoptLocalStream(next: MediaStream): void {
  const current = localStream
  if (!current) {
    localStream = next
    localHandler?.(next)
    return
  }
  const nextTracks = next.getTracks()
  for (const track of current.getTracks()) {
    if (!nextTracks.includes(track)) {
      try { current.removeTrack(track) } catch { /* noop */ }
      try { track.stop() } catch { /* noop */ }
    }
  }
  for (const track of nextTracks) {
    if (!current.getTracks().includes(track)) {
      try { current.addTrack(track) } catch { /* noop */ }
    }
  }
  localHandler?.(current)
}

/** 通话中重协商：切换语音/视频、补加视频轨后把新 SDP 发给对端。 */
async function renegotiate(): Promise<boolean> {
  if (!pc || !peer || !mySession) return false
  if (pc.signalingState !== 'stable') {
    renegotiationQueued = true
    return false
  }
  renegotiationQueued = false
  try {
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    await waitIce(pc)
    const id = await getIdentity()
    if (!id) return false
    return await publishSignal({
      t: 'offer',
      sid: mySession,
      sdp: JSON.stringify(pc.localDescription),
      fromXPub: id.xPubHex,
      video: currentVideo
    })
  } catch { return false }
}

function setState(s: CallState) { currentState = s; stateHandler?.(s) }

/** 全局注册（返回解绑函数）。 */
export function onState(cb: (s: CallState) => void) { stateHandler = cb; return () => { if (stateHandler === cb) stateHandler = null } }
export function onLocalStream(cb: (s: MediaStream | null) => void) { localHandler = cb; return () => { if (localHandler === cb) localHandler = null } }
export function onRemoteStream(cb: (s: MediaStream | null) => void) { remoteHandler = cb; return () => { if (remoteHandler === cb) remoteHandler = null } }
export function onIncoming(cb: (c: IncomingCall) => void) { incomingHandler = cb; return () => { if (incomingHandler === cb) incomingHandler = null } }
/** 会话结束回调（被叫拒接/对方挂断时通知 UI 清来电浮层）。 */
export function onEnded(cb: () => void) { endedHandler = cb; return () => { if (endedHandler === cb) endedHandler = null } }
/** 通话中切换语音/视频（含对端发起的重协商）时通知 UI，保证画面与媒体一致。 */
export function onVideoMode(cb: (video: boolean) => void) { videoModeHandler = cb; return () => { if (videoModeHandler === cb) videoModeHandler = null } }

export function getState(): CallState { return currentState }
export function getFacingMode(): FacingMode { return currentFacingMode }
export function getLocalStream(): MediaStream | null { return localStream }
export function getRemoteStream(): MediaStream | null { return remoteStream }
export function isVideoCall(): boolean { return currentVideo }

/** 等待中继连上（信令发不出去等于没法通话）。 */
async function ensureRelay(timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!relay.hasConnection() && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 200))
  }
  return relay.hasConnection()
}

async function publishSignal(sig: Signal): Promise<boolean> {
  // V080-call-04 / F1：在第一个 await 前捕获目标；endCall/rejectIncoming 之后会同步 reset() 清空 peer。
  const target = peer
  if (!target) return false
  const ev = await buildSignalEvent(sig, target)
  return ev ? sendSignalEvent(ev) : false
}

async function buildSignalEvent(sig: Signal, target: CallPeer | null = peer): Promise<WireEvent | null> {
  if (!target) return null
  const id = await getIdentity()
  if (!id) return null
  if (!(await ensureRelay())) return null
  const content = await encryptFor(target.xPub, JSON.stringify(sig))
  return buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CALL_SIGNAL,
    [[TAGS.recipient, target.edPub], [TAGS.shard, sig.sid], [TAGS.version, '1']], content)
}

async function sendSignalEvent(ev: WireEvent): Promise<boolean> {
  // 信令不能只写进 socket 就丢：优先等中继 OK，失败用同一 event id 重投，接收端按 id 去重。
  for (let i = 0; i < 3; i++) {
    try {
      const ackFn = (relay as unknown as { publishWithAck?: (e: WireEvent, ms?: number) => Promise<{ status?: string }> }).publishWithAck
      if (typeof ackFn === 'function') {
        const ack = await ackFn.call(relay, ev, 900)
        if (ack && (ack.status === 'delivered' || ack.status === 'unconfirmed')) return true
      }
      if (relay.publish(ev)) return true
    } catch { /* 下一轮重试 */ }
    await new Promise(r => setTimeout(r, 180 + i * 220))
  }
  return false
}

/** 等待 ICE 收集完成（有超时兜底，避免弱网卡死）。 */
function waitIce(connection: RTCPeerConnection, ms = 4000): Promise<void> {
  if (connection.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise<void>(resolve => {
    const t = setTimeout(() => {
      connection.removeEventListener('icegatheringstatechange', check)
      resolve()
    }, ms)
    const check = () => {
      if (connection.iceGatheringState === 'complete') {
        clearTimeout(t)
        connection.removeEventListener('icegatheringstatechange', check)
        resolve()
      }
    }
    connection.addEventListener('icegatheringstatechange', check)
  })
}

function newPeerConnection(enableSignal = true): RTCPeerConnection {
  const conn = new RTCPeerConnection({ iceServers: cachedIceServers })
  const markConnected = () => {
    if (currentState === 'connecting' || currentState === 'connected') {
      clearOutgoingTimer()
      if (currentState !== 'connected') {
        setState('connected')
        void reportQuality(conn)
      }
    }
  }
  conn.onicecandidate = (e) => {
    if (enableSignal && e.candidate && peer) {
      void publishSignal({ t: 'ice', sid: mySession, candidate: e.candidate.toJSON() })
    }
  }
  conn.oniceconnectionstatechange = () => {
    const st = conn.iceConnectionState
    if (st === 'connected' || (st as string) === 'completed') { markConnected(); return }
    if (st === 'failed') { clearOutgoingTimer(); setState(currentState === 'connected' ? 'ended' : 'error'); return }
    if (st === 'disconnected') {
      setTimeout(() => {
        if (conn.iceConnectionState === 'disconnected' && currentState === 'connected') setState('ended')
      }, 4000)
    }
  }
  conn.onconnectionstatechange = () => {
    const st = conn.connectionState
    if (st === 'connected') markConnected()
    else if (st === 'failed' || st === 'closed') {
      if (currentState === 'connecting' || currentState === 'connected') {
        clearOutgoingTimer()
        setState(currentState === 'connected' ? 'ended' : 'error')
      }
    }
  }
  conn.ontrack = (e) => {
    if (e.streams && e.streams[0]) remoteStream = e.streams[0]
    else {
      if (!remoteStream) remoteStream = new MediaStream()
      try { remoteStream.addTrack(e.track) } catch { /* noop */ }
    }
    remoteHandler?.(remoteStream)
  }
  return conn
}

/** 收到通话信令：只处理发给本机、且 kind 为 CALL_SIGNAL 的事件。 */
async function handleCallSignal(ev: WireEvent): Promise<boolean> {
  if (seenCallSignalIds.has(ev.id)) return false
  const id = await getIdentity()
  if (!id || ev.pub === id.edPubHex) return false // 自己发的，忽略
  if (ev.kind !== EVENT_KIND.CALL_SIGNAL) return false
  const to = firstTag(ev.tags, TAGS.recipient)
  if (to !== id.edPubHex) return false
  let sig: Signal
  try { sig = JSON.parse(await decryptFrom(id.xSeedHex, ev.content)) } catch { return false }
  // 过期信令（昨天离线、今天重连重放）绝不能重新响铃/写未接来电。
  const ageMs = Date.now() - Number(ev.created_at || 0) * 1000
  if (!Number.isFinite(ageMs) || ageMs > CALL_SIGNAL_MAX_AGE_MS || ageMs < -30_000) return false
  // 只有成功解密并识别为通话信令后才记入去重，启动早期身份未就绪时不能把重投的 offer 永久吞掉。
  if (ev.id) {
    seenCallSignalIds.add(ev.id)
    if (seenCallSignalIds.size > 512) { const first = seenCallSignalIds.values().next().value; if (first) seenCallSignalIds.delete(first) }
  }

  if (sig.t === 'offer') {
    // 同一会话的新 offer = 通话中切换语音/视频的重协商，不是新来电。
    if (pc && sig.sid === mySession && remoteDescSet &&
        (currentState === 'connecting' || currentState === 'connected')) {
      try {
        await pc.setRemoteDescription(JSON.parse(sig.sdp))
        for (const c of pendingCandidates) await pc.addIceCandidate(c)
        pendingCandidates = []
        setVideoMode(!!sig.video)
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        await publishSignal({ t: 'answer', sid: mySession, sdp: JSON.stringify(pc.localDescription) })
        return true
      } catch { setState('error'); return false }
    }
    // 同会话重复 offer（主叫没收到 answer 重发）：还在响铃就只刷新 SDP，不重复弹来电。
    if (!pc && pendingOfferSdp && sig.sid === mySession) {
      pendingOfferSdp = sig.sdp
      return true
    }
    // 正在通话中：直接拒接新来电（不覆盖当前会话）
    if (currentState === 'connecting' || currentState === 'connected') {
      const prevPeer = peer
      const prevSession = mySession
      peer = { edPub: ev.pub, xPub: sig.fromXPub || '' }
      mySession = sig.sid
      void publishSignal({ t: 'bye', sid: sig.sid })
        .catch(() => {})
        .finally(() => { peer = prevPeer; mySession = prevSession })
      return true
    }
    peer = { edPub: ev.pub, xPub: sig.fromXPub || '' }
    mySession = sig.sid
    currentVideo = !!sig.video
    pendingOfferSdp = sig.sdp
    pendingCandidates = []
    remoteDescSet = false
    // 层 0：被叫视角记一条未接来电（用户可能直接关 App / 没看到通知）。
    // 接听成功后 clearMissedCall 会清掉。
    void saveMissedCall({ sid: sig.sid, peerPub: ev.pub, peerName: ev.pub.slice(0, 8), video: !!sig.video, ts: ev.created_at * 1000, direction: 'in' })
    // 层 2：安卓原生壳 → 弹系统级来电界面（PWA 里此调用自动跳过，走 Web 浮层兜底）。
    if (callkeepAvailable()) void callkeepReportIncoming({ sid: sig.sid, fromName: ev.pub.slice(0, 8), video: !!sig.video })
    // 只弹来电，不自动接听——用户决定
    incomingHandler?.({ sid: sig.sid, fromPub: ev.pub, fromXPub: sig.fromXPub || '', video: !!sig.video })
    return true
  }
  if (sig.t === 'answer') {
    if (!pc || sig.sid !== mySession) return false
    // V080-call-02：只接受本端处于 have-local-offer 时的 answer；重协商/重复/迟到的 answer 不再 setRemoteDescription 触发 error。
    if (pc.signalingState !== 'have-local-offer') return false
    clearOutgoingTimer() // 对方接听了，撤掉主叫超时
    try {
      await pc.setRemoteDescription(JSON.parse(sig.sdp))
      remoteDescSet = true
      for (const c of pendingCandidates) await pc.addIceCandidate(c)
      pendingCandidates = []
      if (renegotiationQueued) void renegotiate()
    } catch { setState('error') }
    return true
  }
  if (sig.t === 'ice') {
    if (!pc || !remoteDescSet) { pendingCandidates.push(sig.candidate); return true }
    try { await pc.addIceCandidate(sig.candidate) } catch { /* 候选乱序，忽略 */ }
    return true
  }
  if (sig.t === 'bye') {
    clearOutgoingTimer()
    // 对方主动挂断前，如果是来电未接（sid 匹配且我们没建过会话），记为未接来电。
    if (peer && sig.sid === mySession && currentState === 'connecting') {
      void saveMissedCall({ sid: sig.sid, peerPub: peer.edPub, peerName: peer.edPub.slice(0, 8), video: currentVideo, ts: Date.now(), direction: 'in' })
    }
    setState('ended')
    endedHandler?.()
    void publishSignal({ t: 'bye', sid: mySession }).catch(() => {}) // 礼貌回执
    reset()
    return true
  }
  return false
}

// V080-call-02：同一签名信令事件可能被多订阅/多 socket 重复投递；入口按 ev.id 去重（有界），避免重复 offer/answer 造成协商雪崩。
const seenCallSignalIds = new Set<string>()
function installIncoming() {
  if (installed) return
  installed = true
  relay.onEvent(ev => { void handleCallSignal(ev) })
}

/** 通话类零内容提示：只有类型、事件 ID、TTL；消息正文永不进推送通道。 */
async function publishCallHint(toPub: string, eventId: string, type: string, ttlSec = 30): Promise<boolean> {
  try {
    const hint = await buildPushHint(toPub, eventId, type, ttlSec)
    return await publishPushHintEvent(hint)
  } catch { return false }
}

/** 主叫发起通话（CallView 主叫模式调用）。 */
export async function startOutgoing(opts: { video: boolean; peer: CallPeer }): Promise<boolean> {
  installIncoming()
  reset(false)
  await refreshIceServers() // P0-2：确保用最新的 STUN/TURN 配置
  peer = opts.peer
  currentVideo = opts.video
  currentFacingMode = 'user'
  mySession = randomUuid()
  remoteDescSet = false
  pendingCandidates = []
  setState('connecting')
  const id = await getIdentity()
  if (!id) { setState('error'); return false }
  if (!(await ensureRelay())) { setState('error'); return false }
  try {
    localStream = await navigator.mediaDevices.getUserMedia(mediaConstraints(opts.video, currentFacingMode))
    localHandler?.(localStream)
  } catch {
    setState('error')
    return false
  }
  pc = newPeerConnection()
  for (const track of localStream.getTracks()) pc.addTrack(track, localStream)
  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)
  const offerEvent = await buildSignalEvent({ t: 'offer', sid: mySession, sdp: JSON.stringify(pc.localDescription), fromXPub: id.xPubHex, video: opts.video })
  const ok = offerEvent ? await sendSignalEvent(offerEvent) : false
  if (!ok) { setState('error'); return false }
  // 立即给对端推一条“通话邀请”零内容提醒；好友离线时由用户节点代发。
  void publishCallHint(opts.peer.edPub, mySession, 'call', 30)
  // 层 0：主叫超时检测——30 秒无 answer 自动结束；期间每 3.5 秒用同一事件重发 offer（接收端按 ev.id 去重）。
  clearOutgoingTimer()
  if (offerEvent) offerRetryTimer = setInterval(() => {
    if (currentState !== 'connecting') { clearOutgoingTimer(); return }
    try { relay.publish(offerEvent) } catch { /* 下一轮 */ }
  }, 3500)
  outgoingTimer = setTimeout(() => {
    if (currentState === 'connecting') {
      const peerPub = peer?.edPub || ''
      void saveMissedCall({ sid: mySession, peerPub, peerName: opts.peer.edPub.slice(0, 8), video: opts.video, ts: Date.now(), direction: 'out' })
      if (peerPub) void publishCallHint(peerPub, mySession, 'missed-call', 24 * 60 * 60)
      setState('ended')
      endedHandler?.()
      try { pc?.close() } catch { /* noop */ }
      pc = null
    }
  }, CALL_TIMEOUT_MS)
  return true
}

/** 被叫接听（App.vue 来电浮层点接听调用）：建媒体 + 回 answer。 */
export async function acceptIncoming(): Promise<boolean> {
  installIncoming()
  await refreshIceServers() // P0-2：被叫接听时也刷新
  void import('./callkeep').then(m => m.callkeepStopRinging())
  if (!peer || !pendingOfferSdp) { setState('error'); return false }
  currentFacingMode = 'user'
  setState('connecting')
  const id = await getIdentity()
  if (!id) { setState('error'); return false }
  try {
    localStream = await navigator.mediaDevices.getUserMedia(mediaConstraints(currentVideo, currentFacingMode))
    localHandler?.(localStream)
  } catch {
    setState('error')
    return false
  }
  pc = newPeerConnection()
  for (const track of localStream.getTracks()) pc.addTrack(track, localStream)
  try {
    await pc.setRemoteDescription(JSON.parse(pendingOfferSdp))
    remoteDescSet = true
    for (const c of pendingCandidates) await pc.addIceCandidate(c)
    pendingCandidates = []
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    const ok = await publishSignal({ t: 'answer', sid: mySession, sdp: JSON.stringify(pc.localDescription) })
    if (!ok) { setState('error'); return false }
    pendingOfferSdp = ''
    await clearMissedCall(mySession) // 接通了，撤销未接记录
    return true
  } catch {
    setState('error')
    return false
  }
}

/** 被叫拒接（App.vue 来电浮层点拒接调用）。 */
export function rejectIncoming(): void {
  void import('./callkeep').then(m => m.callkeepStopRinging())
  void publishSignal({ t: 'bye', sid: mySession }).catch(() => {})
  setState('ended')
  endedHandler?.()
  reset()
}

export function setMuted(on: boolean): void {
  localStream?.getAudioTracks().forEach(tr => { tr.enabled = !on })
}
export function setSpeaker(on: boolean): void {
  remoteStream?.getAudioTracks().forEach(tr => { tr.enabled = on })
}

/**
 * CALL-08：前后摄像头翻转。
 * 真正重新 getUserMedia({ video: { facingMode } })，把新视频轨 replaceTrack 到现有 sender，
 * 不是 CSS 镜像。通话不中断，音频轨不动。
 */
export async function flipCamera(): Promise<boolean> {
  if (!pc || !localStream || !currentVideo) return false
  if (currentState !== 'connecting' && currentState !== 'connected') return false
  if (!navigator.mediaDevices?.getUserMedia) return false
  const nextMode: FacingMode = currentFacingMode === 'user' ? 'environment' : 'user'
  let next: MediaStream
  try {
    next = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: nextMode } })
  } catch { return false }
  const newTrack = next.getVideoTracks()[0]
  if (!newTrack) {
    try { next.getTracks().forEach(t => t.stop()) } catch { /* noop */ }
    return false
  }
  try {
    const replaced = await replaceOutgoingTrack('video', newTrack)
    if (!replaced) {
      pc.addTrack(newTrack, localStream)
      await renegotiate()
    }
    for (const track of localStream.getVideoTracks()) {
      if (track === newTrack) continue
      try { localStream.removeTrack(track) } catch { /* noop */ }
      try { track.stop() } catch { /* noop */ }
    }
    if (!localStream.getVideoTracks().includes(newTrack)) localStream.addTrack(newTrack)
    currentFacingMode = nextMode
    localHandler?.(localStream)
    return true
  } catch { return false }
}

/**
 * CALL-09：语音 ↔ 视频切换。
 * 重新取媒体（音频+可选视频）→ 逐轨 replaceTrack / 必要时 addTrack → 重协商，
 * 同时更新 currentVideo；对端收到同 sid 的 offer 后回 answer 并同步 UI。
 */
export async function switchCallMode(video: boolean): Promise<boolean> {
  if (!pc || !localStream) return false
  if (currentState !== 'connecting' && currentState !== 'connected') return false
  if (currentVideo === video) return true
  if (!navigator.mediaDevices?.getUserMedia) return false
  let next: MediaStream
  try {
    next = await navigator.mediaDevices.getUserMedia(mediaConstraints(video, currentFacingMode))
  } catch { return false }
  const newAudio = next.getAudioTracks()[0]
  const newVideo = next.getVideoTracks()[0] || null
  if (!newAudio || (video && !newVideo)) {
    try { next.getTracks().forEach(t => t.stop()) } catch { /* noop */ }
    return false
  }
  try {
    const audioReplaced = await replaceOutgoingTrack('audio', newAudio)
    if (!audioReplaced) pc.addTrack(newAudio, next)
    if (video) {
      const videoReplaced = await replaceOutgoingTrack('video', newVideo!)
      if (!videoReplaced) pc.addTrack(newVideo!, next)
    } else {
      await replaceOutgoingTrack('video', null)
    }
    adoptLocalStream(next)
    setVideoMode(video)
    await renegotiate()
    return true
  } catch { return false }
}

/** 挂断（通话页按钮）：发 bye + 清理。 */
export function endCall(): void {
  void publishSignal({ t: 'bye', sid: mySession }).catch(() => {})
  reset()
}

export function reset(emitIdle = true) {
  clearOutgoingTimer()
  if (offerRetryTimer) { clearInterval(offerRetryTimer); offerRetryTimer = null }
  try { localStream?.getTracks().forEach(t => t.stop()) } catch { /* noop */ }
  try { pc?.close() } catch { /* noop */ }
  pc = null; localStream = null; remoteStream = null; peer = null; mySession = ''
  pendingOfferSdp = ''; pendingCandidates = []; remoteDescSet = false; currentVideo = false
  currentFacingMode = 'user'; renegotiationQueued = false
  if (emitIdle && currentState !== 'idle') setState('idle')
}

/** WebRTC 是否可用（浏览器能力检测）。 */
export function callAvailable(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && !!(navigator.mediaDevices?.getUserMedia)
}

/**
 * P2-D：来电接听能力边界（只报告，不造入口）。
 * - 原生壳：系统级全屏来电页由 callkeep 桥提供，Web 层不重复画假页面；
 * - PWA：没有常驻进程/系统来电页，必须明确提示「打开应用接听」。
 */
export type CallAnswerSurface = 'native-fullscreen' | 'pwa-app'
export function callAnswerSurface(): CallAnswerSurface {
  return callkeepAvailable() ? 'native-fullscreen' : 'pwa-app'
}
export function incomingAnswerHint(): string {
  return callkeepAvailable() ? '原生壳显示全屏来电页' : 'PWA 请打开应用接听'
}




