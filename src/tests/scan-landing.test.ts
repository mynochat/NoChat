// @vitest-environment jsdom
// 扫码落地前置判断矩阵（老板 2026-12-22 定稿）：
//   登录码（s&x）/ 好友码（add/c/n）× 有身份/无身份 × 已装/未装 × 无关路由。
import { describe, it, expect } from 'vitest'
import { scanLandingRedirect } from '../core/scan-landing'

const LOGIN_QUERY = { s: 'a'.repeat(32), x: 'x'.repeat(24) }
const FRIEND_QUERY = { add: 'SGVsbG8=' }

describe('scanLandingRedirect 矩阵', () => {
  it('无关路由 / 主壳路由一律不重定向', () => {
    for (const path of ['/messages', '/me', '/circle/feed', '/identity', '/recovery', '/install']) {
      expect(scanLandingRedirect({ path, query: LOGIN_QUERY, hasIdentity: false, installed: false }).redirect).toBeNull()
      expect(scanLandingRedirect({ path, query: FRIEND_QUERY, hasIdentity: false, installed: false }).redirect).toBeNull()
    }
    // 登录码参数出现在 /invite 也不算（登录码只认 /add-device）
    expect(scanLandingRedirect({ path: '/invite', query: LOGIN_QUERY, hasIdentity: false, installed: false }).redirect).toBeNull()
  })

  it('登录码 × 有身份 → 不重定向（批准流程自己处理）', () => {
    const r = scanLandingRedirect({ path: '/add-device', query: LOGIN_QUERY, hasIdentity: true, installed: true })
    expect(r).toEqual({ redirect: null, kind: 'login' })
    const r2 = scanLandingRedirect({ path: '/add-device', query: LOGIN_QUERY, hasIdentity: true, installed: false })
    expect(r2).toEqual({ redirect: null, kind: 'login' })
  })

  it('登录码 × 无身份 × 未安装 → /install 保留 s&x（系统相机扫 PC 码的典型场景）', () => {
    const r = scanLandingRedirect({ path: '/add-device', query: LOGIN_QUERY, hasIdentity: false, installed: false })
    expect(r.redirect).toBeTruthy()
    expect(r.redirect!.startsWith('/install?mode=desktop&guide=1&from=pair&')).toBe(true)
    expect(r.redirect).toContain('s=' + 'a'.repeat(32))
    expect(r.redirect).toContain('x=' + 'x'.repeat(24))
    expect(r.kind).toBe('login')
  })

  it('登录码 × 无身份 × 已安装 → 不重定向（needApp / 创建身份引导）', () => {
    const r = scanLandingRedirect({ path: '/add-device', query: LOGIN_QUERY, hasIdentity: false, installed: true })
    expect(r).toEqual({ redirect: null, kind: 'login' })
  })

  it('登录码参数不完整（缺 x / 非法 s）→ 不重定向', () => {
    expect(scanLandingRedirect({ path: '/add-device', query: { s: 'a'.repeat(32) }, hasIdentity: false, installed: false }).redirect).toBeNull()
    expect(scanLandingRedirect({ path: '/add-device', query: { s: 'zz', x: 'x'.repeat(24) }, hasIdentity: false, installed: false }).redirect).toBeNull()
    expect(scanLandingRedirect({ path: '/add-device', query: { s: 'A'.repeat(32), x: 'x'.repeat(24) }, hasIdentity: false, installed: false }).kind).toBe('login')
  })

  it('好友码 × 有身份 → 不重定向（/invite、/hello/*、品牌页 / 三处都认）', () => {
    for (const [path, query] of [
      ['/invite', { c: '{"p":1}' }],
      ['/hello/pub1', { from: 'intro' }],
      ['/', FRIEND_QUERY],
      ['/', { n: 'XIAOWANG' }],
    ] as const) {
      const r = scanLandingRedirect({ path, query: { ...query } as Record<string, unknown>, hasIdentity: true, installed: false })
      expect(r).toEqual({ redirect: null, kind: 'friend' })
    }
  })

  it('好友码 × 无身份 × 未安装 → /install 保留 add/n/c 与原有参数', () => {
    const r = scanLandingRedirect({ path: '/invite', query: { c: 'carddata' }, hasIdentity: false, installed: false })
    expect(r.redirect).toBe('/install?mode=desktop&guide=1&from=friend&c=carddata')
    expect(r.kind).toBe('friend')

    const r2 = scanLandingRedirect({ path: '/', query: FRIEND_QUERY, hasIdentity: false, installed: false })
    expect(r2.redirect).toBe('/install?mode=desktop&guide=1&from=friend&add=SGVsbG8%3D')

    const r3 = scanLandingRedirect({ path: '/hello/pub1', query: { from: 'intro' }, hasIdentity: false, installed: false })
    expect(r3.redirect).toBe('/install?mode=desktop&guide=1&from=friend&from=intro')
  })

  it('好友码 × 无身份 × 已安装 → 不重定向', () => {
    for (const [path, query] of [
      ['/invite', { c: 'carddata' }],
      ['/', FRIEND_QUERY],
      ['/hello/pub1', {}],
    ] as const) {
      const r = scanLandingRedirect({ path, query: { ...query } as Record<string, unknown>, hasIdentity: false, installed: true })
      expect(r.redirect).toBeNull()
      expect(r.kind).toBe('friend')
    }
  })
})
