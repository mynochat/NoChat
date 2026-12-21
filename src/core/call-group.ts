// 多人通话（mesh）：2–4 人小规模网状通话。
//
// 复用 1:1 通话的 CALL_SIGNAL(1050) 与 relay/加密通道，不新增事件号、不改 types.ts：
//  - payload 仍加密给目标成员的 xpub，明文只多出 groupId/from/to/kind 等字段；
//  - 标签保留 p=目标 edPub、s=会话 id，新增 g=群 id；
//  - 每个远端一条 RTCPeerConnection，媒体点对点直连，中继只传密文信令。
//
// 设计取舍：
//  - mesh 不做 SFU，人数硬上限 4（含自己），超过只邀请前 3 位；
//  - 同一对成员用 edPub 字典序决定谁发 offer，避免双边同时 offer（glare）；
//  - 成员 30 秒没有任何信令就清理，防止“幽灵成员”一直占格；
//  - WebRTC/媒体不可用时由调用方安全降级到 1:1（本模块不碰 call.ts）。
//
// 群来电：App 启动 prewarmIce 时安装监听，onGroupInvite / getPendingGroupInvite
// 由 CallGroupInvite.vue 消费；未点「加入群通话」前只暂存 pendingInvite，不自动开麦。
import { getIdentity } from './db'
import { encryptFor, decryptFrom } from './crypto'
import { buildSignedEvent } from './events'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from './types'
import { relay } from './relay'
import { getIceServers } from './call-turn'

export const MAX_GROUP_SIZE = 4
export const GROUP_MEMBER_TIMEOUT_MS = 30 * 1000
export const GROUP_SWEEP_INTERVAL_MS = 5 * 1000
export const GROUP_SIGNAL_VERSION = '1'

export type GroupCallState = 'idle' | 'joining' | 'connecting' | 'connected' | 'ended' | 'error'
export type GroupSignalKind = 'join' | 'offer' | 'answer' | 'ice' | 'leave'

/** 邀请一个群成员时需要的本地信息。xPub 缺失的成员无法加密信令，会被跳过。 */
export interface GroupParticipantInput {
  edPub: string
  xPub?: string
  name?: string
}

/** 已在群通话里的远端成员（不含自己）。 */
export interface GroupMember {
  edPub: string
  xPub: string
  name: string
  joinedAt: number
  lastSeen: number
}

/** 群通话信令明文。整个对象仍用 encryptFor(对方 xpub) 封装。 */
export interface GroupSignalPayload {
  v: '1'
  groupId: string
  from: string
  fromXPub: string
  to: string
  kind: GroupSignalKind
  sid: string
  video?: boolean
  name?: string
  sdp?: string
  candidate?: RTCIceCandidateInit
  ts: number
}

/** 群来电回调载荷（当前只暴露给未来 App.vue 接线，不自动接听）。 */
export interface GroupIncoming {
  groupId: string
  sid: string
  fromPub: string
  fromXPub: string
  video: boolean
  name: string
  /** 最近一次邀请的信令类型；列表可据此显示「语音/视频来电」。 */
  kind?: GroupSignalKind
  /** 本地收到时间；列表排序与超时清理用。 */
  receivedAt?: number
}

/** 同一群的一次通话共用稳定会话 id，便于 s 标签与去重。 */
export function groupSessionId(groupId: string): string {
  return 'g-' + String(groupId || '').trim()
}

export function encodeGroupSignal(payload: GroupSignalPayload): string {
  return JSON.stringify(payload)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object'
}

const SIGNAL_KINDS = new Set<GroupSignalKind>(['join', 'offer', 'answer', 'ice', 'leave'])

/** 严格解码并校验群信令；任何缺字段/类型不对都返回 null，调用方直接丢弃。 */
export function decodeGroupSignal(raw: string): GroupSignalPayload | null {
  try {
    const v = JSON.parse(raw) as unknown
    if (!isRecord(v) || v.v !== GROUP_SIGNAL_VERSION) return null
    const groupId = v.groupId
    const from = v.from
    const fromXPub = v.fromXPub
    const to = v.to
    const sid = v.sid
    const kindRaw = v.kind
    const ts = v.ts
    if (typeof groupId !== 'string' || !groupId) return null
    if (typeof from !== 'string' || !from) return null
    if (typeof fromXPub !== 'string' || !fromXPub) return null
    if (typeof to !== 'string' || !to) return null
    if (typeof sid !== 'string' || !sid) return null
    if (typeof kindRaw !== 'string' || !SIGNAL_KINDS.has(kindRaw as GroupSignalKind)) return null
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return null
    const kind = kindRaw as GroupSignalKind
    const sdp = v.sdp
    const candidate = v.candidate
    if ((kind === 'offer' || kind === 'answer') && (typeof sdp !== 'string' || !sdp)) return null
    if (kind === 'ice' && (!isRecord(candidate) || typeof candidate.candidate !== 'string')) return null
    const video = v.video
    const name = v.name
    return {
      v: '1',
      groupId,
      from,
      fromXPub,
      to,
      kind,
      sid,
      video: typeof video === 'boolean' ? video : undefined,
      name: typeof name === 'string' ? name : undefined,
      sdp: typeof sdp === 'string' ? sdp : undefined,
      candidate: kind === 'ice' ? (candidate as RTCIceCandidateInit) : undefined,
      ts
    }
  } catch { return null }
}

