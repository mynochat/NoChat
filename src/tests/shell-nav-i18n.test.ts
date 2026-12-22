// @vitest-environment jsdom
// 三端导航壳行为验证（0.8.21 走 i18n + 发现用指南针图标）：
//   手机底栏四项、PC 导轨四项都能按当前语言显示并真实跳转。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me',
    unread: { c1: 2, g1: 3 },
    contactList: [],
    groupList: [],
    refresh: vi.fn(async () => {}),
  }),
}))
vi.mock('../core/db', () => ({ getProfile: vi.fn(async () => null) }))

import AppMainLayout from '../layouts/AppMainLayout.vue'
import AppSideNav from '../layouts/AppSideNav.vue'

const Blank = { template: '<div class="blank-page">blank</div>' }

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/messages', component: Blank, meta: { tab: 'messages' } },
      { path: '/contacts', component: Blank, meta: { tab: 'contacts' } },
      { path: '/circle', component: Blank, meta: { tab: 'circle' } },
      { path: '/me', component: Blank, meta: { tab: 'me' } },
      { path: '/:pathMatch(.*)*', component: Blank },
    ],
  })
}

beforeEach(() => {
  setLocale('zh-CN')
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
})

describe('手机底栏（FigCraft NC-001 / NC-V2-001）', () => {
  it('中文：消息 / 通讯录 / 发现 / 我，点击真实跳转', async () => {
    const router = makeRouter()
    await router.push('/messages')
    await router.isReady()
    const w = mount(AppMainLayout, { global: { plugins: [router, i18n] }, stubs: { AppDetailPane: true } })
    await flushPromises()
    const tabs = w.findAll('.nc-tab')
    const label = (x: any) => x.findAll('span').at(-1)!.text()
    expect(tabs.map(label)).toEqual(['消息', '通讯录', '发现', '我'])
    expect(label(w.find('.nc-tab--active'))).toBe('消息')
    // 底栏 4 项都是 SVG 图标（不走 emoji）
    expect(tabs.every(x => x.find('svg').exists())).toBe(true)

    await tabs[2].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/circle')
    expect(label(w.find('.nc-tab--active'))).toBe('发现')
    // 未读角标挂在「消息」项上
    expect(w.findAll('.nc-tab')[0].find('.nc-badge').text()).toBe('5')
    w.unmount()
  })

  it('英文：Messages / Contacts / Discover / Me（不再残留中文）', async () => {
    setLocale('en')
    const router = makeRouter()
    await router.push('/messages')
    await router.isReady()
    const w = mount(AppMainLayout, { global: { plugins: [router, i18n] }, stubs: { AppDetailPane: true } })
    await flushPromises()
    expect(w.findAll('.nc-tab').map((x: any) => x.findAll('span').at(-1)!.text())).toEqual(['Messages', 'Contacts', 'Discover', 'Me'])
    w.unmount()
  })
})

describe('PC 导轨（FigCraft NC-209）', () => {
  it('四项导航可点、当前项高亮、未读聚合、语言跟随 i18n', async () => {
    const router = makeRouter()
    await router.push('/messages')
    await router.isReady()
    const w = mount(AppSideNav, { global: { plugins: [router, i18n] } })
    await flushPromises()
    const btns = w.findAll('.nc-rail-btn')
    expect(btns).toHaveLength(4)
    expect(btns.map(b => b.attributes('aria-label'))).toEqual(['消息', '通讯录', '发现', '我'])
    expect(w.find('.nc-rail-btn--on').attributes('aria-label')).toBe('消息')
    expect(w.find('.nc-rail-btn__badge').text()).toBe('5')

    await btns[3].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/me')
    expect(w.find('.nc-rail-btn--on').attributes('aria-label')).toBe('我')
    w.unmount()

    setLocale('en')
    const en = mount(AppSideNav, { global: { plugins: [router, i18n] } })
    await flushPromises()
    expect(en.findAll('.nc-rail-btn').map(b => b.attributes('aria-label'))).toEqual(['Messages', 'Contacts', 'Discover', 'Me'])
    en.unmount()
  })
})
