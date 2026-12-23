// 终端转话站（0.8.50）：让「每个用户的每个已登录终端」真的成为转话节点。
//
// 不是改标签，而是真实链路：
//  1) 每个在线终端发布 TERMINAL_RELAY_ANNOUNCE(1051)（签名、零内容、只带设备与能力）
//  2) 终端之间用 WebRTC DataChannel 直连；信令 TERMINAL_RELAY_SIGNAL(1052) 加密给目标身份，
//     经现有转话站交换（同 WiFi 走 host 候选，跨网走 STUN/TURN）
//  3) 每条已签名密文事件（DM/群/资料/同步/通话信令等）都会进本机转话站缓存（IndexedDB），
//     并带跳数 TTL 转发给已连上的其他终端；其他终端上线可按 since 从同伴终端补拉
//  4) 转话站只搬运密文事件，无法读取消息正文；任何终端都可同时是接收点、缓存点、转发点
//
// 物理边界（必须如实）：网页/桌面应用关闭后终端离线，不能继续转发；需要常在线时由桌面端/
// 自建 push-node 承担。浏览器不能开入站端口，所以浏览器终端通过 WebRTC 数据通道参与转发。
import { getIdentity, getDeviceId, listContacts, listGroups, getKV, setKV, delKV } from './db'
import { verifyEvent, buildSignedEvent } from './events'
import { encryptFor, decryptFrom } from './crypto'
import { relay } from './relay'
import { getIceServers } from './call-turn'
import { randomUuid } from './capabilities'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from './types'

const CACHE_KEY = 'terminal-relay-cache-v1'
const MAX_CACHE = 400
const MAX_PEERS = 6
const MAX_HOPS = 3
const ANNOUNCE_FRESH_MS = 5 * 60 * 1000
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const ANNOUNCE_INTERVAL_MS = 90_000
const LOOP_MS = 20_000
const SEEN_CAP = 2048
const WANT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const WANT_LIMIT = 200
const MAX_CACHE_BYTES = 2 * 1024 * 1024
const LINK_TIMEOUT_MS = 12_000
const MAX_CANDIDATES = 64
/** 单帧上限：RTCDataChannel 安全帧大小；超大的媒体事件仍走转话站，不塞 P2P 通道。 */
const MAX_GOSSIP_EVENT_BYTES = 48 * 1024

function eventBytes(ev: WireEvent): number {
  try {
    const text = JSON.stringify(ev)
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
    return text.length * 2
  } catch { return Number.POSITIVE_INFINITY }
}

/** 这些事件参与终端间缓存/转发；圈子大分片/推送提示等不在此列，避免放大流量。 */
const GOSSIP_KINDS = new Set<number>([
  EVENT_KIND.DM,
  EVENT_KIND.GROUP,
  EVENT_KIND.PROFILE,
  EVENT_KIND.BACKUP,
  EVENT_KIND.FRIEND_REQUEST,
  EVENT_KIND.FRIEND_ACCEPT,
  EVENT_KIND.SELF_SYNC,
  EVENT_KIND.GROUP_META,
  EVENT_KIND.GROUP_NICK,
  EVENT_KIND.GROUP_DISMISS,
  EVENT_KIND.GROUP_JOIN_REQUEST,
  EVENT_KIND.GROUP_JOIN_DECIDE,
  EVENT_KIND.MSG_RECALL,
  EVENT_KIND.MSG_READ,
  EVENT_KIND.MSG_DELIVERED,
  EVENT_KIND.CALL_SIGNAL,
  EVENT_KIND.INTRO,
])

const inFlightIds = new Set<string>()
const reservingDevices = new Set<string>()
let persistTimer: ReturnType<typeof setTimeout> | null = null
let generation = 0
let cacheBytes = 0

export interface TerminalRelayAnnouncement {
  v: 1
  deviceId: string
  pubkey: string
  xpub: string
  ts: number
  capabilities: { storeForward: true; webrtc: boolean; cache: number }
}

export interface TerminalRelayPeerInfo {
  deviceId: string
  pub: string
  state: 'connecting' | 'open' | 'closed'
  since: number
}

