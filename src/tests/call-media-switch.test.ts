import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state: any = {}
  state.published = [] as any[]
  state.relay = {
    hasConnection: () => true,
    publish: vi.fn(async (ev: any) => { state.published.push(ev); return true }),
    onEvent: vi.fn(() => () => {})
  }
  state.identity = { edPubHex: 'a'.repeat(64), xPubHex: 'b'.repeat(64), edSeedHex: 'c'.repeat(64) }
  state.getIdentity = vi.fn(async () => state.identity)
  state.installGroupCallListener = vi.fn()
  return state
})

vi.mock('../core/db', () => ({
  getIdentity: mocks.getIdentity,
  getKV: vi.fn(async () => null),
  setKV: vi.fn(async () => {})
}))
vi.mock('../core/crypto', () => ({
  encryptFor: vi.fn(async (_pub: string, plain: string) => plain),
  decryptFrom: vi.fn(async () => '')
}))
vi.mock('../core/events', () => ({
  buildSignedEvent: vi.fn(async (_seed: string, _pub: string, _kind: number, _tags: string[][], content: string) => ({ content }))
}))
vi.mock('../core/relay', () => ({ relay: mocks.relay }))
vi.mock('../core/capabilities', () => ({ randomUuid: () => 'sid-1' }))
vi.mock('../core/push', () => ({
  buildPushHint: vi.fn(async () => ({ id: 'hint-event', kind: 1004, tags: [], content: '', created_at: Math.floor(Date.now() / 1000), sig: 'x' })),
  publishPushHintEvent: vi.fn(async () => true)
}))
vi.mock('../core/callkeep', () => ({
  callkeepReportIncoming: vi.fn(async () => {}),
  callkeepAvailable: () => false
}))
vi.mock('../core/call-turn', () => ({
  getIceServers: vi.fn(async () => [{ urls: 'stun:test.invalid' }]),
  getCallQuality: vi.fn(async () => 'direct')
}))
vi.mock('../core/call-group', () => ({
  installGroupCallListener: mocks.installGroupCallListener
}))

import {
  startOutgoing, flipCamera, switchCallMode, getFacingMode, getLocalStream,
  isVideoCall, getState, reset, prewarmIce
} from '../core/call'

class FakeTrack {
  kind: string
  enabled = true
  stopped = false
  constructor(kind: string) { this.kind = kind }
  stop() { this.stopped = true }
}

class FakeStream {
  tracks: FakeTrack[]
  constructor(tracks: FakeTrack[] = []) { this.tracks = tracks }
  getTracks() { return [...this.tracks] }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio') }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video') }
  addTrack(t: FakeTrack) { if (!this.tracks.includes(t)) this.tracks.push(t) }
  removeTrack(t: FakeTrack) { this.tracks = this.tracks.filter(x => x !== t) }
}

class FakeSender {
  track: FakeTrack | null
  replaceTrack = vi.fn(async (track: FakeTrack | null) => { this.track = track })
  constructor(track: FakeTrack) { this.track = track }
}

class FakePC {
  static instances: FakePC[] = []
  localDescription: any = null
  remoteDescription: any = null
  signalingState = 'stable'
  iceGatheringState = 'complete'
  iceConnectionState = 'new'
  onicecandidate: any = null
  oniceconnectionstatechange: any = null
  ontrack: any = null
  senders: FakeSender[] = []
  addTrack = vi.fn((track: FakeTrack) => { this.senders.push(new FakeSender(track)) })
  getSenders = () => this.senders
  getTransceivers = () => []
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'offer-sdp' }))
  createAnswer = vi.fn(async () => ({ type: 'answer', sdp: 'answer-sdp' }))
  setLocalDescription = vi.fn(async (desc: any) => { this.localDescription = desc })
  setRemoteDescription = vi.fn(async (desc: any) => { this.remoteDescription = desc })
  addIceCandidate = vi.fn(async () => {})
  createDataChannel = vi.fn()
  close = vi.fn()
  addEventListener = vi.fn()
  removeEventListener = vi.fn()
  constructor() { FakePC.instances.push(this) }
}

