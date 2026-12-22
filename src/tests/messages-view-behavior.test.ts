// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(async () => {}),
  createGroup: vi.fn(async () => 'g-new'),
  listMessages: vi.fn(async (id: string) => [] as any[]),
  delMessagesByConv: vi.fn(async () => {}),
  listMissedCalls: vi.fn(async () => []),
  listConversationPrefs: vi.fn(async () => ({})),
  setConversationPref: vi.fn(async () => {}),
}))

vi.mock('../stores/app', () => {
  const { ref } = require('vue')
  return {
    useAppStore: () => ({
      myPub: 'me',
      SELF_CONV: 'self',
      contactList: [
        { pubkey: 'c1', remark: '', profile: { displayName: '李舟', avatar: '' } },
        { pubkey: 'c2', remark: '', profile: { displayName: '陈默', avatar: '' } },
      ],
      groupList: [{ id: 'g1', name: '周末爬山', members: [{ pubkey: 'me' }, { pubkey: 'c1' }, { pubkey: 'c2' }] }],
      unreadRequests: 2,
      unread: { c1: 3 } as Record<string, number>,
      activeConv: '',
      messages: [] as any[],
      refresh: mocks.refresh,
      createGroup: mocks.createGroup,
    }),
  }
})
vi.mock('../core/device', () => ({ deviceType: () => 'phone' }))
vi.mock('../core/relay', () => ({ relay: { getStatus: () => 'connected' } }))
vi.mock('../core/call', () => ({ listMissedCalls: mocks.listMissedCalls, clearMissedCall: vi.fn(async () => {}) }))
vi.mock('../core/db', () => ({
  listMessages: mocks.listMessages,
  delMessagesByConv: mocks.delMessagesByConv,
}))
vi.mock('../core/conversation-prefs', () => ({
  listConversationPrefs: mocks.listConversationPrefs,
  setConversationPref: mocks.setConversationPref,
}))
vi.mock('../core/privacy-prefs', () => ({ readPrivacyPrefs: () => ({ preview: true }), PRIVACY_PREFS_EVENT: 'nc-privacy-prefs' }))
vi.mock('../core/context-menu', () => ({ placeContextMenu: (x: any) => ({ x: x.x, y: x.y }) }))

import MessagesView from '../views/MessagesView.vue'

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/messages', component: MessagesView },
      { path: '/chat/:id', component: { template: '<div/>' } },
      { path: '/group/:id', component: { template: '<div/>' } },
      { path: '/requests', component: { template: '<div/>' } },
      { path: '/add-friend/no', component: { template: '<div/>' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/messages')
  await router.isReady()
  const w = mount(MessagesView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  mocks.listMessages.mockResolvedValue([])
  mocks.listConversationPrefs.mockResolvedValue({})
})

describe('消息列表页（FigCraft NC-001）行为', () => {
  it('顶栏标题 NoChat，搜索框常驻，不等点击就能输入', async () => {
    const { w } = await mountPage()
    expect(w.find('.nc-header__title').text()).toBe('NoChat')
    const input = w.find('.nc-search input')
    expect(input.exists()).toBe(true)
    expect(input.attributes('placeholder')).toBe('搜索联系人、群或聊天内容')
    w.unmount()
  })

  it('「发给自己」和「新的朋友」两行入口：文案、角标、真实跳转', async () => {
    const { w, router } = await mountPage()
    const rows = w.findAll('.nc-quick-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('发给自己')
    expect(rows[0].text()).toContain('发给自己的消息 · 文件 · 图片')
    expect(rows[1].text()).toContain('新的朋友')
    expect(rows[1].text()).toContain('有人想加你，去看看')
    expect(rows[1].find('.nc-badge').text()).toBe('2')

    await rows[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/requests')

    const again = await mountPage()
    await again.w.findAll('.nc-quick-row')[0].trigger('click')
    await flushPromises()
    expect(again.router.currentRoute.value.path).toBe('/chat/self')
    again.w.unmount()
    w.unmount()
  })

  it('单聊/群聊分组：联系人跳 /chat/:pubkey，群跳 /group/:id，行尾有箭头', async () => {
    const { w, router } = await mountPage()
    const titles = w.findAll('.nc-section-title').map(x => x.text())
    expect(titles).toContain('单聊')
    expect(titles).toContain('群聊')

    const contactRow = w.findAll('.nc-list-item').find(x => x.text().includes('李舟'))
    expect(contactRow).toBeTruthy()
    expect(contactRow!.find('.nc-badge').text()).toBe('3')
    expect(contactRow!.find('.nc-row-chev').exists()).toBe(true)
    await contactRow!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/chat/c1')

    const again = await mountPage()
    const groupRow = again.w.findAll('.nc-list-item').find(x => x.text().includes('周末爬山'))
    expect(groupRow!.text()).toContain('3 人')
    await groupRow!.trigger('click')
    await flushPromises()
    expect(again.router.currentRoute.value.path).toBe('/group/g1')
    again.w.unmount()
    w.unmount()
  })

  it('搜索框输入立刻过滤：只剩匹配联系人，快捷行隐藏；无结果给空态', async () => {
    const { w } = await mountPage()
    await w.find('.nc-search input').setValue('李')
    await flushPromises()
    expect(w.findAll('.nc-quick-row')).toHaveLength(0)
    const names = w.findAll('.nc-list-item').map(x => x.text())
    expect(names.some(t => t.includes('李舟'))).toBe(true)
    expect(names.some(t => t.includes('陈默'))).toBe(false)

    await w.find('.nc-search input').setValue('不存在的人')
    await flushPromises()
    expect(w.find('.nc-empty-state').exists()).toBe(true)
    w.unmount()
  })
})
