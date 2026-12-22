// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

const mocks = vi.hoisted(() => ({
  readLocalPosts: vi.fn(async () => [] as any[]),
  unreadVideoInboxCount: vi.fn(async () => 0),
}))
vi.mock('../core/circle', () => ({ readLocalPosts: mocks.readLocalPosts }))
vi.mock('../core/video-inbox', () => ({ unreadVideoInboxCount: mocks.unreadVideoInboxCount }))

import DiscoverView from '../views/DiscoverView.vue'

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/circle', component: DiscoverView },
      { path: '/circle/feed', component: { template: '<div/>' } },
      { path: '/v', component: { template: '<div/>' } },
      { path: '/add-friend/scan', component: { template: '<div/>' } },
      { path: '/search', component: { template: '<div/>' } },
      { path: '/meet', component: { template: '<div/>' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/circle')
  await router.isReady()
  const w = mount(DiscoverView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  mocks.readLocalPosts.mockResolvedValue([])
  mocks.unreadVideoInboxCount.mockResolvedValue(0)
})

describe('发现页（FigCraft NC-V2-001）行为', () => {
  it('五个入口齐全且顺序正确，每个入口真实跳转到对应页面', async () => {
    const { w, router } = await mountPage()
    expect(w.find('.discover__title').text()).toBe('发现')
    const rows = w.findAll('.discover-row')
    expect(rows.map(r => r.find('.discover-row__label').text())).toEqual([
      '圈子', '视频号', '扫一扫', '搜一搜', '遇见',
    ])
    const targets = ['/circle/feed', '/v', '/add-friend/scan', '/search', '/meet']
    for (const [i, target] of targets.entries()) {
      await rows[i].trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe(target)
      await router.push('/circle')
      await flushPromises()
    }
    w.unmount()
  })

  it('副标题与角标只读本机数据：圈子最新动态、视频号未读互动数、遇见说明', async () => {
    mocks.readLocalPosts.mockResolvedValue([{ q: 'p1', text: '新相机到啦', createdAt: 100, deleted: false }])
    mocks.unreadVideoInboxCount.mockResolvedValue(3)
    const { w } = await mountPage()
    const rows = w.findAll('.discover-row')
    expect(rows[0].find('.discover-row__sub').text()).toBe('新相机到啦')
    expect(rows[0].find('.discover-row__dot').exists()).toBe(true)
    expect(rows[1].find('.discover-row__sub').text()).toBe('3 条新互动')
    expect(rows[1].find('.nc-badge').text()).toBe('3')
    expect(rows[4].find('.discover-row__sub').text()).toBe('认识同城的新朋友')
    w.unmount()
  })

  it('没有本机数据时不显示假数字；英文环境显示英文', async () => {
    const { w } = await mountPage()
    const rows = w.findAll('.discover-row')
    expect(rows[0].find('.discover-row__sub').text()).toBe('好友动态')
    expect(rows[1].find('.nc-badge').exists()).toBe(false)
    expect(rows[1].find('.discover-row__sub').exists()).toBe(false)
    w.unmount()

    setLocale('en')
    const en = await mountPage()
    expect(en.w.find('.discover__title').text()).toBe('Discover')
    expect(en.w.findAll('.discover-row__label').map(r => r.text())).toEqual([
      'Circle', 'Videos', 'Scan', 'Search', 'Meet',
    ])
    en.w.unmount()
  })

  it('右上角搜索按钮跳 /search', async () => {
    const { w, router } = await mountPage()
    await w.find('.discover__search').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/search')
    w.unmount()
  })
})
