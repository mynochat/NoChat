// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createClaim } from '../core/handoff'
import { DEFAULT_ORIGIN } from '../core/config'

describe('任务线 D · PC 登录二维码可被手机扫描', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('本地/回环地址出码时回退到公网可信 HTTPS 入口', async () => {
    vi.stubGlobal('window', { location: { href: 'http://127.0.0.1:5173/' } })
    const claim = await createClaim()
    expect(claim.url.startsWith(DEFAULT_ORIGIN)).toBe(true)
    expect(claim.url).toContain('#/add-device?s=')
    expect(claim.url).toContain('&x=')
  })

  it('在线域名出码时跟随当前站点，不写死官方域名', async () => {
    vi.stubGlobal('window', { location: { href: 'https://chat.example.com/app/' } })
    const claim = await createClaim()
    expect(claim.url.startsWith('https://chat.example.com/app/#/add-device?s=')).toBe(true)
  })

  it('二维码静区与出码页共用统一生成器', () => {
    const add = readFileSync('src/views/AddDeviceView.vue', 'utf8')
    const qr = readFileSync('src/core/qr.ts', 'utf8')
    expect(add).toContain("import('../core/qr')")
    expect(add).toContain('makeQr(claim.url')
    expect(qr).toContain('QR_QUIET_ZONE = 4')
  })
})