export interface TerminalRelayStatus {
  running: boolean
  announcedAt: number
  deviceId: string
  peers: TerminalRelayPeerInfo[]
  candidates: number
  cached: number
  received: number
  forwarded: number
  deliveredViaPeer: number
  updatedAt: number
}

interface CachedEvent {
  ev: WireEvent
  receivedAt: number
}

interface SignalPayload {
  t: 'offer' | 'answer'
  sid: string
  fromDevice: string
  sdp: string
}

interface PeerLink {
  deviceId: string
  pub: string
  xpub: string
  pc: RTCPeerConnection
  dc: RTCDataChannel | null
  state: 'connecting' | 'open' | 'closed'
  sid: string
  initiator: boolean
  createdAt: number
  timer?: ReturnType<typeof setTimeout>
}

let running = false
let announcedAt = 0
let loopTimer: ReturnType<typeof setInterval> | null = null
let publishHookOff: (() => void) | null = null
let cacheLoaded: Promise<void> | null = null
let cache: CachedEvent[] = []
let persistChain: Promise<void> = Promise.resolve()
let eventHandler: ((ev: WireEvent) => void) | null = null
let hookInstalled = false

const seenIds = new Set<string>()
const candidates = new Map<string, TerminalRelayAnnouncement>()
const peerLinks = new Map<string, PeerLink>()
const stats = { received: 0, forwarded: 0, deliveredViaPeer: 0 }

function rememberSeen(id: string): void {
  if (!id) return
  if (seenIds.has(id)) return
  seenIds.add(id)
  if (seenIds.size > SEEN_CAP) {
    const first = seenIds.values().next().value
    if (first) seenIds.delete(first)
  }
}

function ensureCacheLoaded(): Promise<void> {
  if (!cacheLoaded) {
    const gen = generation
    cacheLoaded = (async () => {
      try {
        const raw = await getKV<CachedEvent[]>(CACHE_KEY)
        if (gen !== generation) return
        const now = Date.now()
        if (Array.isArray(raw)) {
          cache = []
          cacheBytes = 0
          for (const item of raw) {
            if (!item?.ev?.id || !GOSSIP_KINDS.has(item.ev.kind)) continue
            if (now - (Number(item.receivedAt) || 0) > CACHE_TTL_MS) continue
            const bytes = eventBytes(item.ev)
            if (bytes > MAX_GOSSIP_EVENT_BYTES) continue
            cache.push({ ev: item.ev, receivedAt: Number(item.receivedAt) || now })
            cacheBytes += bytes
            rememberSeen(item.ev.id)
          }
          trimCache()
        }
      } catch { /* 缓存损坏不拦截启动 */ }
    })()
  }
  return cacheLoaded
}

function schedulePersist(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    const snapshot = cache.slice()
    persistChain = persistChain.then(() => setKV(CACHE_KEY, snapshot)).catch(() => {})
  }, 300)
  ;(persistTimer as unknown as { unref?: () => void }).unref?.()
}

function trimCache(): void {
  while (cache.length > MAX_CACHE || cacheBytes > MAX_CACHE_BYTES) {
    const removed = cache.shift()
    if (!removed) break
    cacheBytes = Math.max(0, cacheBytes - eventBytes(removed.ev))
  }
}

function addToCache(ev: WireEvent): void {
  if (cache.some(x => x.ev.id === ev.id)) return
  cache.push({ ev, receivedAt: Date.now() })
  cacheBytes += eventBytes(ev)
  trimCache()
  schedulePersist()
}

function pruneCache(now = Date.now()): void {
  const next = cache.filter(x => now - x.receivedAt <= CACHE_TTL_MS)
  if (next.length !== cache.length) {
    cache = next
    cacheBytes = cache.reduce((sum, x) => sum + eventBytes(x.ev), 0)
    trimCache()
    schedulePersist()
  }
}

async function allowedPubs(): Promise<Set<string>> {
  const allow = new Set<string>()
  const me = await getIdentity().catch(() => undefined)
  if (me) allow.add(me.edPubHex)
  try { for (const c of await listContacts()) allow.add(c.pubkey) } catch { /* ignore */ }
  try {
    for (const g of await listGroups()) {
      for (const m of (g.members || []) as Array<{ pubkey?: string }>) if (m?.pubkey) allow.add(m.pubkey)
    }
  } catch { /* ignore */ }
  return allow
}

