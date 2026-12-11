// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ROUTE_SPECS, ROUTE_TITLES, routes, resolveLanding } from '../router'
import router from '../router'

// 路由契约测试（02 篇 §3.2 / §3.1）。
// 路由表是"屏幕的唯一真源"：原 59 条契约 + 2026-12-11 新增「外观」二级页 1 条 = 60 条；
// 名字与路径不能重，锁屏守卫必须只挡界面，兼容重定向不能挤进这 60 条里。
describe('路由总表 · 60 条契约', () => {
  it('恰好 60 条（59 条原契约 + 外观二级页）', () => {
    expect(ROUTE_SPECS.length).toBe(60)
  })

  it('name 不重复', () => {
    const names = ROUTE_SPECS.map(s => s.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('path 不重复', () => {
    const paths = ROUTE_SPECS.map(s => s.path)
    expect(new Set(paths).size).toBe(paths.length)
  })

  it('每条都有 name / path / shell，shell 只能是 O|M|B', () => {
    for (const s of ROUTE_SPECS) {
      expect(s.name, JSON.stringify(s)).toBeTruthy()
      expect(s.path.startsWith('/'), s.name).toBe(true)
      expect(['O', 'M', 'B']).toContain(s.shell)
    }
  })

  it('每条要么有组件、要么有 redirect（不留白屏）', () => {
    for (const s of ROUTE_SPECS) {
      expect(!!(s.component || s.redirectTo), `${s.name} 既没组件也没 redirect`).toBe(true)
    }
  })

  it('path 以 / 开头且不含参数外的空段', () => {
    for (const s of ROUTE_SPECS) {
      expect(s.path, s.name).toMatch(/^\/[A-Za-z0-9\-_/:().*?]*$/)
    }
  })
})

describe('路由总表 · 关键路由口径', () => {
  const byName = (n: string) => ROUTE_SPECS.find(s => s.name === n)!

  it('锁屏三兄弟都是全屏独立壳（形态 B）', () => {
    for (const n of ['lock', 'unlock', 'logout']) {
      expect(byName(n).shell, n).toBe('B')
    }
  })

  it('退出路由带 action=logout，LockView 据此走"只锁界面"分支', () => {
    expect(byName('logout').meta?.action).toBe('logout')
  })

  it('身份码两条：门禁页 + 临时显示页，路径分开', () => {
    expect(byName('me-phrase').path).toBe('/me/phrase')
    expect(byName('me-phrase-reveal').path).toBe('/me/phrase/reveal')
  })

  it('clear-data 是唯一带 danger 标记的路由（A-3 唯一删数据入口）', () => {
    const danger = ROUTE_SPECS.filter(s => s.meta?.danger)
    expect(danger.map(s => s.name)).toEqual(['clear-data'])
    expect(byName('clear-data').path).toBe('/settings/clear-data')
  })

  it('主壳路由带 tab 的只有 messages / contacts / circle / me', () => {
    const tabs = ROUTE_SPECS.filter(s => s.meta?.tab).map(s => s.name).sort()
    expect(tabs).toEqual(['circle', 'contacts', 'me', 'messages'])
  })
})

describe('实际注册的路由表', () => {
  it('兼容重定向不占 59 条，但确实注册了兜底', () => {
    // 59 条 + 5 条 PC/平板整页路由 + 兼容重定向（/、/claim、/pair、/grant、通配）
    expect(routes.length).toBeGreaterThanOrEqual(59)
    expect(routes.length).toBeLessThanOrEqual(59 + 8 + 5)
  })

  it('PC/平板 5 条专用整页路由已接入（画布桌面三栏孤儿 view 不再零引用）', () => {
    const pcRoutes = routes.filter(r => ['/pc', '/pc/contacts', '/pc/circle', '/pc/settings', '/tablet'].includes(String(r.path)))
    expect(pcRoutes).toHaveLength(5)
    for (const r of pcRoutes) {
      expect((r.meta as Record<string, unknown>).shell).toBe('B')  // 裸壳整页，不套两栏壳
      expect(!!(r as { component?: unknown }).component).toBe(true)
    }
  })

  it('每条 spec 都落到了注册表里（按 name 对齐）', () => {
    const registered = new Set(routes.map(r => r.name).filter(Boolean) as string[])
    for (const s of ROUTE_SPECS) expect(registered.has(s.name), s.name).toBe(true)
  })

  it('通配兜底存在，未知路径不会 404', () => {
    expect(routes.some(r => String(r.path).includes(':pathMatch'))).toBe(true)
  })

  it('5 条剩余 pending 的兜底落点都指向真实已注册路由（不留隐形白屏）', () => {
    // contacts-groups / my-profile 两条已在第二波补齐为真实组件，不再计入 pending
    const registeredPaths = new Set(routes.map(r => String(r.path)))
    const pending = ROUTE_SPECS.filter(s => s.pending)
    expect(pending).toHaveLength(5)
    expect(pending.map(s => s.name)).toEqual([
      'identity-restore',
      'add-friend-search',
      'add-friend-send',
      'add-friend-pending',
      'group-leave'
    ])
    for (const s of pending) {
      expect(typeof s.redirectTo, `${s.name} 必须有兜底落点`).toBeTruthy()
      if (typeof s.redirectTo === 'string') {
        // 静态 redirect 目标必须精确命中已注册 path
        expect(registeredPaths.has(s.redirectTo), `${s.name} → ${s.redirectTo} 不存在`).toBe(true)
      }
    }
    // 函数型 redirect（add-friend-search/send、group-leave）的目标路径前缀也必须在表内
    expect(registeredPaths.has('/add-friend')).toBe(true)
    expect(registeredPaths.has('/group/:gid')).toBe(true)
  })

  it('contacts-groups / my-profile 已从兜底升级为真实组件（画布独立屏，不许回退）', () => {
    for (const n of ['contacts-groups', 'my-profile']) {
      const s = ROUTE_SPECS.find(x => x.name === n)!
      expect(!!s, `${n} 必须在 ROUTE_SPECS`).toBe(true)
      expect(!!s.component, `${n} 必须有真实组件`).toBe(true)
      expect(s.pending, `${n} 不应再是 pending`).toBeFalsy()
      expect(s.redirectTo, `${n} 不应再 redirect`).toBeFalsy()
      // 实际注册的路由也必须是组件而非 redirect
      const r = routes.find(x => x.name === n)!
      expect(!!(r as { component?: unknown }).component, `${n} 注册项必须有 component`).toBe(true)
    }
  })

  it('每条都有 titleKey + 标题文案（浏览器标签不许空着）', () => {
    for (const r of routes.filter(x => x.name)) {
      const meta = r.meta as Record<string, unknown>
      expect(meta.titleKey, String(r.name)).toBe(`route.${String(r.name)}`)
      expect(typeof meta.title, String(r.name)).toBe('string')
      expect(String(meta.title).length, String(r.name)).toBeGreaterThan(0)
    }
  })

  it('59 条 spec 的标题表全覆盖，没有一条掉到兜底', () => {
    for (const s of ROUTE_SPECS) {
      expect(ROUTE_TITLES[s.name], s.name).toBeTruthy()
    }
  })
})

// 锁屏门禁（A-3）：锁着的时候只有 /lock /unlock /logout 能进，其余一律回锁屏页。
// 关键点：守卫**只挡界面**，不碰任何数据（数据不动由 logout-semantics.test.ts 保证）。
describe('锁屏守卫 · 只挡界面', () => {
  const ss = new Map<string, string>()
  beforeEach(() => {
    ss.clear()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => (ss.has(k) ? ss.get(k)! : null),
      setItem: (k: string, v: string) => { ss.set(k, v) },
      removeItem: (k: string) => { ss.delete(k) },
      clear: () => ss.clear()
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  async function goto(path: string) {
    // 每次都从锁屏页起步，避免「重复导航」被 vue-router 直接忽略而不跑守卫
    await router.replace('/lock').catch(() => {})
    await router.push(path).catch(() => { /* 重定向/中止都算守卫生效 */ })
    return router.currentRoute.value.name
  }

  it('没锁的时候正常进消息页', async () => {
    expect(await goto('/messages')).toBe('messages')
  }, 20000)

  it('锁着的时候进消息页被挡回锁屏', async () => {
    ss.set('nochat_locked', '1')
    expect(await goto('/messages')).toBe('lock')
  })

  it('锁着的时候三条解锁/退出路由仍然放行（否则会死锁）', async () => {
    ss.set('nochat_locked', '1')
    expect(await goto('/unlock')).toBe('unlock')
    expect(await goto('/logout')).toBe('logout')
    expect(await goto('/lock')).toBe('lock')
  })

  it('解锁后（标记清掉）又能回到消息页', async () => {
    ss.set('nochat_locked', '1')
    expect(await goto('/messages')).toBe('lock')
    ss.delete('nochat_locked')
    expect(await goto('/messages')).toBe('messages')
  })
})

describe('首启落地分家 · 微信式三端', () => {
  it('无身份一律回欢迎页（不裸落空壳）', () => {
    expect(resolveLanding(false, '')).toBe('/welcome')
    expect(resolveLanding(false, 'Mozilla/5.0 (iPhone)')).toBe('/welcome')
    expect(resolveLanding(false, 'Mozilla/5.0 (Windows NT 10.0)')).toBe('/welcome')
  })

  it('有身份手机 → 两栏消息壳 /messages', () => {
    expect(resolveLanding(true, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148')).toBe('/messages')
    expect(resolveLanding(true, 'Mozilla/5.0 (Linux; Android 13) AppleWebKit Mobile Safari')).toBe('/messages')
  })

  it('有身份平板 → 平板整页 /tablet（iPad 与 Android 平板）', () => {
    expect(resolveLanding(true, 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('/tablet')
    expect(resolveLanding(true, 'Mozilla/5.0 (Linux; Android 13; SM-T500) Tablet')).toBe('/tablet')
    // iPadOS 13+ 伪装成 Macintosh + 多点触控
    expect(resolveLanding(true, 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', true)).toBe('/tablet')
  })

  it('有身份桌面 → PC 三栏 /pc（触屏笔记本不误判成平板）', () => {
    expect(resolveLanding(true, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('/pc')
    expect(resolveLanding(true, 'Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('/pc')
    expect(resolveLanding(true, '')).toBe('/pc')
  })
})