/** p=目标、s=会话、g=群；保留 v 版本位，不新增标签字母。 */
export function buildGroupSignalTags(payload: GroupSignalPayload): string[][] {
  return [
    [TAGS.recipient, payload.to],
    [TAGS.shard, payload.sid],
    [TAGS.version, GROUP_SIGNAL_VERSION],
    [TAGS.group, payload.groupId]
  ]
}

/** 去重键：join/offer/answer/leave 看 SDP，ICE 看 candidate 内容。 */
export function groupSignalDedupeKey(payload: GroupSignalPayload): string {
  const c = payload.candidate
  const cand = c
    ? [c.candidate || '', c.sdpMid || '', String(c.sdpMLineIndex ?? '')].join(':')
    : ''
  return [payload.sid, payload.kind, payload.from, payload.to, payload.sdp || '', cand].join('|')
}

/** 有上限的滑动去重表，防止中继重投/重连时重复处理同一条信令。 */
export class GroupSignalDedupe {
  private readonly seen = new Set<string>()
  constructor(private readonly limit = 512) {}

  /** true = 之前见过（本条应忽略）；false = 第一次见（已记账）。 */
  isDuplicate(payload: GroupSignalPayload): boolean {
    const key = groupSignalDedupeKey(payload)
    if (this.seen.has(key)) return true
    this.seen.add(key)
    if (this.seen.size > this.limit) {
      const first = this.seen.values().next().value
      if (typeof first === 'string') this.seen.delete(first)
    }
    return false
  }

  clear(): void { this.seen.clear() }
  get size(): number { return this.seen.size }
}

export type RosterAddReason = 'invalid' | 'self' | 'duplicate' | 'full'
export interface RosterAddResult {
  ok: boolean
  added: boolean
  reason?: RosterAddReason
  member?: GroupMember
}

const PUB_RE = /^[0-9a-f]{64}$/i

function normalizePub(pub: string): string {
  return String(pub || '').trim().toLowerCase()
}

/**
 * 纯成员表：只做“谁能进来、谁超时、谁离开”，不碰 WebRTC。
 * 单独导出是为了单测最大人数/去重/超时清理，不依赖浏览器。
 */
export class GroupRoster {
  private readonly members = new Map<string, GroupMember>()

  constructor(readonly selfEdPub: string, readonly maxSize = MAX_GROUP_SIZE) {}

  /** 除自己外最多能容纳的远端数。 */
  get maxRemotes(): number { return Math.max(0, this.maxSize - 1) }
  get size(): number { return this.members.size }

  get(edPub: string): GroupMember | undefined {
    return this.members.get(normalizePub(edPub))
  }

  list(): GroupMember[] { return Array.from(this.members.values()) }

  add(input: GroupParticipantInput, now = Date.now()): RosterAddResult {
    const pub = normalizePub(input.edPub)
    if (!PUB_RE.test(pub)) return { ok: false, added: false, reason: 'invalid' }
    if (pub === normalizePub(this.selfEdPub)) return { ok: false, added: false, reason: 'self' }

    const existing = this.members.get(pub)
    if (existing) {
      if (input.xPub) existing.xPub = normalizePub(input.xPub)
      if (input.name) existing.name = input.name
      existing.lastSeen = now
      return { ok: true, added: false, reason: 'duplicate', member: existing }
    }
    if (this.members.size >= this.maxRemotes) return { ok: false, added: false, reason: 'full' }

    const member: GroupMember = {
      edPub: pub,
      xPub: normalizePub(input.xPub || ''),
      name: input.name || '',
      joinedAt: now,
      lastSeen: now
    }
    this.members.set(pub, member)
    return { ok: true, added: true, member }
  }

  touch(edPub: string, now = Date.now()): boolean {
    const m = this.get(edPub)
    if (!m) return false
    m.lastSeen = now
    return true
  }

  remove(edPub: string): boolean {
    return this.members.delete(normalizePub(edPub))
  }

  /** 返回被清掉的 edPub；超过 timeoutMs 没信令的成员算掉线。 */
  sweep(now = Date.now(), timeoutMs = GROUP_MEMBER_TIMEOUT_MS): string[] {
    const removed: string[] = []
    for (const [pub, m] of this.members) {
      if (now - m.lastSeen > timeoutMs) {
        this.members.delete(pub)
        removed.push(pub)
      }
    }
    return removed
  }

  clear(): void { this.members.clear() }
}

