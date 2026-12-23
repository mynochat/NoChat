// @vitest-environment jsdom
// 0.8.23 截图逐项修复的行为/契约回归：
//   1) PC 桌面版左上角图标+名称重复 → 隐藏应用内标题栏
//   2) PC 聊天输入栏被消息顶出可视区 → min-height:0 让消息区内部滚动
//   3) 头像变形 → 统一等比裁切 object-fit:cover + aspect-ratio:1
//   4) PC「我」左右重复 → /me 单页平铺时隐藏左侧 MeNavList
//   5) PC/手机消息同步延迟 → 自身消息副本不再全量 refresh；中继重连即补拉
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

vi.mock('../stores/app', () => ({
  useAppStore: () => ({ myPub: 'me', unread: { c1: 2 }, contactList: [], groupList: [] }),
}))

import PcShell from '../layouts/PcShell.vue'
import AppMainLayout from '../layouts/AppMainLayout.vue'
import { i18n, setLocale } from '../i18n'

describe('PC 左上角重复标题与「我」重复（行为）', () => {
  beforeEach(() => {
    setLocale('zh-CN')
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 })
    delete (window as unknown as { nochatDesktop?: unknown }).nochatDesktop
  })

  it('Electron 安装版隐藏应用内标题栏（保留原生标题栏，图标+名称不再重复）', async () => {
    ;(window as unknown as { nochatDesktop?: unknown }).nochatDesktop = { isDesktop: true }
    const w = mount(PcShell, { props: { title: '聊天' }, slots: { rail: '<div/>', list: '<div/>', main: '<div/>' } })
    expect(w.find('.nc-pc__titlebar').exists()).toBe(false)
    expect(w.find('.nc-pc__main').exists()).toBe(true)
    w.unmount()
  })

  it('PWA PC 仍显示应用内标题栏', () => {
    const w = mount(PcShell, { props: { title: '聊天' }, slots: { rail: '<div/>', list: '<div/>', main: '<div/>' } })
    expect(w.find('.nc-pc__titlebar').exists()).toBe(true)
    w.unmount()
  })

  it('PC 打开 /me 时隐藏左侧重复的「我」列表，打开 /messages 恢复列表', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/me', component: { template: '<div class="dummy-me"/>', meta: { tab: 'me' } } },
        { path: '/messages', component: { template: '<div class="dummy-msg"/>', meta: { tab: 'messages' } } },
        { path: '/settings/language', component: { template: '<div/>' } },
        { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
      ],
    })
    await router.push('/me')
    await router.isReady()
    const w = mount(AppMainLayout, {
      global: { plugins: [router, i18n], stubs: { AppDetailPane: true, AppSideNav: true, AppListPane: true } },
    })
    await flushPromises()
    expect(w.find('.nc-pc__list').exists()).toBe(false)
    expect(w.find('.nc-pc__main').exists()).toBe(true)

    await router.push('/messages')
    await flushPromises()
    expect(w.find('.nc-pc__list').exists()).toBe(true)
    w.unmount()
  })
})

describe('布局与同步延迟（契约）', () => {
  it('聊天区与详情区 min-height:0，输入栏固定在底部不被消息挤出', () => {
    const css = read('src/styles/theme.css')
    expect(css).toContain('.nc-shell__detail { flex: 1; min-width: 0; min-height: 0;')
    expect(css).toContain('.nc-compose {\n  flex: none;')
    expect(read('src/layouts/PcShell.vue')).toContain('min-height: 0;')
    expect(read('src/layouts/TabletShell.vue')).toContain('min-height: 0;')
  })

  it('所有头像等比裁切，禁止拉伸变形', () => {
    expect(read('src/styles/theme.css')).toContain('.nc-avatar img { width: 100%; height: 100%; aspect-ratio: 1; object-fit: cover;')
    expect(read('src/layouts/AppSideNav.vue')).toContain('aspect-ratio: 1; object-fit: cover;')
    expect(read('src/components/ChatAside.vue')).toContain('aspect-ratio: 1; object-fit: cover;')
  })

  it('自身消息副本不再每条触发全量 refresh；中继重连立刻补拉', () => {
    const app = read('src/stores/app.ts')
    expect(app).toContain("if (op === 'msg' || op === 'note')")
    expect(app).toContain('relay.onOpen(() => { void pump() })')
    expect(app).toContain('setInterval(pump, 15000)')
  })
})
