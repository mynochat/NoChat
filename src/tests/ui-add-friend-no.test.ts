// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n } from '../i18n'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me-pub', SELF_CONV: 'self', contactList: [], groupList: [],
    refresh: vi.fn(async () => {}), sendFriendRequest: vi.fn(async () => ({ pubkey: 'p1' })),
  })
}))
import AddFriendNoView from '../views/AddFriendNoView.vue'

describe('AddFriendNoView 模板整洁（V080-m-02）', () => {
  it('渲染文本不残留源码注释片段 --> / .btn-solid', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/add-friend/no', component: AddFriendNoView }, { path: '/:p(.*)*', component: { template: '<div/>' } }] })
    await router.push('/add-friend/no')
    await router.isReady()
    const w = mount(AddFriendNoView, { global: { plugins: [router, i18n] } })
    const text = w.text()
    expect(text).not.toContain('-->')
    expect(text).not.toContain('.btn-solid')
    expect(text).not.toContain('.nc-input')
    w.unmount()
  })
})