const getUserMedia = vi.fn(async (constraints: any) => {
  const video = !!constraints?.video
  return new FakeStream([new FakeTrack('audio'), ...(video ? [new FakeTrack('video')] : [])])
})

const PEER = { edPub: 'p'.repeat(64), xPub: 'x'.repeat(64) }

describe('1:1 通话媒体切换（mock RTCPeerConnection）', () => {
  beforeEach(() => {
    FakePC.instances = []
    mocks.published.length = 0
    getUserMedia.mockClear()
    mocks.relay.publish.mockClear()
    mocks.installGroupCallListener.mockClear()
    vi.stubGlobal('RTCPeerConnection', FakePC)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    reset()
  })
  afterEach(() => {
    reset()
    vi.unstubAllGlobals()
  })

  it('CALL-08：翻转调用 getUserMedia({facingMode}) 并 replaceTrack，停掉旧视频轨', async () => {
    expect(await startOutgoing({ video: true, peer: PEER })).toBe(true)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: { facingMode: 'user' } })
    const pc = FakePC.instances[0]
    const sender = pc.senders.find(s => s.track?.kind === 'video')
    expect(sender).toBeTruthy()
    const oldVideo = sender!.track

    expect(await flipCamera()).toBe(true)
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: { facingMode: 'environment' } })
    expect(sender!.replaceTrack).toHaveBeenCalledTimes(1)
    expect(sender!.track).not.toBe(oldVideo)
    expect(oldVideo!.stopped).toBe(true)
    expect(getFacingMode()).toBe('environment')

    const localVideo = getLocalStream()!.getVideoTracks()[0]
    expect(localVideo).toBe(sender!.track)
  })

  it('CALL-09：语音→视频重新取媒体、补视频轨并重协商', async () => {
    expect(await startOutgoing({ video: false, peer: PEER })).toBe(true)
    const pc = FakePC.instances[0]
    expect(pc.senders.some(s => s.track?.kind === 'video')).toBe(false)

    expect(await switchCallMode(true)).toBe(true)
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true, video: { facingMode: 'user' } })
    const videoSender = pc.senders.find(s => s.track?.kind === 'video')
    expect(videoSender).toBeTruthy()
    expect(pc.createOffer).toHaveBeenCalled()
    expect(isVideoCall()).toBe(true)
    expect(getState()).toBe('connecting')

    const offers = mocks.published.map((ev: any) => JSON.parse(ev.content))
    expect(offers.some((sig: any) => sig.t === 'offer' && sig.video === true)).toBe(true)
  })

  it('CALL-09：视频→语音 replaceTrack(null)、停视频轨并重协商', async () => {
    expect(await startOutgoing({ video: true, peer: PEER })).toBe(true)
    const pc = FakePC.instances[0]
    const videoSender = pc.senders.find(s => s.track?.kind === 'video')!
    const oldVideo = videoSender.track!

    expect(await switchCallMode(false)).toBe(true)
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true, video: false })
    expect(videoSender.replaceTrack).toHaveBeenCalledWith(null)
    expect(oldVideo.stopped).toBe(true)
    expect(getLocalStream()!.getVideoTracks()).toHaveLength(0)
    expect(isVideoCall()).toBe(false)
    expect(pc.createOffer).toHaveBeenCalled()

    const offers = mocks.published.map((ev: any) => JSON.parse(ev.content))
    expect(offers.some((sig: any) => sig.t === 'offer' && sig.video === false)).toBe(true)
  })

  it('预热线会安装群来电监听（App 启动即可收 group invite）', () => {
    vi.useFakeTimers()
    try {
      prewarmIce()
      expect(mocks.installGroupCallListener).toHaveBeenCalled()
      vi.runAllTimers()
    } finally {
      vi.useRealTimers()
    }
  })
})
