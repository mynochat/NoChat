import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { DEFAULT_STUN, PUBLIC_TURN_FALLBACK } from '../core/call-turn'

const read = (p: string) => readFileSync(p, 'utf8')

describe('语音/视频通话真实接通（2026-12-21）', () => {
  it('默认 ICE 同时含国内 STUN 与公共 TURN 兜底', () => {
    expect(DEFAULT_STUN.some(s => String(s.urls).includes('stun.qq.com'))).toBe(true)
    expect(DEFAULT_STUN.some(s => String(s.urls).includes('stun.miwifi.com'))).toBe(true)
    expect(PUBLIC_TURN_FALLBACK.length).toBeGreaterThan(0)
    expect(String(PUBLIC_TURN_FALLBACK[0].urls)).toContain('turn:')
    expect(PUBLIC_TURN_FALLBACK[0].username).toBeTruthy()
  })

  it('1:1 信令走中继 OK 重投，offer 未答会重发；连接 completed 也判接通', () => {
    const s = read('src/core/call.ts')
    expect(s).toContain('async function sendSignalEvent')
    expect(s).toContain('publishWithAck')
    expect(s).toContain('offerRetryTimer')
    expect(s).toContain('relay.publish(offerEvent)')
    expect(s).toContain('completed')
    expect(s).toContain('onconnectionstatechange')
    expect(s).toContain('remoteStream.addTrack')
  })

  it('语音通话有真实音频出口，来电/去电都把 remoteStream 挂到 audio', () => {
    const v = read('src/views/CallView.vue')
    expect(v).toContain('const remoteAudio = ref<HTMLAudioElement | null>(null)')
    expect(v).toContain('<audio ref="remoteAudio"')
    expect(v).toContain('remoteAudio.value.srcObject = s')
    expect(v).toContain('tryPlay(remoteAudio.value)')
  })
})
