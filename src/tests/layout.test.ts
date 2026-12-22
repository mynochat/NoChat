// @vitest-environment jsdom
// 批次 4 三端布局契约：断点、统一入口、12 个高频族的列表/资料栏归属、壳尺寸红线。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { zhCN } from '../i18n/locales/zh-CN'
import { en } from '../i18n/locales/en'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import AppDetailPane from '../layouts/AppDetailPane.vue'
import PcShell from '../layouts/PcShell.vue'
import TabletShell from '../layouts/TabletShell.vue'
import { resolveEntry } from '../router'
import { LAYOUT_BREAKPOINTS, LAYOUT_FAMILIES, resolveLayout, resolvePane } from '../composables/useLayout'

const read = (p: string) => readFileSync(p, 'utf8')

describe('useLayout · 断点', () => {
  it('断点常量与派工单一致：平板 768 / PC 1024', () => {
    expect(LAYOUT_BREAKPOINTS.tablet).toBe(768)
    expect(LAYOUT_BREAKPOINTS.pc).toBe(1024)
  })

  it('宽度优先：手机 / 平板 / PC', () => {
    expect(resolveLayout(390)).toBe('phone')
    expect(resolveLayout(767)).toBe('phone')
    expect(resolveLayout(768)).toBe('tablet')
    expect(resolveLayout(1023)).toBe('tablet')
    expect(resolveLayout(1024)).toBe('pc')
    expect(resolveLayout(1920)).toBe('pc')
  })

  it('手机 UA 横屏 844 不误判成平板；桌面窄窗 900 用平板壳', () => {
    expect(resolveLayout(844, 'phone')).toBe('phone')
    expect(resolveLayout(900, 'desktop')).toBe('tablet')
    expect(resolveLayout(1200, 'tablet')).toBe('pc')
  })

  it('异常宽度不抛错，落回手机', () => {
    expect(resolveLayout(Number.NaN)).toBe('phone')
    expect(resolveLayout(-1)).toBe('phone')
  })
})

