import { describe, it, expect, vi, afterEach } from 'vitest'
import { DESKTOP_REAUTH_INTERVAL_MS, DESKTOP_REAUTH_KEY, readDesktopLastActive, shouldRequireDesktopReauth, markDesktopActive } from '../core/desktop-reauth'

afterEach(() => vi.unstubAllGlobals())

function storage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) }, dump: () => Object.fromEntries(map) }
}

describe('PC 12 小时重新扫码策略', () => {
  it('间隔超过 12 小时才要求扫码，12 小时内自动进入', () => {
    vi.stubGlobal('window', { nochatDesktop: { isDesktop: true } })
    const now = 1_800_000_000_000
    const recent = storage({ [DESKTOP_REAUTH_KEY]: String(now - 11 * 60 * 60 * 1000) })
    const expired = storage({ [DESKTOP_REAUTH_KEY]: String(now - 13 * 60 * 60 * 1000) })
    expect(shouldRequireDesktopReauth(now, recent)).toBe(false)
    expect(shouldRequireDesktopReauth(now, expired)).toBe(true)
    expect(DESKTOP_REAUTH_INTERVAL_MS).toBe(12 * 60 * 60 * 1000)
  })
  it('首次使用没有记录不拦；活跃时间可写入读取', () => {
    vi.stubGlobal('window', { nochatDesktop: { isDesktop: true } })
    const s = storage()
    expect(shouldRequireDesktopReauth(1_800_000_000_000, s)).toBe(false)
    markDesktopActive(12345, s)
    expect(readDesktopLastActive(s)).toBe(12345)
  })
  it('普通浏览器不启用 PC 桌面端 12 小时门禁', () => {
    vi.stubGlobal('window', {})
    const expired = storage({ [DESKTOP_REAUTH_KEY]: '1' })
    expect(shouldRequireDesktopReauth(1_800_000_000_000, expired)).toBe(false)
  })
})