export interface GroupCallEvents {
  onState?: (state: GroupCallState) => void
  onLocalStream?: (stream: MediaStream | null) => void
  onRemoteStream?: (edPub: string, stream: MediaStream | null) => void
  onParticipants?: (members: GroupMember[]) => void
  onNotice?: (message: string) => void
  onEnded?: () => void
}

/** 发一条群信令；返回 false 表示没有加密公钥/中继离线/发布失败。 */
export type GroupSignaler = (to: GroupMember, payload: GroupSignalPayload) => Promise<boolean>

export interface GroupCallEngineOptions {
  selfEdPub: string
  selfXPub: string
  groupId: string
  video: boolean
  signal: GroupSignaler
  sid?: string
  selfName?: string
  createPeer?: (iceServers: RTCIceServer[]) => RTCPeerConnection
  iceServers?: RTCIceServer[]
  now?: () => number
  maxSize?: number
  events?: GroupCallEvents
}

interface PeerEntry {
  member: GroupMember
  pc: RTCPeerConnection
  remoteStream: MediaStream | null
  pendingCandidates: RTCIceCandidateInit[]
  remoteDescSet: boolean
  connected: boolean
  makingOffer: boolean
  tracksAdded: boolean
}

const FALLBACK_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }]

function defaultPeerFactory(iceServers: RTCIceServer[]): RTCPeerConnection {
  if (typeof RTCPeerConnection === 'undefined') throw new Error('当前环境不支持 WebRTC')
  return new RTCPeerConnection({ iceServers })
}

/** 等待 ICE 收集完成；弱网有超时兜底，不让整个群通话卡死。 */
function waitIce(pc: RTCPeerConnection, ms = 2000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer)
      pc.removeEventListener('icegatheringstatechange', check)
      resolve()
    }
    const check = () => { if (pc.iceGatheringState === 'complete') done() }
    const timer = setTimeout(done, ms)
    pc.addEventListener('icegatheringstatechange', check)
  })
}

/**
 * mesh 引擎：一个远端一条 pc；成员表、去重、超时都独立于 UI。
 * 单测可注入 createPeer/signal/now，因此不需要真实网络与媒体设备。
 */
export class GroupCallEngine {
  private readonly roster: GroupRoster
  private readonly peers = new Map<string, PeerEntry>()
  private readonly dedupe = new GroupSignalDedupe()
  private readonly signal: GroupSignaler
  private readonly createPeer: (iceServers: RTCIceServer[]) => RTCPeerConnection
  private readonly iceServers: RTCIceServer[]
  private readonly now: () => number
  private readonly events: GroupCallEvents
  private readonly video: boolean
  private readonly selfName: string
  private readonly sid: string
  readonly groupId: string
  readonly selfEdPub: string
  readonly selfXPub: string
  private localStream: MediaStream | null = null
  private facingMode: 'user' | 'environment' = 'user'
  private state: GroupCallState = 'idle'
  private started = false

  constructor(opts: GroupCallEngineOptions) {
    this.selfEdPub = normalizePub(opts.selfEdPub)
    this.selfXPub = normalizePub(opts.selfXPub)
    this.groupId = String(opts.groupId || '')
    this.video = !!opts.video
    this.sid = opts.sid || groupSessionId(this.groupId)
    this.selfName = opts.selfName || ''
    this.signal = opts.signal
    this.createPeer = opts.createPeer || defaultPeerFactory
    this.iceServers = opts.iceServers && opts.iceServers.length ? opts.iceServers : FALLBACK_ICE
    this.now = opts.now || (() => Date.now())
    this.events = opts.events || {}
    this.roster = new GroupRoster(this.selfEdPub, opts.maxSize ?? MAX_GROUP_SIZE)
  }

  getState(): GroupCallState { return this.state }
  getLocalStream(): MediaStream | null { return this.localStream }
  getFacingMode(): 'user' | 'environment' { return this.facingMode }
  getParticipants(): GroupMember[] { return this.roster.list() }
  getRemoteStreams(): Map<string, MediaStream> {
    const out = new Map<string, MediaStream>()
    for (const [pub, entry] of this.peers) if (entry.remoteStream) out.set(pub, entry.remoteStream)
    return out
  }
  getPeerConnection(edPub: string): RTCPeerConnection | undefined {
    return this.peers.get(normalizePub(edPub))?.pc
  }

  /** 只登记成员，不建 pc；start()/收到信令时才真正建连接。 */
  addParticipant(input: GroupParticipantInput, now = this.now()): RosterAddResult {
    const r = this.roster.add(input, now)
    if (r.added) this.emitParticipants()
    return r
  }

