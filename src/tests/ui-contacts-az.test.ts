// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { i18n, setLocale } from '../i18n'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    contactList: [
      { pubkey: 'p1', remark: '', addedAt: 1, profile: { pubkey: 'p1', displayName: '张三' } as any },
      { pubkey: 'p2', remark: '', addedAt: 2, profile: { pubkey: 'p2', displayName: '李四' } as any },
      { pubkey: 'p3', remark: '', addedAt: 3, profile: { pubkey: 'p3', displayName: '王五' } as any },
      { pubkey: 'p4', remark: '', addedAt: 4, profile: { pubkey: 'p4', displayName: 'Alice' } as any },
      { pubkey: 'p5', remark: '', addedAt: 5, profile: { pubkey: 'p5', displayName: 'Bob' } as any },
    ],
    groupList: [], unreadRequests: 2, unreadIntros: 1,
    refresh: vi.fn(async () => {}),
    mutualOf: vi.fn(async () => []),
    setRemark: vi.fn(async () => {}),
    removeFriend: vi.fn(async () => {}),
  })
}))
import ContactsView from '../views/ContactsView.vue'

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/contacts', component: ContactsView }, { path: '/:p(.*)*', component: { template: '<div/>' } }],
  })
  await router.push('/contacts')
  await router.isReady()
  const host = document.createElement('div')
  document.body.appendChild(host)
  const w = mount(ContactsView, { attachTo: host, global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

describe('通讯录 · 微信式层级与 A-Z 索引', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
    setLocale('zh-CN')
  })

  it("新的朋友 / 群聊 / 标签按微信顺序排列", async () => {
    const { w } = await mountPage()
    const labels = w.findAll('.nc-cell__label').map(n => n.text())
    expect(labels.indexOf('新的朋友')).toBeGreaterThanOrEqual(0)
    expect(labels.indexOf('新的朋友')).toBeLessThan(labels.indexOf('群聊'))
    expect(labels.indexOf('群聊')).toBeLessThan(labels.indexOf('标签'))
    w.unmount()
  })

  it("中文按拼音首字母分组，右侧字母索引可跳转", async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const { w } = await mountPage()
    const headers = w.findAll('.nc-section-h').map(n => n.text())
    expect(headers).toEqual(['A', 'B', 'L', 'W', 'Z'])
    expect(w.find('.nc-index').exists()).toBe(true)
    const first = w.find('.nc-index button')
    expect(first.text()).toBe('A')
    await first.trigger('click')
    expect(scroll).toHaveBeenCalled()
    w.unmount()
  })

  it("搜索可展开/收起，输入后即时过滤", async () => {
    const { w } = await mountPage()
    expect(w.find('.nc-search').exists()).toBe(false)
    await w.find('.nc-search-toggle').trigger('click')
    await flushPromises()
    expect(w.find('.nc-search').exists()).toBe(true)
    await w.find('.nc-search input').setValue('张')
    expect(w.text()).toContain('张三')
    expect(w.text()).not.toContain('李四')
    await w.find('.nc-search__cancel').trigger('click')
    expect(w.find('.nc-search').exists()).toBe(false)
    w.unmount()
  })

  it("标签行展开后可按标签过滤联系人", async () => {
    localStorage.setItem('nochat-contact-tags', JSON.stringify({ p1: ['同事'], p2: ['同事'] }))
    const { w } = await mountPage()
    const row = w.findAll('.nc-cell').find(n => n.text().includes('标签'))
    expect(row).toBeTruthy()
    await row!.trigger('click')
    expect(w.find('.nc-tag-panel').exists()).toBe(true)
    expect(w.text()).toContain('同事')
    await w.find('.nc-tag-panel__item').trigger('click')
    expect((w.find('.nc-search input').element as HTMLInputElement).value).toBe('同事')
    expect(w.text()).toContain('张三')
    expect(w.text()).toContain('李四')
    w.unmount()
  })
})
