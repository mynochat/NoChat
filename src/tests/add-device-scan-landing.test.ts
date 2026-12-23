// @vitest-environment jsdom
// AddDeviceView 扫码落地前置判断（老板 2026-12-22 三条要求）：
//   · 系统相机扫 PC 登录码 → 无身份+未安装 → 自动跳 /install（s&x 保留）；已装 → needApp 引导
//   · AddDeviceView 扫码器扫到好友码 → 交给统一扫一扫页（/add-friend/scan?code=）
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { ref } from 'vue'
import { i18n, setLocale } from '../i18n'

const state = vi.hoisted(() => ({
  identity: undefined as any,
  installed: false,
  onCode: null as null | ((text: string) => void),
}))

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    addDeviceClaim: vi.fn(async () => ({ sessionId: 'a'.repeat(32), xPubHex: 'x'.repeat(64), xSeedHex: 'f'.repeat(64), url: 'https://x/#/add-device?s=' + 'a'.repeat(32) + '&x=' + 'x'.repeat(24) })),
    configureRelay: vi.fn(),
    init: vi.fn(async () => {}),
    startListening: vi.fn(),
    restoreBackup: vi.fn(async () => null),
    myPub: '',
  }),
}))
vi.mock('../core/db', () => ({ getIdentity: vi.fn(async () => state.identity) }))
vi.mock('../core/identity', () => ({ restoreFromPhrase: vi.fn(async () => {}) }))
vi.mock('../core/handoff', () => ({
  prepareHandoff: vi.fn(async () => null),
  waitForHandoffOffer: vi.fn(() => () => {}),
  mergeDeviceList: vi.fn(async () => {}),
}))
vi.mock('../core/device', () => ({ deviceType: () => 'phone' }))
vi.mock('../router', () => ({ isStandaloneShell: () => state.installed }))
vi.mock('../core/qrScan', () => ({
  useQrScanner: (opts: { onCode: (t: string) => void }) => {
    state.onCode = opts.onCode
    return { state: ref('scanning'), start: vi.fn(async () => {}), stop: vi.fn() }
  },
}))

import AddDeviceView from '../views/AddDeviceView.vue'

async function mountAt(path: string, query: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-device', component: AddDeviceView },
      { path: '/add-friend/scan', component: { template: '<div/>' } },
      { path: '/install', component: { template: '<div/>' } },
      { path: '/devices', component: { template: '<div/>' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push({ path, query })
  await router.isReady()
  const w = mount(AddDeviceView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  await new Promise(r => setTimeout(r, 0))
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  state.identity = undefined
  state.installed = false
  state.onCode = null
})

describe('登录码落地（系统相机扫 PC 登录码）', () => {
  it('无身份 + 未安装 → 自动跳 /install，s/x 原样保留', async () => {
    const s = 'a'.repeat(32)
    const x = 'x'.repeat(24)
    const { w, router } = await mountAt('/add-device', { s, x })
    expect(router.currentRoute.value.path).toBe('/install')
    expect(router.currentRoute.value.query.from).toBe('pair')
    expect(router.currentRoute.value.query.s).toBe(s)
    expect(router.currentRoute.value.query.x).toBe(x)
    w.unmount()
  })

  it('无身份 + 已安装（独立窗口没登录）→ 不跳安装页，显示 needApp 引导', async () => {
    state.installed = true
    const { w, router } = await mountAt('/add-device', { s: 'a'.repeat(32), x: 'x'.repeat(24) })
    expect(router.currentRoute.value.path).toBe('/add-device')
    expect(w.text()).toContain('请在 NoChat 里打开')
    w.unmount()
  })

  it('有身份 → 留在本页走批准流程（不跳安装页）', async () => {
    state.identity = { edSeedHex: 'f'.repeat(64), edPubHex: 'p'.repeat(64) }
    const { w, router } = await mountAt('/add-device', { s: 'a'.repeat(32), x: 'x'.repeat(24) })
    expect(router.currentRoute.value.path).toBe('/add-device')
    expect(w.text()).not.toContain('请在 NoChat 里打开')
    w.unmount()
  })
})

describe('AddDeviceView 扫码器也要认好友码', () => {
  it('扫到好友名片链接 → 转交 /add-friend/scan?code=（原文不双重编码）', async () => {
    state.identity = { edSeedHex: 'f'.repeat(64), edPubHex: 'p'.repeat(64) }
    const { w, router } = await mountAt('/add-device')
    expect(state.onCode).toBeTruthy()
    const cardUrl = 'https://mynochat.github.io/NoChat/?n=XIAOWANG'
    state.onCode!(cardUrl)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/add-friend/scan')
    expect(router.currentRoute.value.query.code).toBe(cardUrl)
    w.unmount()
  })
})