export async function buildAnnounceEvent(now = Date.now()): Promise<WireEvent | null> {
  const id = await getIdentity().catch(() => undefined)
  const deviceId = await getDeviceId().catch(() => undefined)
  if (!id || !deviceId) return null
  await ensureCacheLoaded()
  const content: TerminalRelayAnnouncement = {
    v: 1,
    deviceId,
    pubkey: id.edPubHex,
    xpub: id.xPubHex,
    ts: now,
    capabilities: { storeForward: true, webrtc: typeof RTCPeerConnection !== 'undefined', cache: cache.length },
  }
  return buildSignedEvent(
    id.edSeedHex,
    id.edPubHex,
    EVENT_KIND.TERMINAL_RELAY_ANNOUNCE,
    [[TAGS.recipient, id.edPubHex], [TAGS.device, deviceId], [TAGS.version, '1']],
    JSON.stringify(content)
  )
}

export async function parseAnnouncement(ev: WireEvent, now = Date.now()): Promise<TerminalRelayAnnouncement | null> {
  if (!ev || ev.kind !== EVENT_KIND.TERMINAL_RELAY_ANNOUNCE) return null
  if (!(await verifyEvent(ev).catch(() => false))) return null
  try {
    const p = JSON.parse(ev.content) as TerminalRelayAnnouncement
    if (!p || p.v !== 1 || !p.deviceId || p.pubkey !== ev.pub) return null
    if (typeof p.xpub !== 'string' || !/^[0-9a-fA-F]{64}$/.test(p.xpub)) return null
    if (!p.capabilities || typeof p.capabilities !== 'object' || typeof (p.capabilities as { webrtc?: unknown }).webrtc !== 'boolean') return null
    // 容忍设备时钟偏差（未来 5 分钟内都算新鲜），避免一台时钟快的设备永远不可被发现。
    if (!Number.isFinite(p.ts) || now - p.ts > ANNOUNCE_FRESH_MS || p.ts > now + ANNOUNCE_FRESH_MS) return null
    return p
  } catch { return null }
}

export function setEventHandler(handler: ((ev: WireEvent) => void) | null): void {
  eventHandler = handler
}

function openDataPeers(): PeerLink[] {
  return Array.from(peerLinks.values()).filter(p => p.state === 'open' && p.dc && p.dc.readyState === 'open')
}

function sendFrame(link: PeerLink, frame: unknown): boolean {
  try {
    if (!link.dc || link.dc.readyState !== 'open') return false
    link.dc.send(JSON.stringify(frame))
    return true
  } catch { return false }
}

function closeLink(deviceId: string): void {
  const link = peerLinks.get(deviceId)
  if (!link) return
  link.state = 'closed'
  if (link.timer) { clearTimeout(link.timer); link.timer = undefined }
  try { link.dc?.close() } catch { /* ignore */ }
  try { link.pc.close() } catch { /* ignore */ }
  peerLinks.delete(deviceId)
}

function forwardToPeers(ev: WireEvent, ttl: number, exceptDevice?: string): number {
  if (ttl <= 0 || eventBytes(ev) > MAX_GOSSIP_EVENT_BYTES) return 0
  let sent = 0
  for (const p of openDataPeers()) {
    if (exceptDevice && p.deviceId === exceptDevice) continue
    if (sendFrame(p, { t: 'event', ev, ttl })) sent++
  }
  if (sent > 0) stats.forwarded += sent
  return sent
}

/** 终端间转发：只收签名有效的白名单密文事件；按事件 ID 去重，带 TTL 继续转发。 */
export async function handlePeerEvent(ev: WireEvent, ttl: number, fromDevice = ''): Promise<boolean> {
  if (!ev || typeof ev !== 'object' || !ev.id || !GOSSIP_KINDS.has(ev.kind)) return false
  if (eventBytes(ev) > MAX_GOSSIP_EVENT_BYTES) return false
  if (seenIds.has(ev.id) || inFlightIds.has(ev.id)) return false
  inFlightIds.add(ev.id)
  const gen = generation
  try {
    if (!(await verifyEvent(ev).catch(() => false))) return false
    if (seenIds.has(ev.id)) return false
    rememberSeen(ev.id)
    await ensureCacheLoaded()
    if (gen !== generation) return false
    addToCache(ev)
    stats.deliveredViaPeer++
    try { eventHandler?.(ev) } catch { /* 单条事件处理失败不影响转发 */ }
    if (ttl > 0) forwardToPeers(ev, ttl - 1, fromDevice)
    return true
  } finally {
    inFlightIds.delete(ev.id)
  }
}

