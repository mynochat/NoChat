// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { correctEntryAfterInit, landingRoute } from '../router'

// V080-pc-01 根因回归：冷启动深链被 App.onMounted 的 route.path='/' 竞态覆盖，且 {path:'/install?mode=desktop&guide=1'} 会吞 query。
describe('冷启动入口确定性（V080-pc-01）', () => {
  const app = readFileSync('src/App.vue', 'utf8')
  it('等待 router.isReady() 后再判定冷启动入口', () => {
    expect(app).toContain('await router.isReady()')
    expect(app.indexOf('await router.isReady()')).toBeLessThan(app.indexOf('const corrected = correctEntryAfterInit('))
  })
  it('入口跳转用 router.resolve 拆分 path/query，保留 ?mode=desktop', () => {
    expect(app).toContain('function replaceEntry(target: string')
    expect(app).toContain('const r = router.resolve(target)')
    expect(app).toContain('query: { ...r.query, ...extraQuery }')
    expect(app).toContain('const corrected = correctEntryAfterInit(')
    expect(app).toContain('replaceEntry(corrected')
  })
})

// V080-pc-04（#925）：已装 PWA 冷启动重开被要求重新「登录码接入」——'/' 重定向早于 store.init()，
// 有身份先落 /install?mode=desktop，旧纠偏漏了 /install。以下为纯函数行为回归。
describe('冷启动纠偏：有身份重开不得再回登录码入口（V080-pc-04 / #925）', () => {
  const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148'
  const base = { hasIdentity: true, deviceRemoved: false, hasGrantQuery: false, ua: WIN, touchTablet: false }

  it('已装 PWA（Windows）冷启停在 /install?mode=desktop → 纠回主壳 /messages', () => {
    expect(correctEntryAfterInit({ ...base, path: '/install' })).toBe('/messages')
  })
  it('手机已装 PWA 冷启根地址首跳 /identity 或 /install（有身份）→ 也纠回 /messages', () => {
    expect(correctEntryAfterInit({ ...base, ua: IPHONE, path: '/identity' })).toBe('/messages')
    expect(correctEntryAfterInit({ ...base, ua: IPHONE, path: '/install' })).toBe('/messages')
  })
  it('有身份停在 /identity 或 /add-device（非批准端）→ /messages', () => {
    expect(correctEntryAfterInit({ ...base, path: '/identity' })).toBe('/messages')
    expect(correctEntryAfterInit({ ...base, path: '/add-device' })).toBe('/messages')
  })
  it('冷启同步提示：localStorage 有身份提示时根地址直接落 /messages（不先跳登录页）', () => {
    try { localStorage.setItem('nochat:has-identity', '1') } catch {}
    expect(landingRoute()).toBe('/messages')
    try { localStorage.removeItem('nochat:has-identity') } catch {}
    expect(landingRoute()).toBe('/install?mode=desktop&guide=1')
  })
  it('有身份已在 /messages、/pc、/tablet 等主壳 → 不动（null）', () => {
    for (const p of ['/messages', '/pc', '/tablet', '/circle', '/me']) {
      expect(correctEntryAfterInit({ ...base, path: p })).toBeNull()
    }
  })
  it('手机批准端 /add-device?s=（扫码批准）不纠偏', () => {
    expect(correctEntryAfterInit({ ...base, path: '/add-device', hasGrantQuery: true })).toBeNull()
  })
  it('被移出的设备不纠偏（交给 deviceRemoved 监听送 /add-device）', () => {
    expect(correctEntryAfterInit({ ...base, path: '/install', deviceRemoved: true })).toBeNull()
    expect(correctEntryAfterInit({ ...base, path: '/add-device', deviceRemoved: true })).toBeNull()
  })
  it('无身份停在主壳 → 回入口（PC 桌面 → /install?mode=desktop；手机 → /install）', () => {
    expect(correctEntryAfterInit({ ...base, hasIdentity: false, path: '/messages' })).toBe('/install?mode=desktop&guide=1')
    expect(correctEntryAfterInit({ ...base, hasIdentity: false, ua: IPHONE, path: '/messages' })).toBe('/install')
  })
  it('无身份停在 /install、/identity、/recovery、/v 等入口 → 保持不动（null）', () => {
    for (const p of ['/install', '/identity', '/recovery', '/add-device', '/v', '/v/publish']) {
      expect(correctEntryAfterInit({ ...base, hasIdentity: false, path: p })).toBeNull()
    }
  })
})
