// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { i18n, setLocale } from '../i18n'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    contactList: [{ pubkey: 'p1', remark: '', addedAt: 1, profile: { pubkey: 'p1', xpub: 'x', displayName: '张三', bio: '个性签名' } as any }],
    refresh: vi.fn(async () => {}),
    mutualOf: vi.fn(async () => []),
    setRemark: vi.fn(async () => {}),
    removeFriend: vi.fn(async () => {}),
  })
}))
import FriendProfileView from '../views/FriendProfileView.vue'

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/contacts/:pub', component: FriendProfileView },
      { path: '/call/:convId', component: { template: '<div/>' } },
      { path: '/:p(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/contacts/p1')
  await router.isReady()
  const w = mount(FriendProfileView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

describe('好友资料 · 微信式信息层级', () => {
  beforeEach(() => {
    localStorage.clear()
    setLocale('zh-CN')
    localStorage.setItem('nochat-nc-map', JSON.stringify({ p1: 'NC123456' }))
    localStorage.setItem('nochat-contact-tags', JSON.stringify({ p1: ['同事'] }))
    localStorage.setItem('nochat-contact-extra', JSON.stringify({ p1: { area: '北京', momentsCount: 3, videoCount: 2 } }))
  })

  it("显示头像昵称、NC号、地区、备注标签、朋友圈/视频号入口和介绍", async () => {
    const { w } = await mountPage()
    const text = w.text()
    expect(text).toContain('张三')
    expect(text).toContain('NC号：NC123456')
    expect(text).toContain('地区')
    expect(text).toContain('北京')
    expect(text).toContain('同事')
    expect(text).toContain('朋友圈')
    expect(text).toContain('视频号')
    expect(text).toContain('介绍')
    expect(w.findAll('.nc-fp__action').length).toBe(3)
    w.unmount()
  })

  it("无地区/朋友圈/视频号数据时隐藏对应入口", async () => {
    localStorage.setItem('nochat-contact-extra', JSON.stringify({}))
    localStorage.setItem('nochat-contact-tags', JSON.stringify({}))
    const { w } = await mountPage()
    const text = w.text()
    expect(text).not.toContain('地区')
    expect(text).not.toContain('朋友圈')
    expect(text).not.toContain('视频号')
    w.unmount()
  })

  it("发消息/语音/视频三个入口真实跳转", async () => {
    const { w, router } = await mountPage()
    await w.findAll('.nc-fp__action')[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/call/p1')
    expect(router.currentRoute.value.query.video).toBeUndefined()
    const again = await mountPage()
    await again.w.findAll('.nc-fp__action')[2].trigger('click')
    await flushPromises()
    expect(again.router.currentRoute.value.path).toBe('/call/p1')
    expect(again.router.currentRoute.value.query.video).toBe('1')
    w.unmount(); again.w.unmount()
  })

  it("新增标签写入本机标签表", async () => {
    const { w } = await mountPage()
    await w.find('.nc-fp__tag-input').setValue('好友')
    await w.find('.nc-fp__tag-add').trigger('click')
    expect(w.text()).toContain('好友')
    const saved = JSON.parse(localStorage.getItem('nochat-contact-tags') || '{}')
    expect(saved.p1).toContain('好友')
    w.unmount()
  })
})