/** 中继收到/本机发布的事件进入终端转话站：缓存并转发给已连上的其他终端。 */
export async function observeIncoming(ev: WireEvent): Promise<void> {
  if (!running) return
  if (!ev || typeof ev !== 'object' || !ev.id || !GOSSIP_KINDS.has(ev.kind)) return
  if (eventBytes(ev) > MAX_GOSSIP_EVENT_BYTES) { stats.received++; return }
  if (seenIds.has(ev.id)) return
  rememberSeen(ev.id)
  const gen = generation
  await ensureCacheLoaded()
  if (gen !== generation) return
  addToCache(ev)
  stats.received++
  forwardToPeers(ev, MAX_HOPS)
}

async function waitIce(pc: RTCPeerConnection, ms = 3500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return
  await new Promise<void>(resolve => {
    const done = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', check); resolve() }
    const t = setTimeout(done, ms)
    const check = () => { if (pc.iceGatheringState === 'complete') done() }
    pc.addEventListener('icegatheringstatechange', check)
  }).catch(() => {})
}

async function sendSignal(targetPub: string, targetDevice: string, targetXpub: string, payload: SignalPayload): Promise<boolean> {
  const id = await getIdentity().catch(() => undefined)
  if (!id) return false
  try {
    const content = await encryptFor(targetXpub, JSON.stringify(payload))
    const ev = await buildSignedEvent(
      id.edSeedHex, id.edPubHex, EVENT_KIND.TERMINAL_RELAY_SIGNAL,
      [[TAGS.recipient, targetPub], [TAGS.device, targetDevice], [TAGS.shard, payload.sid], [TAGS.version, '1']],
      content
    )
    return await relay.publishReliably(ev, 2, 900)
  } catch { return false }
}

function armLinkTimeout(link: PeerLink): void {
  if (link.timer) clearTimeout(link.timer)
  link.timer = setTimeout(() => {
    if (peerLinks.get(link.deviceId) === link && link.state !== 'open') closeLink(link.deviceId)
  }, LINK_TIMEOUT_MS)
  ;(link.timer as unknown as { unref?: () => void }).unref?.()
}

function bindChannel(link: PeerLink, channel: RTCDataChannel): void {
  link.dc = channel
  channel.onopen = () => {
    link.state = 'open'
    if (link.timer) { clearTimeout(link.timer); link.timer = undefined }
    void (async () => {
      const id = await getIdentity().catch(() => undefined)
      const deviceId = await getDeviceId().catch(() => undefined)
      if (!id || !deviceId) return
      sendFrame(link, { t: 'hello', v: 1, pubkey: id.edPubHex, deviceId })
      sendFrame(link, { t: 'want', since: Date.now() - WANT_WINDOW_MS })
    })()
  }
  channel.onclose = () => { if (peerLinks.get(link.deviceId) === link) closeLink(link.deviceId) }
  channel.onerror = () => { /* onclose 会清理 */ }
  channel.onmessage = (e) => { void handleFrame(link, (e as MessageEvent).data) }
}