  /** 开始/加入群通话：先登记成员，再逐对建 pc、发 join，发起方按字典序发 offer。 */
  async start(participants: GroupParticipantInput[], localStream: MediaStream | null): Promise<boolean> {
    if (this.started) return false
    this.started = true
    this.setState('joining')
    if (localStream) this.setLocalStream(localStream)

    for (const p of participants) {
      const r = this.roster.add(p, this.now())
      if (!r.ok && r.reason === 'full') {
        this.notice(`群通话最多 ${this.roster.maxSize} 人，已邀请前 ${this.roster.maxRemotes} 位成员`)
      }
    }
    this.emitParticipants()

    for (const member of this.roster.list()) {
      this.ensurePeer(member)
      void this.send(member, 'join', { video: this.video, name: this.selfName || undefined })
      if (this.shouldInitiate(member)) void this.makeOffer(member)
    }
    this.recomputeState()
    return true
  }

  setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream
    this.events.onLocalStream?.(stream)
    if (!stream) return
    for (const entry of this.peers.values()) this.addLocalTracks(entry)
  }

  setMuted(on: boolean): void {
    this.localStream?.getAudioTracks().forEach(track => { track.enabled = !on })
  }

  setSpeaker(on: boolean): void {
    for (const entry of this.peers.values()) {
      entry.remoteStream?.getAudioTracks().forEach(track => { track.enabled = on })
    }
  }

  /**
   * CALL-08：群通话里也做真实前后摄像头切换。
   * 重新 getUM({ video: { facingMode } })，对每个成员 pc 的视频 sender replaceTrack，
   * 本地流只换视频轨，音频与通话状态不动。
   */
  async flipCamera(): Promise<boolean> {
    if (!this.video || !this.localStream) return false
    if (this.state === 'idle' || this.state === 'ended' || this.state === 'error') return false
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return false
    const nextMode: 'user' | 'environment' = this.facingMode === 'user' ? 'environment' : 'user'
    let next: MediaStream
    try {
      next = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: nextMode } })
    } catch { return false }
    const newTrack = next.getVideoTracks()[0]
    if (!newTrack) {
      try { next.getTracks().forEach(t => t.stop()) } catch { /* noop */ }
      return false
    }
    let added = false
    try {
      for (const entry of this.peers.values()) {
        const senders = typeof entry.pc.getSenders === 'function' ? entry.pc.getSenders() : []
        const sender = senders.find(s => s.track?.kind === 'video')
        if (sender) await sender.replaceTrack(newTrack)
        else { entry.pc.addTrack(newTrack, this.localStream); added = true }
      }
      for (const track of this.localStream.getVideoTracks()) {
        if (track === newTrack) continue
        try { this.localStream.removeTrack(track) } catch { /* noop */ }
        try { track.stop() } catch { /* noop */ }
      }
      if (!this.localStream.getVideoTracks().includes(newTrack)) this.localStream.addTrack(newTrack)
      this.facingMode = nextMode
      this.events.onLocalStream?.(this.localStream)
      if (added) {
        for (const member of this.roster.list()) void this.makeOffer(member)
      }
      return true
    } catch { return false }
  }

  /** 处理一条已解密、已校验 to/from/groupId 的群信令。 */
  async handleSignal(payload: GroupSignalPayload): Promise<boolean> {
    if (payload.groupId !== this.groupId) return false
    if (payload.to !== this.selfEdPub) return false
    if (payload.from === this.selfEdPub) return false
    if (this.state === 'idle' || this.state === 'ended') return false
    if (this.dedupe.isDuplicate(payload)) return true

    if (payload.kind === 'leave') {
      return this.removeParticipant(payload.from, false)
    }

    let member = this.roster.get(payload.from)
    if (member) {
      // 用重复 add 更新 xPub/名字与 lastSeen；不会增加人数。
      const r = this.roster.add({ edPub: payload.from, xPub: payload.fromXPub, name: payload.name }, this.now())
      if (!r.ok) return false
      member = r.member || member
    } else {
      const r = this.roster.add({ edPub: payload.from, xPub: payload.fromXPub, name: payload.name }, this.now())
      if (!r.ok) {
        if (r.reason === 'full') this.notice(`群通话最多 ${this.roster.maxSize} 人，已忽略新成员`)
        return false
      }
      member = r.member!
      this.emitParticipants()
    }

    const entry = this.ensurePeer(member)
    if (payload.kind === 'join') {
      if (this.shouldInitiate(member)) void this.makeOffer(member)
      return true
    }
    if (payload.kind === 'offer') {
      await this.applyOffer(entry, payload)
      return true
    }
    if (payload.kind === 'answer') {
      await this.applyAnswer(entry, payload)
      return true
    }
    if (payload.kind === 'ice') {
      await this.applyIce(entry, payload)
      return true
    }
    return false
  }

  /** 本地挂断：先发 leave，再关所有 pc、停本地轨、清远端流。 */
  leave(): void {
    if (this.state === 'idle' && this.roster.size === 0 && this.peers.size === 0) return
    const members = this.roster.list()
    this.setState('ended')
    for (const member of members) void this.send(member, 'leave')
    for (const pub of Array.from(this.peers.keys())) this.closePeer(pub, true)
    this.roster.clear()
    this.dedupe.clear()
    this.emitParticipants()
    try { this.localStream?.getTracks().forEach(t => t.stop()) } catch { /* noop */ }
    this.localStream = null
    this.events.onLocalStream?.(null)
    this.events.onEnded?.()
  }

  /** 手动移出（对方 leave 或 UI 操作），返回是否确实清理了成员。 */
  removeParticipant(edPub: string, notify = false): boolean {
    const pub = normalizePub(edPub)
    const member = this.roster.get(pub)
    if (!member && !this.peers.has(pub)) return false
    if (notify && member) void this.send(member, 'leave')
    this.closePeer(pub, true)
    this.roster.remove(pub)
    this.emitParticipants()
    this.recomputeState()
    return true
  }

  /** 定时调用：清理超时成员，返回被清掉的 edPub。 */
  sweep(now = this.now()): string[] {
    const removed = this.roster.sweep(now)
    for (const pub of removed) {
      this.closePeer(pub, true)
      this.notice('有成员长时间无响应，已移出群通话')
    }
    if (removed.length) {
      this.emitParticipants()
      this.recomputeState()
    }
    return removed
  }

  private shouldInitiate(member: GroupMember): boolean {
    // 字典序小的一方发 offer，双方同时 join 也不会双 offer。
    return this.selfEdPub < member.edPub
  }

  private setState(next: GroupCallState): void {
    if (this.state === next) return
    this.state = next
    this.events.onState?.(next)
  }

  private recomputeState(): void {
    if (this.state === 'idle' || this.state === 'ended' || this.state === 'error') return
    const anyConnected = Array.from(this.peers.values()).some(e => e.connected)
    this.setState(anyConnected ? 'connected' : 'connecting')
  }

  private emitParticipants(): void {
    this.events.onParticipants?.(this.roster.list())
  }

  private notice(message: string): void {
    this.events.onNotice?.(message)
  }

  private ensurePeer(member: GroupMember): PeerEntry {
    const pub = member.edPub
    const existing = this.peers.get(pub)
    if (existing) {
      existing.member = member
      return existing
    }
    const pc = this.createPeer(this.iceServers)
    const entry: PeerEntry = {
      member,
      pc,
      remoteStream: null,
      pendingCandidates: [],
      remoteDescSet: false,
      connected: false,
      makingOffer: false,
      tracksAdded: false
    }
    this.peers.set(pub, entry)
    if (this.localStream) this.addLocalTracks(entry)

    pc.onicecandidate = event => {
      if (event.candidate) void this.send(member, 'ice', { candidate: event.candidate.toJSON() })
    }
    pc.ontrack = event => {
      let stream = event.streams[0] || null
      if (!stream) {
        stream = new MediaStream()
        try { stream.addTrack(event.track) } catch { /* noop */ }
      }
      entry.remoteStream = stream
      this.events.onRemoteStream?.(pub, stream)
    }
    const onConn = () => {
      entry.connected = pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || (pc.iceConnectionState as string) === 'completed'
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' ||
          pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
        entry.connected = false
      }
      this.recomputeState()
    }
    pc.onconnectionstatechange = onConn
    pc.oniceconnectionstatechange = onConn
    return entry
  }

  private addLocalTracks(entry: PeerEntry): void {
    if (!this.localStream || entry.tracksAdded) return
    try {
      for (const track of this.localStream.getTracks()) entry.pc.addTrack(track, this.localStream)
      entry.tracksAdded = true
    } catch { /* noop */ }
  }

  private async send(
    member: GroupMember,
    kind: GroupSignalKind,
    extra: Partial<Pick<GroupSignalPayload, 'sdp' | 'candidate' | 'video' | 'name'>> = {}
  ): Promise<boolean> {
    const payload: GroupSignalPayload = {
      v: '1',
      groupId: this.groupId,
      from: this.selfEdPub,
      fromXPub: this.selfXPub,
      to: member.edPub,
      kind,
      sid: this.sid,
      ts: this.now(),
      ...extra
    }
    try { return await this.signal(member, payload) } catch { return false }
  }

  private async makeOffer(member: GroupMember): Promise<void> {
    const entry = this.ensurePeer(member)
    if (entry.makingOffer) return
    // 对方晚进群时，本机可能已经握着一个本地 offer；直接重发这份 SDP，
    // 对方就能接过期 join 后重新协商，不必死等新的 offer。
    if (entry.pc.signalingState === 'have-local-offer') {
      if (!entry.pc.localDescription) return
      await this.send(member, 'offer', {
        sdp: JSON.stringify(entry.pc.localDescription),
        video: this.video
      })
      return
    }
    if (entry.pc.signalingState !== 'stable') return
    entry.makingOffer = true
    try {
      const offer = await entry.pc.createOffer()
      await entry.pc.setLocalDescription(offer)
      await waitIce(entry.pc)
      if (!entry.pc.localDescription) return
      await this.send(member, 'offer', {
        sdp: JSON.stringify(entry.pc.localDescription),
        video: this.video
      })
    } catch {
      this.notice('群通话发起失败，请检查网络后重试')
    } finally {
      entry.makingOffer = false
    }
  }

  private async applyOffer(entry: PeerEntry, payload: GroupSignalPayload): Promise<void> {
    const pc = entry.pc
    const polite = this.selfEdPub > entry.member.edPub
    try {
      if (pc.signalingState === 'have-local-offer') {
        if (!polite) return // glare：字典序小的一方坚持自己的 offer
        await pc.setLocalDescription({ type: 'rollback' })
      }
      await pc.setRemoteDescription(JSON.parse(payload.sdp || '') as RTCSessionDescriptionInit)
      entry.remoteDescSet = true
      await this.flushCandidates(entry)
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await waitIce(pc)
      if (!pc.localDescription) return
      await this.send(entry.member, 'answer', { sdp: JSON.stringify(pc.localDescription) })
    } catch {
      this.notice('群通话协商失败，正在等待重试')
    }
  }

  private async applyAnswer(entry: PeerEntry, payload: GroupSignalPayload): Promise<void> {
    try {
      await entry.pc.setRemoteDescription(JSON.parse(payload.sdp || '') as RTCSessionDescriptionInit)
      entry.remoteDescSet = true
      await this.flushCandidates(entry)
    } catch { /* 晚到的 answer 忽略 */ }
  }

  private async applyIce(entry: PeerEntry, payload: GroupSignalPayload): Promise<void> {
    const candidate = payload.candidate
    if (!candidate) return
    if (!entry.remoteDescSet) { entry.pendingCandidates.push(candidate); return }
    try { await entry.pc.addIceCandidate(candidate) } catch { /* 乱序候选忽略 */ }
  }

  private async flushCandidates(entry: PeerEntry): Promise<void> {
    const pending = entry.pendingCandidates.splice(0)
    for (const candidate of pending) {
      try { await entry.pc.addIceCandidate(candidate) } catch { /* noop */ }
    }
  }

  private closePeer(edPub: string, emitRemote: boolean): void {
    const pub = normalizePub(edPub)
    const entry = this.peers.get(pub)
    if (!entry) return
    try { entry.pc.close() } catch { /* noop */ }
    if (entry.remoteStream) {
      try { entry.remoteStream.getTracks().forEach(t => t.stop()) } catch { /* noop */ }
      if (emitRemote) this.events.onRemoteStream?.(pub, null)
    }
    this.peers.delete(pub)
  }
}

