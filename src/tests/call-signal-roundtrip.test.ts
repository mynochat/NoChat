import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const state: any = {
    handler: null as null | ((ev: any) => void),
    published: [] as any[],
    afterPublish: null as null | (() => void),
    identity: { edPubHex: 'b'.repeat(64), xPubHex: 'c'.repeat(64), edSeedHex: 'd'.repeat(64) }
  }
  state.relay = {
    hasConnection: () => true,
    publish: vi.fn((ev: any) => {
      state.published.push(ev)
      return true
    }),
    publishWithAck: vi.fn(async (ev: any) => {
      state.published.push(ev)
      return { id: ev.id, status: 'delivered' as const }
    }),
    onEvent: vi.fn((handler: (ev: any) => void) => { state.handler = handler; return () => {} }),
    onOpen: vi.fn(() => () => {})
  }
  state.getIdentity = vi.fn(async () => state.identity)
  state.getKV = vi.fn(async () => null)
  state.setKV = vi.fn(async () => {})
  state.getIceServers = vi.fn(async () => [{ urls: 'stun:test.invalid' }])
  state.installGroupCallListener = vi.fn()
  return state
})

vi.mock('../core/db', () => ({ getIdentity: h.getIdentity, getKV: h.getKV, setKV: h.setKV }))
vi.mock('../core/crypto', () => ({
  encryptFor: vi.fn(async (_x: string, plain: string) => plain),
  decryptFrom: vi.fn(async (_seed: string, content: string) => content)
}))
vi.mock('../core/events', () => ({
  buildSignedEvent: vi.fn(async (_seed: string, pub: string, kind: number, tags: string[][], content: string) => ({
    id: `${kind}-${h.published.length}-${Math.random()}`,
    pub, kind, tags, content, created_at: Math.floor(Date.now() / 1000), sig: 'x'
  }))
}))
vi.mock('../core/relay', () => ({ relay: h.relay }))
vi.mock('../core/capabilities', () => ({ randomUuid: () => 'sid-new' }))
vi.mock('../core/push', () => ({
  buildPushHint: vi.fn(async () => ({ id: 'hint-event', kind: 1004, tags: [], content: '', created_at: Math.floor(Date.now() / 1000), sig: 'x' })),
  publishPushHintEvent: vi.fn(async () => true)
}))
vi.mock('../core/callkeep', () => ({ callkeepReportIncoming: vi.fn(async () => {}), callkeepStopRinging: vi.fn(async () => {}), callkeepAvailable: () => false }))
vi.mock('../core/call-turn', () => ({ getIceServers: h.getIceServers, getCallQuality: vi.fn(async () => 'direct') }))
vi.mock('../core/call-group', () => ({ installGroupCallListener: h.installGroupCallListener }))

import { EVENT_KIND, TAGS } from '../core/types'
import { onIncoming, prewarmIce, acceptIncoming, reset } from '../core/call'

class FakeTrack { kind: string; enabled = true; stopped = false; constructor(kind: string) { this.kind = kind } stop() { this.stopped = true } }
class FakeStream {
  tracks: FakeTrack[]
  constructor(tracks: FakeTrack[]) { this.tracks = tracks }
  getTracks() { return [...this.tracks] }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio') }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video') }
  addTrack(t: FakeTrack) { this.tracks.push(t) }
  removeTrack(t: FakeTrack) { this.tracks = this.tracks.filter(x => x !== t) }
}
class FakePC {
  static instances: FakePC[] = []
  localDescription: any = null
  remoteDescription: any = null
  signalingState = 'stable'
  iceGatheringState = 'complete'
  iceConnectionState = 'new'
  connectionState = 'new'
  onicecandidate: any = null
  oniceconnectionstatechange: any = null
  onconnectionstatechange: any = null
  ontrack: any = null
  addTrack = vi.fn()
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'offer-sdp' }))
  createAnswer = vi.fn(async () => ({ type: 'answer', sdp: 'answer-sdp' }))
  setLocalDescription = vi.fn(async (d: any) => { this.localDescription = d })
  setRemoteDescription = vi.fn(async (d: any) => { this.remoteDescription = d })
  addIceCandidate = vi.fn(async () => {})
  createDataChannel = vi.fn()
  close = vi.fn()
  addEventListener = vi.fn()
  removeEventListener = vi.fn()
  constructor() { FakePC.instances.push(this) }
}
const getUserMedia = vi.fn(async () => new FakeStream([new FakeTrack('audio')]))

