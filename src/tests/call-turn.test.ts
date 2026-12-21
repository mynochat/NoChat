import { describe, expect, it, beforeEach } from 'vitest'
import { clearAll } from '../core/db'
import {
  getTurnConfig, saveTurnConfig, clearTurnConfig, getIceServers,
  DEFAULT_STUN, PUBLIC_TURN_FALLBACK, type TurnConfig
} from '../core/call-turn'

describe('P0-2 通话真实化 · TURN 配置', () => {
  beforeEach(async () => { await clearAll() })

  it('默认无自填 TURN 时，iceServers 含 STUN 池 + 公共 TURN 兜底', async () => {
    expect(await getTurnConfig()).toBeNull()
    const servers = await getIceServers()
    expect(servers).toEqual([...DEFAULT_STUN, ...PUBLIC_TURN_FALLBACK])
    expect(DEFAULT_STUN.some(s => String(s.urls).includes('stun.qq.com'))).toBe(true)
  })

  it('保存 TURN 后，iceServers 包含 STUN 池 + TURN', async () => {
    await saveTurnConfig({
      urls: ['turn:turn.example.com:3478', 'turns:turn.example.com:5349?transport=tcp'],
      username: 'testuser',
      credential: 'testpass'
    })
    const servers = await getIceServers()
    expect(servers.length).toBe(DEFAULT_STUN.length + PUBLIC_TURN_FALLBACK.length + 1)
    const turn = servers.find(s => s.urls.toString().includes('turn.example.com'))
    expect(turn?.username).toBe('testuser')
    expect(turn?.credential).toBe('testpass')
  })

  it('清除 TURN 后恢复 STUN + 公共 TURN 兜底', async () => {
    await saveTurnConfig({ urls: ['turn:a:3478'], username: 'u', credential: 'p' })
    expect(await getTurnConfig()).toBeTruthy()
    await clearTurnConfig()
    expect(await getTurnConfig()).toBeNull()
    expect(await getIceServers()).toEqual([...DEFAULT_STUN, ...PUBLIC_TURN_FALLBACK])
  })

  it('空 URL 列表视为清除', async () => {
    await saveTurnConfig({ urls: [], username: '', credential: '' })
    expect(await getTurnConfig()).toBeNull()
  })

  it('STUN 池包含 Google + Cloudflare + Twilio，不含 Mozilla（已停用）', () => {
    const urls = DEFAULT_STUN.map(s => String(s.urls))
    expect(urls.some(u => u.includes('stun.l.google.com'))).toBe(true)
    expect(urls.some(u => u.includes('stun.cloudflare.com'))).toBe(true)
    expect(urls.some(u => u.includes('stun.twilio.com'))).toBe(true)
    expect(urls.some(u => u.includes('mozilla'))).toBe(false)
  })
})