describe('统一入口 · /pc /tablet 只作兼容', () => {
  it('无身份仍按 UA 去创建身份或登录设备', () => {
    expect(resolveEntry(false, 'Mozilla/5.0 (iPhone)')).toBe('/install')
    expect(resolveEntry(false, 'Mozilla/5.0 (iPhone)', false, true)).toBe('/identity')
    expect(resolveEntry(false, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('/install?mode=desktop&guide=1')
    expect(resolveEntry(false, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', false, true)).toBe('/add-device?role=new')
  })

  it('有身份一律进 /messages，由 useLayout 选壳（不再按 UA 落 /pc、/tablet）', () => {
    expect(resolveEntry(true, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('/messages')
    expect(resolveEntry(true, 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('/messages')
    expect(resolveEntry(true, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148')).toBe('/messages')
  })
})

describe('12 个高频族 · 列表列与资料栏归属', () => {
  const cases: Array<[string, string, string, boolean]> = [
    ['01 消息', '/messages', 'messages', true],
    ['02 通讯录', '/contacts', 'contacts', true],
    ['03 聊天', '/chat/peer', 'messages', true],
    ['21 群聊', '/group/g1', 'messages', true],
    ['26 圈子', '/circle', 'circles', true],
    ['27 圈子详情', '/circle/p1', 'circles', true],
    ['11 我', '/me', 'me', true],
    ['12 设置', '/settings', 'me', true],
    ['33 通话', '/call/g1', 'none', false],
    ['44 广场', '/meet', 'meet', true],
    ['46 招呼收件箱', '/meet/hellos', 'meet', true],
    ['37 好友资料', '/contacts/pub1', 'contacts', true],
  ]

  for (const [label, path, list, shell] of cases) {
    it(`${label} → 列表 ${list}${shell ? '，套壳' : ''}`, () => {
      const pane = resolvePane(path)
      expect(pane.list).toBe(list)
      expect(pane.bare).toBe(!shell)
    })
  }

  it('聊天/群聊才开 PC 右侧资料栏（290）', () => {
    expect(resolvePane('/chat/peer').aside).toBe(true)
    expect(resolvePane('/group/g1').aside).toBe(true)
    expect(resolvePane('/messages').aside).toBe(false)
    expect(resolvePane('/me').aside).toBe(false)
    expect(resolvePane('/group/g1/info').aside).toBe(false)
    expect(resolvePane('/chat/peer/detail').aside).toBe(false)
    expect(resolvePane('/group/new').aside).toBe(false)
    expect(resolvePane('/group/new').centered).toBe(true)
  })

  it('列表页本身在主区显示占位；通讯录详情不再算列表页', () => {
    expect(resolvePane('/messages').listRoute).toBe(true)
    expect(resolvePane('/circle').listRoute).toBe(true)
    expect(resolvePane('/contacts').listRoute).toBe(true)
    expect(resolvePane('/contacts', true).listRoute).toBe(false)
    expect(resolvePane('/meet').listRoute).toBe(false)
    expect(resolvePane('/settings').listRoute).toBe(false)
    expect(resolvePane('/chat/peer').listRoute).toBe(false)
  })

  it('我 / 设置居中；通话与视频是裸壳', () => {
    expect(resolvePane('/me').centered).toBe(true)
    expect(resolvePane('/settings').centered).toBe(true)
    expect(resolvePane('/call/peer').bare).toBe(true)
    expect(resolvePane('/v').bare).toBe(true)
    expect(resolvePane('/identity/create').bare).toBe(true)
    expect(resolvePane('/recovery').bare).toBe(true)
    expect(resolvePane('/add-device').bare).toBe(true)
  })
})

describe('壳尺寸红线（设计稿数值）', () => {
  it('PC：标题栏 38 / 导轨 64 / 列表 300 / 资料栏 290', () => {
    const src = read('src/layouts/PcShell.vue')
    expect(src).toMatch(/flex: 0 0 38px/)
    expect(src).toMatch(/flex: 0 0 64px/)
    expect(src).toMatch(/flex: 0 0 300px/)
    expect(src).toMatch(/flex: 0 0 290px/)
  })

  it('平板：顶栏 70 / 列表 248', () => {
    const src = read('src/layouts/TabletShell.vue')
    expect(src).toMatch(/flex: 0 0 70px/)
    expect(src).toMatch(/flex: 0 0 248px/)
  })

  it('新布局文件零阴影零渐变，头像圆角方形', () => {
    for (const f of ['PcShell', 'TabletShell', 'AppSideNav', 'MeNavList', 'MeetNavList', 'AppDetailPane', 'AppMainLayout']) {
      const src = read(`src/layouts/${f}.vue`)
      expect(src.replace(/box-shadow\s*:\s*none/g, ''), f).not.toMatch(/box-shadow\s*:/)
      expect(src, f).not.toMatch(/gradient\(/)
    }
    const aside = read('src/components/ChatAside.vue')
    expect(aside).not.toMatch(/border-radius:\s*50%/)
  })
})

describe('详情区 · 不重复挂载列表', () => {
  const Dummy = { template: '<div class="dummy-view">list</div>' }

  async function mountAt(width: number, path: string) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/messages', component: Dummy },
        { path: '/chat/:convId', component: Dummy },
      ],
    })
    await router.push(path)
    await router.isReady()
    const wrapper = mount(AppDetailPane, { global: { plugins: [router] } })
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('PC /messages：主区只显示占位，列表视图不挂第二遍', async () => {
    const w = await mountAt(1440, '/messages')
    expect(w.findAll('.dummy-view')).toHaveLength(0)
    expect(w.find('.nc-detail-placeholder').exists()).toBe(true)
    w.unmount()
  })

  it('手机 /messages：单栏必须渲染列表视图', async () => {
    const w = await mountAt(390, '/messages')
    expect(w.findAll('.dummy-view')).toHaveLength(1)
    // V080-m-03：手机单栏不得渲染 AppDetailPane 占位（否则通讯录/我/设置等页尾泄漏「选择会话」）
    expect(w.find('.nc-detail-placeholder').exists()).toBe(false)
    w.unmount()
  })

  it('PC /chat/x：详情正常渲染', async () => {
    const w = await mountAt(1440, '/chat/x')
    expect(w.findAll('.dummy-view')).toHaveLength(1)
    w.unmount()
  })

  it('窗口从中栏缩到手机：resize 后补挂详情', async () => {
    const w = await mountAt(1440, '/messages')
    expect(w.findAll('.dummy-view')).toHaveLength(0)
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    window.dispatchEvent(new Event('resize'))
    await w.vm.$nextTick()
    expect(w.findAll('.dummy-view')).toHaveLength(1)
    expect(w.find('.nc-detail-placeholder').exists()).toBe(false)
    w.unmount()
  })
})

describe('壳组件 · 槽位与资料栏', () => {
  it('PcShell 渲染导轨/列表/主区/资料栏四槽', () => {
    const w = mount(PcShell, {
      props: { title: '消息', aside: true },
      slots: {
        rail: '<div class="slot-rail">rail</div>',
        list: '<div class="slot-list">list</div>',
        main: '<div class="slot-main">main</div>',
        aside: '<div class="slot-aside">aside</div>',
      },
    })
    for (const c of ['.nc-pc__rail .slot-rail', '.nc-pc__list .slot-list', '.nc-pc__main .slot-main', '.nc-pc__aside .slot-aside']) {
      expect(w.find(c).exists(), c).toBe(true)
    }
    expect(w.find('.nc-pc__titlebar').text()).toContain('消息')
    w.unmount()
  })

  it('PcShell 非聊天路由不渲染资料栏', () => {
    const w = mount(PcShell, { props: { aside: false }, slots: { main: '<div>main</div>' } })
    expect(w.find('.nc-pc__aside').exists()).toBe(false)
    w.unmount()
  })

  it('TabletShell 渲染顶栏/列表/主区，不出现 PC 导轨', () => {
    const w = mount(TabletShell, {
      props: { title: '聊天' },
      slots: { list: '<div class="slot-list">list</div>', main: '<div class="slot-main">main</div>' },
    })
    expect(w.find('.nc-tab-shell__top').exists()).toBe(true)
    expect(w.find('.nc-tab-shell__list .slot-list').exists()).toBe(true)
    expect(w.find('.nc-tab-shell__main .slot-main').exists()).toBe(true)
    expect(w.find('.nc-pc__rail').exists()).toBe(false)
    w.unmount()
  })
})

describe('50 个 UI 族 · 全部进三端壳', () => {
  it('族表恰好 50 条，编号不重复', () => {
    expect(LAYOUT_FAMILIES).toHaveLength(50)
    const ids = LAYOUT_FAMILIES.map(f => f.id)
    expect(new Set(ids).size).toBe(50)
  })

  it('每一族都有明确归属：裸壳或列表列 + 主区', () => {
    const bareFamilies = new Set(['29', '30', '33', '34', '35'])
    for (const f of LAYOUT_FAMILIES) {
      const path = f.sample.split('?')[0]
      const pane = resolvePane(path, f.sample.includes('?c='))
      if (bareFamilies.has(f.id)) {
        expect(pane.bare, `${f.id} ${f.name} 应裸壳`).toBe(true)
      } else {
        expect(pane.bare, `${f.id} ${f.name} 应进三端壳`).toBe(false)
        expect(pane.list, `${f.id} ${f.name} 列表列`).not.toBe('none')
      }
    }
  })

  it('扫一扫在 PC/平板是裸壳；视频号 7 页也是裸壳', () => {
    expect(resolvePane('/add-friend/scan').bare).toBe(true)
    for (const p of ['/v', '/v/pub1', '/v/pub1/q1']) expect(resolvePane(p).bare).toBe(true)
  })
})

describe('底部导航文案（#973 / 0.8.21 走 i18n）', () => {
  it('手机底部 Tab 为 消息 / 通讯录 / 发现 / 我（词条化，三端一致，发现用指南针图标）', () => {
    const src = readFileSync('src/layouts/AppMainLayout.vue', 'utf8')
    const m = src.match(/const tabs = \[([\s\S]*?)\] as const/)
    expect(m).toBeTruthy()
    for (const s of ["labelKey: 'nav.messages'", "labelKey: 'nav.contacts'", "labelKey: 'nav.discover'", "labelKey: 'nav.me'"]) expect(m![1]).toContain(s)
    expect(m![1]).not.toContain("nav.circle")
    const quick = src.match(/const quickTabs = \[([\s\S]*?)\] as const/)
    expect(quick![1]).toContain("labelKey: 'nav.discover'")
    expect(quick![1]).toContain("icon: 'compass'")
    const rail = readFileSync('src/layouts/AppSideNav.vue', 'utf8')
    expect(rail).toContain("labelKey: 'nav.discover'")
    expect(rail).toContain("icon: 'compass'")
    expect(rail).not.toContain("labelKey: 'nav.circle'")
    // 词条真值：中文 发现；英文 Discover
    expect(zhCN['nav.discover']).toBe('发现')
    expect(en['nav.discover']).toBe('Discover')
  })
})
