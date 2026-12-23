import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { webcrypto } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { deriveIdentity, sign } from '../core/crypto'
import { randomSeed } from '../core/mnemonic'
import { buildSignedEvent, profileCanonical } from '../core/events'
import { EVENT_KIND, TAGS, type IdentityKeys, type Profile, type WireEvent } from '../core/types'

type TrModule = typeof import('../core/terminal-relay')
type DbModule = typeof import('../core/db')

interface SimTerminal {
  sim: MeshSim
  key: string
  deviceId: string
  identity: IdentityKeys
  idb: IDBFactory
  db: DbModule
  tr: TrModule
  relay: any
  handler: ReturnType<typeof vi.fn>
  hubs: Set<string>
  online: boolean
}

interface WireRecord {
  from: string
  to: string
  frame: any
}

const als = new AsyncLocalStorage<SimTerminal>()
const fallbackIdb = new IDBFactory()

// 每个终端拥有独立模块实例和独立 fake-indexeddb 工厂；db.ts 运行时按当前 ALS 终端取库。
const scopedIndexedDB = new Proxy({} as IDBFactory, {
  get(_target, prop) {
    const term = als.getStore()
    const factory = term?.idb ?? fallbackIdb
    const value = (factory as any)[prop]
    return typeof value === 'function' ? value.bind(factory) : value
  }
})
Object.defineProperty(globalThis, 'indexedDB', { value: scopedIndexedDB, configurable: true, writable: true })
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })

function inTerm<T>(term: SimTerminal, fn: () => T): T {
  return als.run(term, fn)
}

async function callTerm<T>(term: SimTerminal, fn: () => Promise<T> | T): Promise<T> {
  return als.run(term, async () => await fn())
}

async function waitFor(cond: () => boolean | Promise<boolean>, label = 'condition', timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cond()) return
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error(`等待超时：${label}`)
}

const tagValue = (ev: WireEvent, tag: string): string => ev.tags.find(t => t[0] === tag)?.[1] || ''

async function card(id: IdentityKeys, name: string): Promise<Profile> {
  const p: Profile = {
    pubkey: id.edPubHex, xpub: id.xPubHex, displayName: name, realName: '', avatar: '',
    bio: '', sig: '', updatedAt: Date.now()
  }
  p.sig = await sign(id.edSeedHex, profileCanonical(p))
  return p
}

function announceFor(id: IdentityKeys, deviceId: string, ts = Date.now()): Promise<WireEvent> {
  return buildSignedEvent(
    id.edSeedHex,
    id.edPubHex,
    EVENT_KIND.TERMINAL_RELAY_ANNOUNCE,
    [[TAGS.recipient, id.edPubHex], [TAGS.device, deviceId], [TAGS.version, '1']],
    JSON.stringify({
      v: 1, deviceId, pubkey: id.edPubHex, xpub: id.xPubHex, ts,
      capabilities: { storeForward: true, webrtc: true, cache: 0 }
    })
  )
}

function dmFor(from: IdentityKeys, to: IdentityKeys, content: string): Promise<WireEvent> {
  return buildSignedEvent(
    from.edSeedHex,
    from.edPubHex,
    EVENT_KIND.DM,
    [[TAGS.recipient, to.edPubHex], [TAGS.version, '1']],
    content
  )
}

class FakeDataChannel {
  readyState: RTCDataChannelState = 'connecting'
  onopen: ((ev: any) => void) | null = null
  onclose: ((ev: any) => void) | null = null
  onerror: ((ev: any) => void) | null = null
  onmessage: ((ev: any) => void) | null = null
  remote: FakeDataChannel | null = null

  constructor(readonly owner: SimTerminal, readonly label = 'nochat-relay') {}

