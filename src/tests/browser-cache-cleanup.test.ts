import { describe, it, expect, afterEach, vi } from 'vitest'
import { installBrowserCloseCleanup, purgeOnFreshBrowserSession, isStandaloneDisplay } from '../core/cache-guard'

function makeEnv(opts: { standalone?: boolean; cached?: string[] } = {}) {
  const listeners: Record<string, Array<() => void>> = {}
  const store = new Map<string, string>()
  const deleted: string[] = []
  let unregistered = 0
  vi.stubGlobal('window', {
    matchMedia: (q: string) => ({ matches: !!opts.standalone && /standalone|fullscreen/.test(q) }),
    addEventListener: (n: string, fn: () => void) => { (listeners[n] ||= []).push(fn) },
  })
  vi.stubGlobal('navigator', {
    standalone: opts.standalone === true,
    serviceWorker: {
      getRegistrations: async () => [{ unregister: async () => { unregistered++; return true } }],
    },
  })
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    clear: () => store.clear(),
  })
  vi.stubGlobal('caches', {
    keys: async () => opts.cached ?? ['workbox-precache-v2'],
    delete: async (k: string) => { deleted.push(k); return true },
  })
  return { listeners, store, deleted, getUnregistered: () => unregistered }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('浏览器标签页缓存管理（关闭浏览器即清缓存）', () => {
  it('未安装 PWA（非独立窗口）：注册 pagehide / beforeunload，关闭时只清 Cache Storage，保留 SW/Push', async () => {
    const env = makeEnv()
    expect(isStandaloneDisplay()).toBe(false)
    installBrowserCloseCleanup()
    expect(env.listeners.pagehide?.length).toBe(1)
    expect(env.listeners.beforeunload?.length).toBe(1)
    env.listeners.pagehide![0]()
    await new Promise(r => setTimeout(r, 0))
    expect(env.deleted).toEqual(['workbox-precache-v2'])
    expect(env.getUnregistered()).toBe(0)
  })

  it('已安装 PWA（standalone）：不清缓存，保住离线能力', () => {
    const env = makeEnv({ standalone: true })
    expect(isStandaloneDisplay()).toBe(true)
    installBrowserCloseCleanup()
    expect(env.listeners.pagehide).toBeUndefined()
    expect(env.listeners.beforeunload).toBeUndefined()
  })

  it('新开浏览器会话兜底清一次；同一会话内不再重复清', async () => {
    const env = makeEnv()
    await purgeOnFreshBrowserSession()
    expect(env.deleted).toEqual(['workbox-precache-v2'])
    await purgeOnFreshBrowserSession()
    expect(env.deleted).toEqual(['workbox-precache-v2'])
    expect(env.store.get('nochat:browser-session')).toBe('1')
  })
})