// ---------- 单例接线：真实加密/中继/媒体 ----------

let activeEngine: GroupCallEngine | null = null
let activeGroupId = ''
let pendingInvite: GroupIncoming | null = null
/** P2-D：群来电不再互相覆盖；同一群同一成员只保留一条最新邀请。 */
export const GROUP_INVITE_TTL_MS = 60 * 1000
const pendingInvites = new Map<string, GroupIncoming>()
let groupListenerInstalled = false

function groupInviteKey(invite: Pick<GroupIncoming, 'groupId' | 'fromPub'>): string {
  return `${invite.groupId}|${invite.fromPub}`
}

function prunePendingInvites(now = Date.now()): void {
  for (const [key, invite] of pendingInvites) {
    if (now - (invite.receivedAt || now) > GROUP_INVITE_TTL_MS) pendingInvites.delete(key)
  }
  if (pendingInvite && !pendingInvites.has(groupInviteKey(pendingInvite))) pendingInvite = null
}

/** 同一群同一成员重复来信令时只更新时间/类型，不把列表刷成多条。 */
function rememberGroupInvite(next: GroupIncoming): GroupIncoming {
  const key = groupInviteKey(next)
  const normalized: GroupIncoming = { ...next, receivedAt: next.receivedAt || Date.now() }
  const previous = pendingInvites.get(key)
  if (previous && previous.sid === normalized.sid && previous.kind === normalized.kind && previous.video === normalized.video) {
    previous.receivedAt = normalized.receivedAt
    pendingInvite = previous
    return previous
  }
  pendingInvites.set(key, normalized)
  pendingInvite = normalized
  prunePendingInvites(normalized.receivedAt)
  return normalized
}
let groupSweepTimer: ReturnType<typeof setInterval> | null = null

