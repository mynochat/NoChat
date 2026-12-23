// @vitest-environment jsdom
// 0.8.23：navigator.serviceWorker.ready 在没有活跃 SW 的窗口（Electron/隐私模式/注册失败）会永远 pending。
// 必须带超时，否则 store.init() → refresh() → isPushEnabled() 会卡死“扫码登录后正在同步”。
import { describe, it, expect, afterEach, vi } from 'vitest'
import { swRegistrationReady } from '../core/push'

function setSW(value: unknown) {
  Object.defineProperty(navigator, 'serviceWorker', { value, configurable: true })
}

afterEach(() => {
  vi.restoreAllMocks()
  try { delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker } catch { /* noop */ }
})

describe('swRegistrationReady 超时兜底', () => {
  it('ready 永远 pending 且 getRegistration 为空 → 在超时内返回 null（不挂死）', async () => {
    setSW({ ready: new Promise(() => {}), getRegistration: async () => undefined })
    const t0 = Date.now()
    const reg = await swRegistrationReady(60)
    expect(reg).toBeNull()
    expect(Date.now() - t0).toBeLessThan(1500)
  })

  it('ready 正常 resolve → 直接返回注册对象', async () => {
    const fake = { scope: '/', pushManager: {} } as unknown as ServiceWorkerRegistration
    setSW({ ready: Promise.resolve(fake), getRegistration: async () => fake })
    await expect(swRegistrationReady(200)).resolves.toBe(fake)
  })

  it('ready 挂住但 getRegistration 有值 → 超时后回退到 getRegistration()', async () => {
    const fake = { scope: '/fallback' } as unknown as ServiceWorkerRegistration
    setSW({ ready: new Promise(() => {}), getRegistration: async () => fake })
    await expect(swRegistrationReady(60)).resolves.toBe(fake)
  })

  it('没有 serviceWorker API → 直接 null', async () => {
    setSW(undefined)
    await expect(swRegistrationReady(60)).resolves.toBeNull()
  })
})