async function createInitiatorLink(ann: TerminalRelayAnnouncement): Promise<void> {
  if (typeof RTCPeerConnection === 'undefined') return
  if (peerLinks.has(ann.deviceId) || reservingDevices.has(ann.deviceId)) return
  if (peerLinks.size + reservingDevices.size >= MAX_PEERS) return
  if (ann.capabilities?.webrtc !== true) return
  reservingDevices.add(ann.deviceId)
  try {
    const myDevice = await getDeviceId().catch(() => undefined)
    if (!myDevice || myDevice === ann.deviceId) return
    if (peerLinks.has(ann.deviceId) || peerLinks.size >= MAX_PEERS) return
    const ice = await getIceServers().catch(() => [] as RTCIceServer[])
    if (peerLinks.has(ann.deviceId) || peerLinks.size >= MAX_PEERS) return
    let pc: RTCPeerConnection
    try { pc = new RTCPeerConnection({ iceServers: ice }) } catch { return }
    const sid = randomUuid()
    const link: PeerLink = { deviceId: ann.deviceId, pub: ann.pubkey, xpub: ann.xpub, pc, dc: null, state: 'connecting', sid, initiator: true, createdAt: Date.now() }
    peerLinks.set(ann.deviceId, link)
    armLinkTimeout(link)
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (peerLinks.get(ann.deviceId) === link) closeLink(ann.deviceId)
      }
    }
    try {
      const dc = pc.createDataChannel('nochat-relay')
      bindChannel(link, dc)
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      await waitIce(pc)
      const sdp = pc.localDescription ? JSON.stringify(pc.localDescription) : ''
      if (!sdp) { closeLink(ann.deviceId); return }
      void sendSignal(ann.pubkey, ann.deviceId, ann.xpub, { t: 'offer', sid, fromDevice: myDevice, sdp })
    } catch {
      closeLink(ann.deviceId)
    }
  } finally {
    reservingDevices.delete(ann.deviceId)
  }
}

async function handleFrame(link: PeerLink, raw: unknown): Promise<void> {
  let msg: any
  try { msg = JSON.parse(String(raw)) } catch { return }
  if (!msg || typeof msg !== 'object') return
  if (msg.t === 'hello') {
    if (msg.pubkey && msg.pubkey !== link.pub) { closeLink(link.deviceId); return }
    return
  }
  if (msg.t === 'want') {
    const since = Number(msg.since) || 0
    const items = await cachedFor(link.pub, since)
    // 分片发送：单帧不超过 32KiB 且不超过 20 条，避免一帧塞 200 条把 DataChannel 撑爆。
    let batch: Array<{ ev: WireEvent; ttl: number }> = []
    let batchBytes = 0
    for (const x of items) {
      const size = eventBytes(x.ev) + 32
      if (batch.length && (batchBytes + size > 32 * 1024 || batch.length >= 20)) {
        sendFrame(link, { t: 'events', items: batch })
        batch = []
        batchBytes = 0
      }
      batch.push({ ev: x.ev, ttl: MAX_HOPS })
      batchBytes += size
    }
    if (batch.length) sendFrame(link, { t: 'events', items: batch })
    return
  }
  if (msg.t === 'events' && Array.isArray(msg.items)) {
    for (const item of msg.items.slice(0, WANT_LIMIT)) {
      if (item?.ev) await handlePeerEvent(item.ev, Number(item.ttl) || 0, link.deviceId)
    }
    return
  }
  if (msg.t === 'event' && msg.ev) {
    await handlePeerEvent(msg.ev, Number(msg.ttl) || 0, link.deviceId)
  }
}

/** 缓存里哪些事件可以交给某个用户：发给他的、他本人发的、或你们共同所在群的消息。 */
export async function cachedFor(pub: string, since: number): Promise<CachedEvent[]> {
  await ensureCacheLoaded()
  const now = Date.now()
  const groups = await listGroups().catch(() => [] as Array<{ id: string; members?: Array<{ pubkey?: string }> }>)
  const groupIds = new Set<string>()
  for (const g of groups) {
    if ((g.members || []).some(m => m?.pubkey === pub)) groupIds.add(g.id)
  }
  return cache
    .filter(x => {
      if (x.receivedAt < since || now - x.receivedAt > CACHE_TTL_MS) return false
      if (x.ev.pub === pub) return true
      if (x.ev.tags.some(t => t[0] === TAGS.recipient && t[1] === pub)) return true
      if (x.ev.kind === EVENT_KIND.GROUP && x.ev.tags.some(t => t[0] === TAGS.group && groupIds.has(t[1]))) return true
      return false
    })
    .slice(-MAX_CACHE)
}