let groupStateHandler: ((s: GroupCallState) => void) | null = null
let groupLocalHandler: ((s: MediaStream | null) => void) | null = null
let groupRemoteHandler: ((pub: string, s: MediaStream | null) => void) | null = null
let groupParticipantsHandler: ((members: GroupMember[]) => void) | null = null
let groupInviteHandler: ((invite: GroupIncoming) => void) | null = null
let groupInvitesHandler: ((invites: GroupIncoming[]) => void) | null = null
let groupNoticeHandler: ((message: string) => void) | null = null
let groupEndedHandler: (() => void) | null = null

export function onGroupState(cb: (s: GroupCallState) => void) { groupStateHandler = cb; return () => { if (groupStateHandler === cb) groupStateHandler = null } }
export function onGroupLocalStream(cb: (s: MediaStream | null) => void) { groupLocalHandler = cb; return () => { if (groupLocalHandler === cb) groupLocalHandler = null } }
export function onGroupRemoteStream(cb: (pub: string, s: MediaStream | null) => void) { groupRemoteHandler = cb; return () => { if (groupRemoteHandler === cb) groupRemoteHandler = null } }
export function onGroupParticipants(cb: (members: GroupMember[]) => void) { groupParticipantsHandler = cb; return () => { if (groupParticipantsHandler === cb) groupParticipantsHandler = null } }
export function onGroupInvite(cb: (invite: GroupIncoming) => void) { groupInviteHandler = cb; return () => { if (groupInviteHandler === cb) groupInviteHandler = null } }
export function onGroupInvites(cb: (invites: GroupIncoming[]) => void) { groupInvitesHandler = cb; return () => { if (groupInvitesHandler === cb) groupInvitesHandler = null } }
export function onGroupNotice(cb: (message: string) => void) { groupNoticeHandler = cb; return () => { if (groupNoticeHandler === cb) groupNoticeHandler = null } }
export function onGroupEnded(cb: () => void) { groupEndedHandler = cb; return () => { if (groupEndedHandler === cb) groupEndedHandler = null } }

