// @vitest-environment jsdom
// FriendScanView ?code= 转交入口：AddDeviceView 扫到好友码会带 code= 跳过来，
// 统一扫码器要处理一次并走现有 add / NC 短码 / 登录码分流。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

const mocks = vi.hoisted(() => ({
  sendFriendRequest: vi.fn(async () => ({ pubkey: 'p1', displayName: '李舟' })),
  addByNCNumber: vi.fn(async () => ({ pubkey: 'p2', displayName: '王悦' })),
  refresh: vi.fn(async () => {}),
}))

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me',
    contactList: [],
    groupList: [],
    refresh: mocks.refresh,
    sendFriendRequest: mocks.sendFriendRequest,
    addByNCNumber: mocks.addByNCNumber,
    meetStatus: { badge: { total: 0, hellos: 0, chats: 0 } },
    meetProfile: vi.fn(async () => null),
  }),
}))
vi.mock('../core/device', () => ({ deviceType: () => 'phone' }))

import FriendScanView from '../views/FriendScanView.vue'

async function mountAt(query: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-friend/scan', component: FriendScanView },
      { path: '/add-device', component: { template: '<div/>' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push({ path: '/add-friend/scan', query })
  await router.isReady()
  const w = mount(FriendScanView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
})

describe('扫一扫外部转交入口（?code=）', () => {
  it('好友名片 ?add= 链接 → 真实调用 sendFriendRequest，并清掉 code 参数', async () => {
    // 构造最小可过 isCardShape 的名片 JSON（p.pubkey + p.xpub）
    const card = JSON.stringify({ p: { pubkey: 'peer1', xpub: 'x'.repeat(66), displayName: '李舟' } })
    const url = 'https://mynochat.github.io/NoChat/?add=' + encodeURIComponent(btoa(unescape(encodeURIComponent(card))))
    const { w, router } = await mountAt({ code: url })
    await flushPromises()
    expect(mocks.sendFriendRequest).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.query.code).toBeUndefined()
    w.unmount()
  })

  it('NC 短码 ?n= → 真实调用 addByNCNumber', async () => {
    const { w } = await mountAt({ code: 'https://mynochat.github.io/NoChat/?n=XIAOWANG' })
    await flushPromises()
    expect(mocks.addByNCNumber).toHaveBeenCalledWith('XIAOWANG')
    w.unmount()
  })

  it('设备登录码 → 跳 /add-device 批准页（s&x 保留）', async () => {
    const s = 'a'.repeat(32)
    const x = 'x'.repeat(24)
    const { w, router } = await mountAt({ code: `https://mynochat.github.io/NoChat/#/add-device?s=${s}&x=${x}` })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/add-device')
    expect(String(router.currentRoute.value.query.s)).toBe(s)
    expect(String(router.currentRoute.value.query.x)).toBe(x)
    w.unmount()
  })
})