export async function handleAnnounce(ev: WireEvent): Promise<boolean> {
  const ann = await parseAnnouncement(ev)
  if (!ann) return false
  const myDevice = await getDeviceId().catch(() => undefined)
  if (!myDevice || ann.deviceId === myDevice) return false
  const allow = await allowedPubs()
  if (!allow.has(ann.pubkey)) return false
  if (candidates.size >= MAX_CANDIDATES && !candidates.has(ann.deviceId)) {
    const first = candidates.keys().next().value
    if (first) candidates.delete(first)
  }
  candidates.set(ann.deviceId, ann)
  const existing = peerLinks.get(ann.deviceId)
  if (!existing && ann.capabilities.webrtc === true && typeof RTCPeerConnection !== 'undefined'
      && peerLinks.size + reservingDevices.size < MAX_PEERS) {
    // 设备号小的一方发起，避免双方同时 offer 抢同一条连接。
    if (myDevice < ann.deviceId) void createInitiatorLink(ann)
  }
  return true
}

export async function handleSignal(ev: WireEvent): Promise<boolean> {
  if (!ev || ev.kind !== EVENT_KIND.TERMINAL_RELAY_SIGNAL) return false
  if (!(await verifyEvent(ev).catch(() => false))) return false
  const id = await getIdentity().catch(() => undefined)
  const myDevice = await getDeviceId().catch(() => undefined)
  if (!id || !myDevice) return false
  if (firstTag(ev.tags, TAGS.recipient) !== id.edPubHex) return false
  if (firstTag(ev.tags, TAGS.device) !== myDevice) return false
  const allow = await allowedPubs()
  if (!allow.has(ev.pub)) return false
  let payload: SignalPayload
  try { payload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content)) } catch { return false }
  if (!payload || (payload.t !== 'offer' && payload.t !== 'answer') || !payload.sdp || typeof payload.fromDevice !== 'string' || !payload.fromDevice) return false
  if (typeof payload.sid !== 'string' || !payload.sid || payload.sid.length > 128) return false
  if (payload.fromDevice === myDevice) return false
  if (typeof RTCPeerConnection === 'undefined') return false
  if (payload.t === 'answer') {
    const link = peerLinks.get(payload.fromDevice)
    if (!link || !link.initiator || link.state !== 'connecting') return false
    if (link.pub !== ev.pub || link.deviceId !== payload.fromDevice || link.sid !== payload.sid) return false
    try { await link.pc.setRemoteDescription(JSON.parse(payload.sdp)) } catch { closeLink(payload.fromDevice); return false }
    return true
  }
  // offer：同一对设备已有连接时不重复建；若双方同时 offer，设备号小的一方保留自己的 offer。
  const existing = peerLinks.get(payload.fromDevice)
  if (existing) {
    if (existing.state === 'open') return true
    if (existing.initiator && myDevice < payload.fromDevice) return true
    closeLink(payload.fromDevice)
  }
  if (peerLinks.size + reservingDevices.size >= MAX_PEERS) return false
  let xpub = ''
  if (ev.pub === id.edPubHex) {
    // 同号的其他终端：不依赖通讯录，直接用本号加密公钥。
    xpub = id.xPubHex
  } else {
    const cand = candidates.get(payload.fromDevice)
    if (cand && cand.pubkey !== ev.pub) return false
    if (cand) xpub = cand.xpub
    if (!xpub) {
      const c = (await listContacts().catch(() => [])).find(x => x.pubkey === ev.pub)
      xpub = c?.profile?.xpub || ''
    }
  }
  if (!xpub) return false
  let pc: RTCPeerConnection
  try { pc = new RTCPeerConnection({ iceServers: await getIceServers().catch(() => [] as RTCIceServer[]) }) } catch { return false }
  const link: PeerLink = { deviceId: payload.fromDevice, pub: ev.pub, xpub, pc, dc: null, state: 'connecting', sid: payload.sid, initiator: false, createdAt: Date.now() }
  peerLinks.set(payload.fromDevice, link)
  armLinkTimeout(link)
  pc.ondatachannel = (e) => bindChannel(link, e.channel)
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      if (peerLinks.get(payload.fromDevice) === link) closeLink(payload.fromDevice)
    }
  }
  try {
    await pc.setRemoteDescription(JSON.parse(payload.sdp))
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    await waitIce(pc)
    const sdp = pc.localDescription ? JSON.stringify(pc.localDescription) : ''
    if (!sdp) { closeLink(payload.fromDevice); return false }
    void sendSignal(ev.pub, payload.fromDevice, xpub, { t: 'answer', sid: payload.sid, fromDevice: myDevice, sdp })
    return true
  } catch {
    closeLink(payload.fromDevice)
    return false
  }
}