export function getGroupState(): GroupCallState { return activeEngine?.getState() || 'idle' }
export function getGroupParticipants(): GroupMember[] { return activeEngine?.getParticipants() || [] }
export function getGroupRemoteStreams(): Map<string, MediaStream> { return activeEngine?.getRemoteStreams() || new Map() }
export function getPendingGroupInvite(): GroupIncoming | null {
  prunePendingInvites()
  return pendingInvite
}

/** P2-D：群来电列表，按最近收到时间倒序；过期邀请自动清除。 */
export function getPendingGroupInvites(): GroupIncoming[] {
  prunePendingInvites()
  return Array.from(pendingInvites.values()).sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0))
}

/** CallView 从路由 query 带回 sid 时，用同一条待处理邀请接听，而不是凭空新开一通。 */
export function findGroupInvite(sid: string, groupId?: string): GroupIncoming | null {
  prunePendingInvites()
  return Array.from(pendingInvites.values()).find(i =>
    i.sid === sid && (!groupId || i.groupId === groupId)) || null
}

/** 传 key/邀请对象只清一条；不传参保持旧语义：清空全部。 */
export function clearPendingGroupInvite(target?: GroupIncoming | string): void {
  if (target === undefined) {
    pendingInvites.clear()
    pendingInvite = null
    return
  }
  const key = typeof target === 'string' ? target : groupInviteKey(target)
  pendingInvites.delete(key)
  if (pendingInvite && groupInviteKey(pendingInvite) === key) pendingInvite = Array.from(pendingInvites.values())[0] || null
}

export function clearPendingGroupInvites(): void { clearPendingGroupInvite() }

/** 拒接：真发一条 leave 给邀请者，让对方停止等待，不是只关 UI。 */
export async function declineGroupInvite(invite: GroupIncoming): Promise<boolean> {
  const id = await getIdentity()
  clearPendingGroupInvite(invite)
  if (!id) return false
  const to: GroupMember = { edPub: invite.fromPub, xPub: invite.fromXPub, name: invite.name, joinedAt: 0, lastSeen: 0 }
  const payload: GroupSignalPayload = {
    v: '1',
    groupId: invite.groupId,
    from: id.edPubHex,
    fromXPub: id.xPubHex,
    to: invite.fromPub,
    kind: 'leave',
    sid: invite.sid,
    ts: Date.now()
  }
  try { return await publishGroupSignal(to, payload) } catch { return false }
}

