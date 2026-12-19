import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('微信式三端导航与层级', () => {
  it('手机底部仅 4 个 tab，二三级页隐藏 tabbar', () => {
    const s = read('src/layouts/AppMainLayout.vue')
    expect(s).toContain("path: '/messages'")
    expect(s).toContain("path: '/contacts'")
    expect(s).toContain("path: '/circle'")
    expect(s).toContain("path: '/me'")
    expect(s).not.toContain("path: '/meet'")
    expect(s).not.toContain("goTab('/settings')")
    expect(s).toContain('!route.meta.tab')
  })

  it('PC 导轨无遇见/独立设置入口，保留未读角标', () => {
    const s = read('src/layouts/AppSideNav.vue')
    expect(s).not.toContain("path: '/meet'")
    expect(s).not.toContain('aria-label="设置"')
    expect(s).toContain('nc-rail-btn__badge')
  })

  it('设置入口唯一：我 → 设置；语言/字体/外观只在设置页', () => {
    const me = read('src/views/MeView.vue')
    expect(me).not.toContain("router.push('/settings/appearance')")
    expect(me).not.toContain("router.push('/settings/language')")
    expect(me).not.toContain('me.p2p.title')
    const set = read('src/views/SettingsView.vue')
    expect(set).toContain("router.push('/settings/language')")
    expect(set).toContain("router.push('/settings/font')")
    expect(set).toContain("router.push('/settings/appearance')")
  })

  it('消息页顶栏有 search + plus，无 FAB', () => {
    const msg = read('src/views/MessagesView.vue')
    expect(msg).toContain('nc-header__actions')
    expect(msg).toContain('name="search"')
    expect(msg).toContain('name="plus"')
    expect(msg).not.toContain('nc-fab')
  })

  it('通讯录页有 A-Z 索引，不保留添加朋友文字 FAB', () => {
    const c = read('src/views/ContactsView.vue')
    expect(c).toContain('name="user-plus"')
    expect(c).not.toContain('class="nc-fab"')
  })
})
