// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { ROUTE_SPECS, ROUTE_TITLES, routes, resolveLanding, resolveEntry } from '../router'
import router from '../router'

// 路由契约测试。
// 老板 2026-12-12 定案：欢迎页、锁屏三兄弟（lock/unlock/logout）、identity-scan、
// me-phrase-reveal 全部废除；加好友汇聚页改成直接落 NC号页。
// 老板 2026-12-15 定案：4 条占位死路由再废除（identity-restore / add-friend-search /
// add-friend-send / add-friend-pending），只留 group-leave 一条 redirect 兜底。
// 68 − 4 = 64 条 + #1044 发现页拆分 circle-feed = 65 条；名字与路径不能重，兼容重定向不挤进契约里。
describe('路由总表 · 65 条契约', () => {
  it('恰好 65 条（64 + #1044 circle-feed）', () => {
    expect(ROUTE_SPECS.length).toBe(65)
  })

  it('废除路由确实不存在（welcome/lock/unlock/logout/identity-scan/me-phrase-reveal）', () => {
    const names = new Set(ROUTE_SPECS.map(s => s.name))
    for (const dead of ['welcome', 'lock', 'unlock', 'logout', 'identity-scan', 'me-phrase-reveal']) {
      expect(names.has(dead), `${dead} 应已废除`).toBe(false)
    }
    const paths = new Set(ROUTE_SPECS.map(s => s.path))
    for (const deadPath of ['/welcome', '/lock', '/unlock', '/logout', '/identity/scan', '/me/phrase/reveal']) {
      expect(paths.has(deadPath), `${deadPath} 应已废除`).toBe(false)
    }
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

  it('身份码只留一条：/me/phrase 直接显示，reveal 门禁已废除', () => {
    expect(byName('me-phrase').path).toBe('/me/phrase')
    expect(byName('me-phrase').component).toBeTruthy()
  })

  it('加好友两条正路：NC号页（唯一汇聚落点）+ 面对面扫码', () => {
    expect(byName('add-friend-no').path).toBe('/add-friend/no')
    expect(byName('add-friend-no').component).toBeTruthy()
    expect(byName('add-friend-scan').path).toBe('/add-friend/scan')
    // 汇聚页 /add-friend 只作重定向，不再有自己的组件
    expect(byName('add-friend').redirectTo).toBe('/add-friend/no')
  })

  it('clear-data 是唯一带 danger 标记的路由（唯一删数据入口）', () => {
    const danger = ROUTE_SPECS.filter(s => s.meta?.danger)
    expect(danger.map(s => s.name)).toEqual(['clear-data'])
    expect(byName('clear-data').path).toBe('/settings/clear-data')
  })

  it('主壳路由带 tab 的只有 messages / contacts / circle / me', () => {
    const tabs = ROUTE_SPECS.filter(s => s.meta?.tab).map(s => s.name).sort()
    expect(tabs).toEqual(['circle', 'contacts', 'me', 'messages'])
  })
  it('#1044 发现页拆分：/circle 是发现入口列表，/circle/feed 才是圈子动态页', () => {
    expect(byName('circle').path).toBe('/circle')
    expect(byName('circle-feed').path).toBe('/circle/feed')
    expect(byName('circle-feed').component).toBeTruthy()
    expect(ROUTE_TITLES.circle).toBe('发现')
    expect(ROUTE_TITLES['circle-feed']).toBe('圈子')
  })

  it('字体大小 7 档页已注册（font-page 成员交付）', () => {
    const s = byName('settings-font')
    expect(s.path).toBe('/settings/font')
    expect(s.component).toBeTruthy()
    expect(ROUTE_TITLES['settings-font']).toBeTruthy()
  })
})

describe('实际注册的路由表', () => {
  it('兼容重定向不占契约条数，但确实注册了兜底', () => {
    // 55 条 + 5 条 PC/平板整页路由 + 兼容重定向（/、/claim、/pair、/grant、通配）
    expect(routes.length).toBeGreaterThanOrEqual(66)
    expect(routes.length).toBeLessThanOrEqual(66 + 8 + 5)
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

  it('唯一 pending（group-leave）的兜底落点指向真实已注册路由（不留隐形白屏）', () => {
    const registeredPaths = new Set(routes.map(r => String(r.path)))
    const pending = ROUTE_SPECS.filter(s => s.pending)
    expect(pending).toHaveLength(1)
    expect(pending.map(s => s.name)).toEqual(['group-leave'])
    for (const s of pending) {
      expect(typeof s.redirectTo, `${s.name} 必须有兜底落点`).toBeTruthy()
      if (typeof s.redirectTo === 'string') {
        // 静态 redirect 目标必须精确命中已注册 path
        expect(registeredPaths.has(s.redirectTo), `${s.name} → ${s.redirectTo} 不存在`).toBe(true)
      }
    }
    expect(registeredPaths.has('/group/:gid')).toBe(true)
  })

  it('4 条废弃占位死路由确实不存在（identity-restore / add-friend/search|send|pending）', () => {
    const names = new Set(ROUTE_SPECS.map(s => s.name))
    for (const dead of ['identity-restore', 'add-friend-search', 'add-friend-send', 'add-friend-pending']) {
      expect(names.has(dead), `${dead} 应已废除`).toBe(false)
    }
    const paths = new Set(ROUTE_SPECS.map(s => s.path))
    for (const deadPath of ['/identity/restore', '/add-friend/search', '/add-friend/send', '/add-friend/pending']) {
      expect(paths.has(deadPath), `${deadPath} 应已废除`).toBe(false)
    }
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

  it('55 条 spec 的标题表全覆盖，没有一条掉到兜底', () => {
    for (const s of ROUTE_SPECS) {
      expect(ROUTE_TITLES[s.name], s.name).toBeTruthy()
    }
  })
})

describe('锁屏已废除 · 死路由全部落地到身份入口', () => {
  it('router 上没有锁守卫行为：无 sessionStorage 标记也能进所有主壳路由', async () => {
    await router.push('/messages').catch(() => {})
    expect(String(router.currentRoute.value.name)).toBe('messages')
  })

  it('访问 /lock /unlock /logout /welcome 一律落到身份入口，不留空白页', async () => {
    for (const dead of ['/lock', '/unlock', '/logout', '/welcome']) {
      await router.replace(dead).catch(() => {})
      await router.push(dead).catch(() => { /* 重定向/中止都算落地 */ })
      const name = String(router.currentRoute.value.name || '')
      // 无身份：PC/平板先落 /install（安装/登录选择页），手机落 /identity；绝不残留锁屏
      expect(['install', 'add-device', 'identity', 'pc-main', 'tablet-chat', 'messages']).toContain(name)
    }
  }, 20000)
})

describe('首启落地分家 · 老板 2026-12-12 定案', () => {
  it('无身份：手机/PC 浏览器 → /install；手机独立窗口 → /identity；平板 → /add-device（resolveEntry 再转 /install?mode=desktop）', () => {
    expect(resolveLanding(false, '')).toBe('/install')
    expect(resolveLanding(false, 'Mozilla/5.0 (iPhone)')).toBe('/install')
    expect(resolveLanding(false, 'Mozilla/5.0 (iPhone)', false, true)).toBe('/identity')
    // 2026-12-14 晚 老板要求：PC 删掉 PWA 后打开站点 → 先进安装引导页（/install），不给接入页
    expect(resolveLanding(false, 'Mozilla/5.0 (Windows NT 10.0)')).toBe('/install')
    expect(resolveEntry(false, 'Mozilla/5.0 (Windows NT 10.0)', false, false)).toBe('/install?mode=desktop&guide=1')
    expect(resolveEntry(false, 'Mozilla/5.0 (Windows NT 10.0)', false, true)).toBe('/add-device?role=new')
    expect(resolveLanding(false, 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('/add-device')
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