export async function ensureAnnounced(force = false): Promise<boolean> {
  if (!running) return false
  if (!force && Date.now() - announcedAt < ANNOUNCE_INTERVAL_MS) return false
  if (!relay.hasConnection()) return false
  const ev = await buildAnnounceEvent()
  if (!ev) return false
  try {
    const ok = await relay.publishReliably(ev, 2, 900)
    if (ok) {
      announcedAt = Date.now()
      // 本机也是别的终端可发现的一个节点；缓存自己的公告无意义，只记录时间。
      return true
    }
  } catch { /* 下个周期再试 */ }
  return false
}

function installPublishHook(): void {
  if (hookInstalled) return
  hookInstalled = true
  publishHookOff = relay.onPublish((ev) => { void observeIncoming(ev) })
}

function tick(): void {
  pruneCache()
  void ensureAnnounced()
  if (typeof RTCPeerConnection === 'undefined') return
  for (const ann of candidates.values()) {
    if (Date.now() - ann.ts > ANNOUNCE_FRESH_MS) { candidates.delete(ann.deviceId); continue }
    if (ann.capabilities?.webrtc !== true) continue
    if (peerLinks.size + reservingDevices.size >= MAX_PEERS) break
    if (peerLinks.has(ann.deviceId) || reservingDevices.has(ann.deviceId)) continue
    void (async () => {
      const myDevice = await getDeviceId().catch(() => undefined)
      if (myDevice && myDevice < ann.deviceId) await createInitiatorLink(ann)
    })()
  }
}

/** 启动本终端的转话站能力：公告、WebRTC 互联、缓存转发。幂等。 */
export function start(): void {
  if (running) return
  running = true
  void ensureCacheLoaded()
  installPublishHook()
  void ensureAnnounced(true)
  if (typeof window !== 'undefined' && !loopTimer) {
    loopTimer = setInterval(tick, LOOP_MS)
  }
}

export function stop(): void {
  running = false
  if (loopTimer) { clearInterval(loopTimer); loopTimer = null }
  if (publishHookOff) { try { publishHookOff() } catch { /* ignore */ } publishHookOff = null }
  hookInstalled = false
  for (const id of Array.from(peerLinks.keys())) closeLink(id)
  candidates.clear()
}

/** 清数据/退出账号：停节点并清空转话站缓存。 */
export async function reset(wipe = false): Promise<void> {
  stop()
  if (wipe) {
    generation++
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
    await persistChain.catch(() => {})
    cache = []
    cacheBytes = 0
    seenIds.clear()
    inFlightIds.clear()
    reservingDevices.clear()
    cachedReset()
    await delKV(CACHE_KEY).catch(() => {})
  }
  announcedAt = 0
  stats.received = 0
  stats.forwarded = 0
  stats.deliveredViaPeer = 0
}

function cachedReset(): void { cacheLoaded = Promise.resolve() }

export async function getStatus(): Promise<TerminalRelayStatus> {
  await ensureCacheLoaded()
  return {
    running,
    announcedAt,
    deviceId: (await getDeviceId().catch(() => '')) || '',
    peers: Array.from(peerLinks.values()).map(p => ({ deviceId: p.deviceId, pub: p.pub, state: p.state, since: p.createdAt })),
    candidates: candidates.size,
    cached: cache.length,
    received: stats.received,
    forwarded: stats.forwarded,
    deliveredViaPeer: stats.deliveredViaPeer,
    updatedAt: Date.now(),
  }
}

/** 仅测试用：重置内存态（不触碰数据库以外的外部资源）。 */
export async function _resetForTest(): Promise<void> {
  await reset(true)
}

/** 仅测试用：模拟从某个终端收到一条事件帧。 */
export async function _handlePeerEventForTest(ev: WireEvent, ttl = 0, fromDevice = 'peer-test'): Promise<boolean> {
  return handlePeerEvent(ev, ttl, fromDevice)
}

/** 仅测试用：查看转发缓存。 */
export async function _cachedForTest(pub: string, since = 0): Promise<Array<{ ev: WireEvent; receivedAt: number }>> {
  return cachedFor(pub, since)
}

/** 仅测试用：读取缓存条数。 */
export function _cacheSizeForTest(): number { return cache.length }