export function groupCallAvailable(): boolean {
  return typeof RTCPeerConnection !== 'undefined' &&
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

/** 真实信令出口：加密给目标 xpub，p=目标、s=会话、g=群。 */
async function publishGroupSignal(to: GroupMember, payload: GroupSignalPayload): Promise<boolean> {
  if (!to.xPub) return false
  const id = await getIdentity()
  if (!id) return false
  try {
    const content = await encryptFor(to.xPub, encodeGroupSignal(payload))
    const event = await buildSignedEvent(
      id.edSeedHex,
      id.edPubHex,
      EVENT_KIND.CALL_SIGNAL,
      buildGroupSignalTags(payload),
      content
    )
    return relay.publish(event)
  } catch { return false }
}

export interface StartGroupCallOptions {
  groupId: string
  participants: GroupParticipantInput[]
  video: boolean
  selfName?: string
  /** 被邀方接听时沿用邀请方的会话 id，避免同群两通并存。 */
  sid?: string
  /** 接听的待处理邀请；成功后只消费这一条。 */
  invite?: GroupIncoming
}

/**
 * 开始/加入群通话。群成员 xpub 缺失的会被跳过（返回的 engine 只含可打通成员）。
 * 失败返回 false，CallView 可安全回落到 1:1 或提示权限问题。
 */
export async function startGroupCall(opts: StartGroupCallOptions): Promise<boolean> {
  if (!opts.groupId || !groupCallAvailable()) return false
  leaveGroupCall() // 同时只允许一通群通话
  const id = await getIdentity()
  if (!id) return false

  let iceServers: RTCIceServer[]
  try { iceServers = await getIceServers() } catch { iceServers = FALLBACK_ICE }

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: opts.video, audio: true })
  } catch { return false }

  installGroupCallListener()
  pendingInvite = null
  const engine = new GroupCallEngine({
    selfEdPub: id.edPubHex,
    selfXPub: id.xPubHex,
    groupId: opts.groupId,
    video: opts.video,
    selfName: opts.selfName,
    sid: opts.sid || groupSessionId(opts.groupId),
    signal: (to, payload) => publishGroupSignal(to, payload),
    iceServers,
    events: {
      onState: s => groupStateHandler?.(s),
      onLocalStream: s => groupLocalHandler?.(s),
      onRemoteStream: (pub, s) => groupRemoteHandler?.(pub, s),
      onParticipants: list => groupParticipantsHandler?.(list),
      onNotice: msg => groupNoticeHandler?.(msg),
      onEnded: () => {
        stopGroupSweep()
        groupEndedHandler?.()
      }
    }
  })
  activeEngine = engine
  activeGroupId = opts.groupId

  const ok = await engine.start(opts.participants, stream)
  if (!ok) {
    engine.leave()
    activeEngine = null
    activeGroupId = ''
    return false
  }
  startGroupSweep()
  if (opts.invite) clearPendingGroupInvite(opts.invite)
  return true
}

export function leaveGroupCall(): void {
  stopGroupSweep()
  const engine = activeEngine
  activeEngine = null
  activeGroupId = ''
  pendingInvite = null
  try { engine?.leave() } catch { /* noop */ }
}

export const endGroupCall = leaveGroupCall

export function setGroupMuted(on: boolean): void { activeEngine?.setMuted(on) }
export function setGroupSpeaker(on: boolean): void { activeEngine?.setSpeaker(on) }
export function getGroupFacingMode(): 'user' | 'environment' { return activeEngine?.getFacingMode() || 'user' }
export async function flipGroupCamera(): Promise<boolean> { return activeEngine ? activeEngine.flipCamera() : false }

function startGroupSweep(): void {
  stopGroupSweep()
  groupSweepTimer = setInterval(() => {
    try { activeEngine?.sweep() } catch { /* noop */ }
  }, GROUP_SWEEP_INTERVAL_MS)
}

function stopGroupSweep(): void {
  if (groupSweepTimer) { clearInterval(groupSweepTimer); groupSweepTimer = null }
}

/** 装群信令监听；App 启动 prewarmIce 时调用，确保没进群通话也能收到群来电。 */
export function installGroupCallListener(): void {
  if (groupListenerInstalled) return
  groupListenerInstalled = true
  relay.onEvent(ev => { void handleGroupSignalEvent(ev) })
}

/**
 * 收到 CALL_SIGNAL 时先看 g 标签：没有 g 的仍归 1:1 call.ts，互不抢。
 * 当前没有群通话时只记录 pendingInvite（不自动接听/不偷偷开麦）。
 */
export async function handleGroupSignalEvent(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.CALL_SIGNAL) return false
  const id = await getIdentity()
  if (!id || ev.pub === id.edPubHex) return false
  if (firstTag(ev.tags, TAGS.recipient) !== id.edPubHex) return false
  const groupTag = firstTag(ev.tags, TAGS.group)
  if (!groupTag) return false // 1:1 信令交给 call.ts

  let payload: GroupSignalPayload | null = null
  try { payload = decodeGroupSignal(await decryptFrom(id.xSeedHex, ev.content)) } catch { return false }
  if (!payload) return false
  if (payload.to !== id.edPubHex || payload.from !== ev.pub) return false
  if (payload.groupId !== groupTag) return false

  const engine = activeEngine
  if (!engine || activeGroupId !== payload.groupId || engine.getState() === 'idle' || engine.getState() === 'ended') {
    if (payload.kind === 'join' || payload.kind === 'offer') {
      const invite = rememberGroupInvite({
        groupId: payload.groupId,
        sid: payload.sid,
        fromPub: payload.from,
        fromXPub: payload.fromXPub,
        video: !!payload.video,
        name: payload.name || payload.from.slice(0, 8),
        kind: payload.kind,
        receivedAt: Date.now()
      })
      groupInviteHandler?.(invite)
      groupInvitesHandler?.(getPendingGroupInvites())
      return true
    }
    return false
  }
  return engine.handleSignal(payload)
}
