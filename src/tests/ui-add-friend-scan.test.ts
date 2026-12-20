// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n } from '../i18n'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me-pub', SELF_CONV: 'self', contactList: [], groupList: [],
    refresh: vi.fn(async () => {}), sendFriendRequest: vi.fn(async () => ({ pubkey: 'p1' })),
  })
}))
import AddFriendNoView from '../views/AddFriendNoView.vue'

const ScanStub = { template: '<div class="scan-stub" />' }

function setUA(ua: string) {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true })
}

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-friend/no', component: AddFriendNoView },
      { path: '/add-friend/scan', component: ScanStub },
      { path: '/:p(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/add-friend/no')
  await router.isReady()
  const w = mount(AddFriendNoView, { global: { plugins: [router, i18n] } })
  return { w, router }
}

describe('添加好友页 · 扫一扫入口', () => {
  it('手机端显示扫一扫按钮，点击进入扫码页', async () => {
    setUA('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')
    const { w, router } = await mountPage()
    const btn = w.find('.nc-addno__scan')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toMatch(/扫一扫|Scan/i)
    await btn.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/add-friend/scan')
    w.unmount()
  })

  it('PC/桌面端不显示扫一扫入口', async () => {
    setUA('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36')
    const { w } = await mountPage()
    expect(w.find('.nc-addno__scan').exists()).toBe(false)
    w.unmount()
  })
})