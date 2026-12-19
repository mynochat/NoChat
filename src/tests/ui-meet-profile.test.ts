// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

const state = vi.hoisted(() => ({
  profile: null as any,
  status: { card: { tags: ['爬山'] }, status: 'online' } as any,
  chat: null as any,
  hello: 'none' as 'none' | 'sent' | 'replied',
  relay: 'connected' as string,
  delay: 0,
}))

const forget = vi.fn(async () => {})

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    meetStatus: state.status,
    meetProfile: async () => {
      if (state.delay) await new Promise(r => setTimeout(r, state.delay))
      return state.profile
    },
    meetGetChat: async () => state.chat,
    meetHelloState: async () => state.hello,
    meetForget: forget,
  })
}))
vi.mock('../core/relay', () => ({ relay: { getStatus: () => state.relay } }))

import MeetProfileView from '../views/MeetProfileView.vue'

const baseProfile = {
  v: '1', tempPub: 'u1', xpub: 'x1', alias: '阿青', avatar: '', bio: '周末爬山',
  tags: ['爬山', '咖啡'], area: '浙江省-杭州市-西湖区', ts: Date.now(),
  expiresAt: Date.now() + 18 * 3600_000, sig: '', cachedAt: Date.now(), expired: false,
}

describe('遇见名片详情页（E-G 七态）', () => {
  beforeEach(() => {
    state.profile = { ...baseProfile }
    state.status = { card: { tags: ['爬山'] }, status: 'online' }
    state.chat = null
    state.hello = 'none'
    state.relay = 'connected'
    state.delay = 0
    forget.mockClear()
  })

  async function makeWrapper() {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/meet', component: { template: '<div/>' } },
      { path: '/meet/hellos', component: { template: '<div/>' } },
      { path: '/meet/u/:tempPub', component: MeetProfileView },
      { path: '/hello/:pubkey', component: { template: '<div/>' } },
      { path: '/meet/chat/:id', component: { template: '<div/>' } },
    ] })
    router.push('/meet/u/u1')
    await router.isReady()
    return mount(MeetProfileView, { global: { plugins: [router] } })
  }

  it('正常态：大头像/化名/区域+剩余/一句话/标签/共同兴趣/隐私小字；可打招呼', async () => {
    const w = await makeWrapper()
    await vi.waitFor(() => expect(w.text()).toContain('阿青'), { timeout: 3000 })
    const text = w.text()
    expect(text).toContain('西湖区')
    expect(text).toContain('周末爬山')
    expect(text).toContain('爬山')
    expect(text).toContain('You both like')
    expect(text).toContain('Never see this person')
    expect(text).toContain('Say hello')
    // 字段白名单：不出现 NC、共同好友、在线状态、精确坐标。
    expect(text).not.toContain('NC')
    expect(text).not.toContain('mutual')
    expect(text).not.toContain('online now')
    expect(text).not.toContain('30.2')
  })

  it('已打过招呼：按钮灰、文字变“Hello already sent”', async () => {
    state.hello = 'sent'
    const w = await makeWrapper()
    await vi.waitFor(() => expect(w.text()).toContain('Hello already sent'), { timeout: 3000 })
    const btn = w.find('.nc-meet-profile__footer button')
    expect(btn.attributes('disabled')).toBeDefined()
  })

  it('已有对话：按钮变“Continue chatting”并指向临时对话', async () => {
    state.chat = { tempPub: 'u1', messages: [] }
    state.hello = 'replied'
    const w = await makeWrapper()
    await vi.waitFor(() => expect(w.text()).toContain('Continue chatting'), { timeout: 3000 })
    expect(w.find('.nc-meet-profile__footer button').attributes('disabled')).toBeUndefined()
  })

  it('名片过期：整页只显示“这张名片已经过期了”+返回广场，不显示资料', async () => {
    state.profile = { ...baseProfile, expired: true, expiresAt: Date.now() - 1000 }
    const w = await makeWrapper()
    await vi.waitFor(() => expect(w.text()).toContain('This card has expired'), { timeout: 3000 })
    expect(w.text()).not.toContain('周末爬山')
    expect(w.find('.nc-meet-profile__footer').exists()).toBe(false)
  })

  it('对方下架：显示“对方已经下线了”+返回广场', async () => {
    state.profile = { ...baseProfile, revoked: true }
    const w = await makeWrapper()
    await vi.waitFor(() => expect(w.text()).toContain('This person is offline'), { timeout: 3000 })
    expect(w.find('.nc-meet-profile__footer').exists()).toBe(false)
  })

  it('加载中：先显示骨架屏', async () => {
    state.delay = 200
    const w = await makeWrapper()
    expect(w.find('.nc-meet-profile__skeleton').exists()).toBe(true)
    await vi.waitFor(() => expect(w.text()).toContain('阿青'), { timeout: 3000 })
    expect(w.find('.nc-meet-profile__skeleton').exists()).toBe(false)
  })

  it('断网：顶部浅红条 + 仍显示缓存资料', async () => {
    state.relay = 'offline'
    const w = await makeWrapper()
    await vi.waitFor(() => expect(w.text()).toContain('阿青'), { timeout: 3000 })
    expect(w.find('.nc-meet-profile__net').exists()).toBe(true)
    expect(w.text()).toContain('No network')
  })
})