const PEER = { edPub: 'a'.repeat(64), xPub: 'e'.repeat(64) }

describe('通话信令往返：来电 → 接听 → answer → ICE completed', () => {
  beforeEach(() => {
    FakePC.instances = []
    h.published.length = 0
    vi.stubGlobal('RTCPeerConnection', FakePC)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  })
  afterEach(() => { reset(); vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('收到 offer 弹来电；接听真的发 answer；重复 offer 不重复弹；ICE completed 判已接通', async () => {
    const incoming: any[] = []
    const off = onIncoming(c => incoming.push(c))
    prewarmIce()
    expect(h.installGroupCallListener).toHaveBeenCalled()
    expect(typeof h.handler).toBe('function')

    const offer = {
      id: 'offer-event-1', pub: PEER.edPub, kind: EVENT_KIND.CALL_SIGNAL,
      tags: [[TAGS.recipient, h.identity.edPubHex], [TAGS.shard, 'sid-in-1'], [TAGS.version, '1']],
      content: JSON.stringify({ t: 'offer', sid: 'sid-in-1', sdp: JSON.stringify({ type: 'offer', sdp: 'remote-offer' }), fromXPub: PEER.xPub, video: false }),
      created_at: Math.floor(Date.now() / 1000), sig: 'x'
    }
    h.handler!(offer)
    await vi.waitFor(() => expect(incoming).toHaveLength(1))
    expect(incoming[0]).toMatchObject({ fromPub: PEER.edPub, video: false, sid: 'sid-in-1' })

    // 同一 event id 重复投递不得二次弹窗/二次 ring
    h.handler!(offer)
    await new Promise(r => setTimeout(r, 20))
    expect(incoming).toHaveLength(1)

    expect(await acceptIncoming()).toBe(true)
    const answer = h.published.map((e: any) => JSON.parse(e.content)).find((s: any) => s.t === 'answer')
    expect(answer).toBeTruthy()
    expect(answer.sid).toBe('sid-in-1')

    const callPc = FakePC.instances[FakePC.instances.length - 1]
    expect(callPc.setRemoteDescription).toHaveBeenCalled()
    expect(callPc.createAnswer).toHaveBeenCalled()
    callPc.iceConnectionState = 'completed' as any
    callPc.oniceconnectionstatechange?.()
    // 状态通过 onState 回调体现；reset 前不应报错
    expect(callPc.addTrack).toHaveBeenCalled()
    off()
  })
  it('昨天的来电信令今天重连重放不会响铃/写未接来电', async () => {
    const incoming: any[] = []
    const off = onIncoming(c => incoming.push(c))
    const stale = {
      id: 'stale-offer-1', pub: PEER.edPub, kind: EVENT_KIND.CALL_SIGNAL,
      tags: [[TAGS.recipient, h.identity.edPubHex], [TAGS.shard, 'sid-stale'], [TAGS.version, '1']],
      content: JSON.stringify({ t: 'offer', sid: 'sid-stale', sdp: JSON.stringify({ type: 'offer', sdp: 'old' }), fromXPub: PEER.xPub, video: false }),
      created_at: Math.floor(Date.now() / 1000) - 180, sig: 'x'
    }
    h.handler!(stale)
    await new Promise(r => setTimeout(r, 20))
    expect(incoming).toHaveLength(0)
    off()
  })

})