  send(data: string): void {
    if (this.readyState !== 'open') throw new Error('DataChannel 未打开')
    const remote = this.remote
    if (!remote || remote.readyState !== 'open') throw new Error('对端 DataChannel 未打开')
    let frame: any
    try { frame = JSON.parse(String(data)) } catch { frame = String(data) }
    this.owner.sim.wire.push({ from: this.owner.key, to: remote.owner.key, frame })
    const raw = String(data)
    queueMicrotask(() => {
      if (remote.readyState !== 'open') return
      als.run(remote.owner, () => remote.onmessage?.({ data: raw } as MessageEvent))
    })
  }

  close(): void {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    const remote = this.remote
    this.remote = null
    if (remote && remote.readyState !== 'closed') {
      remote.readyState = 'closed'
      remote.remote = null
    }
  }
}

class FakePC {
  static seq = 0
  static byId = new Map<string, FakePC>()

  readonly id = `pc-${++FakePC.seq}`
  readonly owner: SimTerminal
  localDescription: any = null
  remoteDescription: any = null
  iceGatheringState: RTCIceGatheringState = 'complete'
  connectionState: RTCPeerConnectionState = 'new'
  ondatachannel: ((ev: any) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  private localChannel: FakeDataChannel | null = null
  private incomingChannel: FakeDataChannel | null = null
  private remotePcId = ''

  constructor(_config?: any) {
    const owner = als.getStore()
    if (!owner) throw new Error('FakePC 在终端上下文外创建')
    this.owner = owner
    owner.sim.pcs.push(this)
    FakePC.byId.set(this.id, this)
  }

  createDataChannel(label?: string): RTCDataChannel {
    const dc = new FakeDataChannel(this.owner, label || 'nochat-relay')
    this.localChannel = dc
    return dc as unknown as RTCDataChannel
  }

  async createOffer(): Promise<any> {
    return { type: 'offer', sdp: JSON.stringify({ pcId: this.id, label: this.localChannel?.label || 'nochat-relay' }) }
  }

  async createAnswer(): Promise<any> {
    return { type: 'answer', sdp: JSON.stringify({ pcId: this.id, remotePcId: this.remotePcId }) }
  }

  async setLocalDescription(desc: any): Promise<void> {
    this.localDescription = desc
  }

  async setRemoteDescription(desc: any): Promise<void> {
    this.remoteDescription = desc
    let inner: any = {}
    try { inner = JSON.parse(String(desc?.sdp || '{}')) } catch { /* ignore */ }
    if (desc?.type === 'offer') {
      this.remotePcId = String(inner.pcId || '')
      const incoming = new FakeDataChannel(this.owner, String(inner.label || 'nochat-relay'))
      this.incomingChannel = incoming
      queueMicrotask(() => {
        if (this.connectionState === 'closed') return
        als.run(this.owner, () => this.ondatachannel?.({ channel: incoming as unknown as RTCDataChannel }))
      })
      return
    }
    if (desc?.type === 'answer') {
      const answerPc = FakePC.byId.get(String(inner.pcId || ''))
      const a = this.localChannel
      const b = answerPc?.incomingChannel
      if (!answerPc || !a || !b) throw new Error('FakePC 无法配对 DataChannel')
      answerPc.connectionState = 'connected'
      this.connectionState = 'connected'
      a.remote = b
      b.remote = a
      a.readyState = 'open'
      b.readyState = 'open'
      queueMicrotask(() => als.run(a.owner, () => a.onopen?.({})))
      queueMicrotask(() => als.run(b.owner, () => b.onopen?.({})))
    }
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  close(): void {
    this.connectionState = 'closed'
    this.localChannel?.close()
    this.incomingChannel?.close()
    FakePC.byId.delete(this.id)
  }
}

class MeshSim {
  terminals: SimTerminal[] = []
  hubs = new Map<string, Set<SimTerminal>>()
  wire: WireRecord[] = []
  pcs: FakePC[] = []

  async addTerminal(key: string, identity: IdentityKeys, deviceId: string): Promise<SimTerminal> {
    const term = {
      sim: this,
      key,
      deviceId,
      identity,
      idb: new IDBFactory(),
      handler: vi.fn(),
      hubs: new Set<string>(),
      online: false
    } as unknown as SimTerminal

    // 重置模块缓存，让每个终端都有自己的 terminal-relay 单例状态与 db/relay 实例。
    vi.resetModules()
    await als.run(term, async () => {
      term.db = await import('../core/db')
      term.relay = (await import('../core/relay')).relay
      term.tr = await import('../core/terminal-relay')
      await term.db.saveIdentity({ ...identity, recoveryConfirmed: true, createdAt: Date.now() })
      await term.db.saveDeviceId(deviceId)
      term.tr.setEventHandler(term.handler)
    })
    this.patchRelay(term)
    this.terminals.push(term)
    return term
  }

  async addContact(owner: SimTerminal, other: SimTerminal, name: string): Promise<void> {
    await callTerm(owner, async () => {
      await owner.db.putContact({
        pubkey: other.identity.edPubHex,
        remark: '',
        profile: await card(other.identity, name),
        addedAt: Date.now()
      })
    })
  }

  private patchRelay(term: SimTerminal): void {
    const relay = term.relay as any
    relay.hasConnection = () => term.online && term.hubs.size > 0
    relay.publish = (ev: WireEvent) => {
      if (!relay.hasConnection()) return false
      this.publishLocal(term, ev)
      return true
    }
    relay.publishWithAck = async (ev: WireEvent) => {
      if (!relay.hasConnection()) return { id: ev.id, status: 'failed', message: 'offline' }
      this.publishLocal(term, ev)
      return { id: ev.id, status: 'delivered', message: 'sim' }
    }
    relay.publishReliably = async (ev: WireEvent) => {
      if (!relay.hasConnection()) return false
      this.publishLocal(term, ev)
      return true
    }
  }

  private publishLocal(term: SimTerminal, ev: WireEvent): void {
    als.run(term, () => {
      const relay = term.relay as any
      if (typeof relay.notifyPublishers === 'function') relay.notifyPublishers(ev)
      else for (const cb of (relay.publishHooks || []) as Array<(e: WireEvent) => void>) cb(ev)
    })
    this.routeRelay(term, ev)
  }

  publishViaRelay(term: SimTerminal, ev: WireEvent): boolean {
    return als.run(term, () => term.relay.publish(ev))
  }

  private routeRelay(from: SimTerminal, ev: WireEvent): void {
    if (!from.online) return
    const targets = new Set<SimTerminal>()
    for (const hubId of from.hubs) {
      for (const member of this.hubs.get(hubId) || []) {
        if (member !== from && member.online) targets.add(member)
      }
    }
    for (const target of targets) {
      if (ev.kind === EVENT_KIND.TERMINAL_RELAY_ANNOUNCE) {
        void als.run(target, () => target.tr.handleAnnounce(ev).catch(() => false))
      } else if (ev.kind === EVENT_KIND.TERMINAL_RELAY_SIGNAL) {
        if (tagValue(ev, TAGS.device) !== target.deviceId) continue
        if (tagValue(ev, TAGS.recipient) !== target.identity.edPubHex) continue
        void als.run(target, () => target.tr.handleSignal(ev).catch(() => false))
      }
    }
  }

  async start(term: SimTerminal, hubIds: string[]): Promise<void> {
    await callTerm(term, () => term.tr.start())
    term.online = true
    for (const hubId of hubIds) {
      term.hubs.add(hubId)
      if (!this.hubs.has(hubId)) this.hubs.set(hubId, new Set())
      this.hubs.get(hubId)!.add(term)
    }
  }

  async announceAll(): Promise<void> {
    await Promise.all(this.terminals.filter(t => t.online).map(t =>
      callTerm(t, () => t.tr.ensureAnnounced(true)).catch(() => false)
    ))
  }

  async status(term: SimTerminal) {
    return callTerm(term, () => term.tr.getStatus())
  }

  async waitPeerOpen(a: SimTerminal, b: SimTerminal, timeoutMs = 5000): Promise<void> {
    await waitFor(async () => {
      const sa = await this.status(a)
      const sb = await this.status(b)
      return sa.peers.some(p => p.deviceId === b.deviceId && p.state === 'open') &&
        sb.peers.some(p => p.deviceId === a.deviceId && p.state === 'open')
    }, `${a.key}<->${b.key} DataChannel open`, timeoutMs)
  }

  async cleanup(): Promise<void> {
    for (const term of this.terminals) {
      try { await callTerm(term, () => term.tr.reset(true)) } catch { /* ignore */ }
      term.online = false
      term.hubs.clear()
    }
    for (const set of this.hubs.values()) set.clear()
    this.hubs.clear()
  }
}

const activeSims: MeshSim[] = []

function makeSim(): MeshSim {
  const sim = new MeshSim()
  activeSims.push(sim)
  return sim
}

describe('终端转话站：三终端 DataChannel 模拟（fake-indexeddb + Fake RTC）', () => {
  beforeEach(() => {
    FakePC.seq = 0
    FakePC.byId.clear()
    vi.stubGlobal('RTCPeerConnection', FakePC)
  })

  afterEach(async () => {
    while (activeSims.length) {
      const sim = activeSims.pop()!
      await sim.cleanup()
    }
    FakePC.byId.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('1. 公告签发后可验签解析；过期公告与陌生人公告被拒', async () => {
    const sim = makeSim()
    const idA = await deriveIdentity(randomSeed())
    const idFriend = await deriveIdentity(randomSeed())
    const idStranger = await deriveIdentity(randomSeed())
    const a = await sim.addTerminal('a', idA, 'dev-a')

    // 先放入一个合法联系人，验证正常公告可被接受。
    await callTerm(a, () => a.db.putContact({
      pubkey: idFriend.edPubHex,
      remark: '',
      profile: { pubkey: idFriend.edPubHex, xpub: idFriend.xPubHex, displayName: '友', realName: '', avatar: '', bio: '', sig: '', updatedAt: Date.now() },
      addedAt: Date.now()
    }))

    const ownAnn = await callTerm(a, () => a.tr.buildAnnounceEvent())
    expect(ownAnn).toBeTruthy()
    expect(ownAnn!.kind).toBe(EVENT_KIND.TERMINAL_RELAY_ANNOUNCE)
    expect(ownAnn!.kind).toBe(1051)
    const parsedOwn = await callTerm(a, () => a.tr.parseAnnouncement(ownAnn!))
    expect(parsedOwn).toMatchObject({
      v: 1, deviceId: 'dev-a', pubkey: idA.edPubHex, xpub: idA.xPubHex,
      capabilities: { storeForward: true, webrtc: true }
    })
    const tampered = { ...ownAnn!, content: ownAnn!.content.replace('dev-a', 'dev-x') }
    expect(await callTerm(a, () => a.tr.parseAnnouncement(tampered))).toBeNull()

    const friendFresh = await announceFor(idFriend, '0-friend', Date.now())
    expect(await callTerm(a, () => a.tr.handleAnnounce(friendFresh))).toBe(true)
    expect((await sim.status(a)).candidates).toBe(1)

    const friendStale = await announceFor(idFriend, '0-friend', Date.now() - 10 * 60 * 1000)
    expect(await callTerm(a, () => a.tr.parseAnnouncement(friendStale))).toBeNull()
    expect(await callTerm(a, () => a.tr.handleAnnounce(friendStale))).toBe(false)

    const strangerFresh = await announceFor(idStranger, 'stranger-dev', Date.now())
    expect(await callTerm(a, () => a.tr.parseAnnouncement(strangerFresh))).not.toBeNull()
    expect(await callTerm(a, () => a.tr.handleAnnounce(strangerFresh))).toBe(false)
    expect((await sim.status(a)).candidates).toBe(1)
  })

  it('2. 多跳转发：A→C→B，B 只回调一次，重复帧不再回调', async () => {
    const sim = makeSim()
    const idA = await deriveIdentity(randomSeed())
    const idB = await deriveIdentity(randomSeed())
    const idC = await deriveIdentity(randomSeed())
    const a = await sim.addTerminal('a', idA, 'dev-a')
    const b = await sim.addTerminal('b', idB, 'dev-b')
    const c = await sim.addTerminal('c', idC, 'dev-c')
    await sim.addContact(a, c, 'C')
    await sim.addContact(c, a, 'A')
    await sim.addContact(b, c, 'C')
    await sim.addContact(c, b, 'B')

    // 线形拓扑 A—C—B：A 与 B 无公共 relay/hub，不会直连。
    await sim.start(a, ['hub-ac'])
    await sim.start(c, ['hub-ac', 'hub-bc'])
    await sim.start(b, ['hub-bc'])
    await sim.announceAll()
    await sim.waitPeerOpen(a, c)
    await sim.waitPeerOpen(c, b)

    const statusA = await sim.status(a)
    const statusB = await sim.status(b)
    expect(statusA.peers.map(p => p.deviceId)).toEqual(['dev-c'])
    expect(statusB.peers.map(p => p.deviceId)).toEqual(['dev-c'])

    const dm = await dmFor(idA, idB, 'cipher-multihop')
    await callTerm(a, () => a.tr.observeIncoming(dm))

    await waitFor(() => b.handler.mock.calls.length === 1, 'B 收到经 C 转发的 DM')
    expect(b.handler).toHaveBeenCalledTimes(1)
    expect((b.handler.mock.calls[0][0] as WireEvent).id).toBe(dm.id)

    const forwards = sim.wire.filter(w => w.frame?.t === 'event' && w.frame?.ev?.id === dm.id)
    expect(forwards.some(w => w.from === 'a' && w.to === 'c')).toBe(true)
    expect(forwards.some(w => w.from === 'c' && w.to === 'b')).toBe(true)
    expect(sim.wire.some(w => w.from === 'a' && w.to === 'b')).toBe(false)
    expect(await callTerm(c, () => c.tr._cacheSizeForTest())).toBe(1)

    // 重复帧：TTL 仍足够，但事件 ID 已见，必须静默丢弃。
    const dupAccepted = await callTerm(b, () => b.tr._handlePeerEventForTest(dm, 2, 'dev-c'))
    expect(dupAccepted).toBe(false)
    expect(b.handler).toHaveBeenCalledTimes(1)
  })

  it('3. 离线补拉：B 后上线向 C 发 want，C 返回缓存的、发给 B 的事件', async () => {
    const sim = makeSim()
    const idA = await deriveIdentity(randomSeed())
    const idB = await deriveIdentity(randomSeed())
    const idC = await deriveIdentity(randomSeed())
    const a = await sim.addTerminal('a', idA, 'dev-a')
    const c = await sim.addTerminal('c', idC, 'dev-c')
    await sim.addContact(a, c, 'C')
    await sim.addContact(c, a, 'A')

    await sim.start(a, ['hub-ac'])
    await sim.start(c, ['hub-ac', 'hub-bc'])
    await sim.announceAll()
    await sim.waitPeerOpen(a, c)

    const dm = await dmFor(idA, idB, 'cipher-offline-for-b')
    await callTerm(a, () => a.tr.observeIncoming(dm))
    await waitFor(async () => (await callTerm(c, () => c.tr._cacheSizeForTest())) === 1, 'C 缓存离线期间事件')
    const cachedForB = await callTerm(c, () => c.tr._cachedForTest(idB.edPubHex, 0))
    expect(cachedForB.map(x => x.ev.id)).toContain(dm.id)

    // B 后上线。
    const b = await sim.addTerminal('b', idB, 'dev-b')
    await sim.addContact(b, c, 'C')
    await sim.addContact(c, b, 'B')
    await sim.start(b, ['hub-bc'])
    // B 的公告到达 C 后，由较小设备号 B 发起；同时重播 C 公告，确保 B 能收到并建链。
    await sim.announceAll()
    await callTerm(c, () => c.tr.ensureAnnounced(true))
    await sim.waitPeerOpen(b, c)

    // onopen 自动发 want；等待补拉事件到达 B。
    await waitFor(() => b.handler.mock.calls.length === 1, 'B 收到 C 的 want 响应')
    expect((b.handler.mock.calls[0][0] as WireEvent).id).toBe(dm.id)
    expect(b.handler).toHaveBeenCalledTimes(1)

    const bWant = sim.wire.find(w => w.from === 'b' && w.to === 'c' && w.frame?.t === 'want')
    expect(bWant).toBeTruthy()
    expect(typeof bWant!.frame.since).toBe('number')
    const cEvents = sim.wire.find(w => w.from === 'c' && w.to === 'b' && w.frame?.t === 'events' &&
      Array.isArray(w.frame.items) && w.frame.items.some((it: any) => it?.ev?.id === dm.id))
    expect(cEvents).toBeTruthy()
  })

  it('4. 缓存隐私：C 不会把只发给 A 的 DM 返回给无关用户', async () => {
    const sim = makeSim()
    const idSender = await deriveIdentity(randomSeed())
    const idA = await deriveIdentity(randomSeed())
    const idC = await deriveIdentity(randomSeed())
    const idU = await deriveIdentity(randomSeed())
    const c = await sim.addTerminal('c', idC, 'dev-c')
    const u = await sim.addTerminal('u', idU, 'dev-u')
    await sim.addContact(c, u, 'U')
    await sim.addContact(u, c, 'C')

    const dm = await dmFor(idSender, idA, 'cipher-only-for-a')
    expect(await callTerm(c, () => c.tr._handlePeerEventForTest(dm, 2, 'dev-sender'))).toBe(true)
    expect((await callTerm(c, () => c.tr._cachedForTest(idA.edPubHex, 0))).some(x => x.ev.id === dm.id)).toBe(true)
    expect((await callTerm(c, () => c.tr._cachedForTest(idU.edPubHex, 0))).some(x => x.ev.id === dm.id)).toBe(false)

    // 让无关终端 U 真正连上 C 并触发 onopen 的 want，验证网络返回也不会泄漏。
    await sim.start(c, ['hub-cu'])
    await sim.start(u, ['hub-cu'])
    await sim.announceAll()
    await sim.waitPeerOpen(c, u)
    await waitFor(() => sim.wire.some(w => w.from === 'u' && w.to === 'c' && w.frame?.t === 'want'), 'U 发送 want')
    await new Promise(r => setTimeout(r, 100))
    expect(u.handler).not.toHaveBeenCalled()
    expect(sim.wire.some(w => w.from === 'c' && w.to === 'u' && w.frame?.t === 'events' &&
      Array.isArray(w.frame.items) && w.frame.items.some((it: any) => it?.ev?.id === dm.id))).toBe(false)
  })

  it('5. 大事件（>48KB）不走 P2P 转发', async () => {
    const sim = makeSim()
    const idA = await deriveIdentity(randomSeed())
    const idB = await deriveIdentity(randomSeed())
    const idC = await deriveIdentity(randomSeed())
    const a = await sim.addTerminal('a', idA, 'dev-a')
    const c = await sim.addTerminal('c', idC, 'dev-c')
    await sim.addContact(a, c, 'C')
    await sim.addContact(c, a, 'A')
    await sim.start(a, ['hub-ac'])
    await sim.start(c, ['hub-ac'])
    await sim.announceAll()
    await sim.waitPeerOpen(a, c)

    const big = await dmFor(idA, idB, 'x'.repeat(49 * 1024))
    expect(JSON.stringify(big).length).toBeGreaterThan(48 * 1024)
    await callTerm(a, () => a.tr.observeIncoming(big))
    await new Promise(r => setTimeout(r, 120))

    expect(sim.wire.some(w => w.frame?.t === 'event' && w.frame?.ev?.id === big.id)).toBe(false)
    expect(await callTerm(c, () => c.tr._cacheSizeForTest())).toBe(0)
    expect(await callTerm(c, () => c.tr._handlePeerEventForTest(big, 2, 'dev-a'))).toBe(false)
  })

  it('6. reset(true) 清空内存与 IndexedDB 中的转话站缓存', async () => {
    const sim = makeSim()
    const idSender = await deriveIdentity(randomSeed())
    const idA = await deriveIdentity(randomSeed())
    const idC = await deriveIdentity(randomSeed())
    const c = await sim.addTerminal('c', idC, 'dev-c')
    const dm = await dmFor(idSender, idA, 'cipher-reset')
    expect(await callTerm(c, () => c.tr._handlePeerEventForTest(dm, 2, 'dev-sender'))).toBe(true)
    await waitFor(async () => {
      const raw = await callTerm(c, () => c.db.getKV<any[]>('terminal-relay-cache-v1'))
      return Array.isArray(raw) && raw.some(x => x?.ev?.id === dm.id)
    }, '缓存已落 IndexedDB')

    await callTerm(c, () => c.tr.reset(true))
    expect(await callTerm(c, () => c.tr._cacheSizeForTest())).toBe(0)
    expect((await sim.status(c)).cached).toBe(0)
    expect(await callTerm(c, () => c.db.getKV('terminal-relay-cache-v1'))).toBeUndefined()
  })

  it('7. A/B 无公共 relay 但都连 C：A 发布事件经 C 到达 B', async () => {
    const sim = makeSim()
    const idA = await deriveIdentity(randomSeed())
    const idB = await deriveIdentity(randomSeed())
    const idC = await deriveIdentity(randomSeed())
    const a = await sim.addTerminal('a', idA, 'dev-a')
    const b = await sim.addTerminal('b', idB, 'dev-b')
    const c = await sim.addTerminal('c', idC, 'dev-c')
    await sim.addContact(a, c, 'C')
    await sim.addContact(c, a, 'A')
    await sim.addContact(b, c, 'C')
    await sim.addContact(c, b, 'B')

    await sim.start(a, ['relay-1'])
    await sim.start(c, ['relay-1', 'relay-2'])
    await sim.start(b, ['relay-2'])
    await sim.announceAll()
    await sim.waitPeerOpen(a, c)
    await sim.waitPeerOpen(c, b)

    const sa = await sim.status(a)
    const sb = await sim.status(b)
    expect(sa.peers.map(p => p.deviceId)).toEqual(['dev-c'])
    expect(sb.peers.map(p => p.deviceId)).toEqual(['dev-c'])

    const dm = await dmFor(idA, idB, 'cipher-via-c-only')
    // 模拟 A 通过自己的 relay 发布：触发 relay.onPublish 旁路进入转话站。
    expect(sim.publishViaRelay(a, dm)).toBe(true)
    await waitFor(() => b.handler.mock.calls.length === 1, 'B 经 C 收到 A 发布的事件')
    expect((b.handler.mock.calls[0][0] as WireEvent).id).toBe(dm.id)
    expect(sim.wire.some(w => w.from === 'a' && w.to === 'c' && w.frame?.t === 'event' && w.frame?.ev?.id === dm.id)).toBe(true)
    expect(sim.wire.some(w => w.from === 'c' && w.to === 'b' && w.frame?.t === 'event' && w.frame?.ev?.id === dm.id)).toBe(true)
    expect(sim.wire.some(w => w.from === 'a' && w.to === 'b')).toBe(false)
  })
})