import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { canApplyUpdateSilently, activateWaitingWorker, SW_SKIP_WAITING_MESSAGE } from '../core/pwa-update'

afterEach(() => { vi.unstubAllGlobals() })

function read(p: string): string { return readFileSync(p, 'utf8') }

describe('PWA 静默自动更新', () => {
  it('通话或草稿未发送时不重载，后台可重载', () => {
    const doc = {
      hidden: false,
      visibilityState: 'visible',
      documentElement: { dataset: { nochatCallActive: '1' } },
      activeElement: null,
      querySelectorAll: () => [],
    } as unknown as Document
    expect(canApplyUpdateSilently(doc)).toBe(false)
    ;(doc.documentElement as any).dataset.nochatCallActive = '0'
    expect(canApplyUpdateSilently(doc)).toBe(true)
    const input = { tagName: 'TEXTAREA', value: '未发送内容' } as unknown as HTMLElement
    ;(doc as any).activeElement = input
    expect(canApplyUpdateSilently(doc)).toBe(false)
    ;(doc as any).hidden = true
    expect(canApplyUpdateSilently(doc)).toBe(true)
  })

  it('waiting worker 收到 skip-waiting 消息', () => {
    const post = vi.fn()
    const reg = { waiting: { postMessage: post }, installing: null } as unknown as ServiceWorkerRegistration
    activateWaitingWorker(reg)
    expect(post).toHaveBeenCalledWith(SW_SKIP_WAITING_MESSAGE)
  })

  it('Service Worker 导航短超时回退缓存，避免旧缓存引用已下线 JS', () => {
    const sw = read('src/sw.ts')
    expect(sw).toContain('const instantNavigation = async')
    expect(sw).toContain('NAV_NETWORK_TIMEOUT_MS = 800')
    expect(sw).toContain('Promise.race([network, timeout])')
    expect(sw).toContain('return fallbackIndex({ event } as never)')
  })

  it('version.json 不进预缓存，版本检查绕过旧 SW 缓存', () => {
    const vite = read('vite.config.ts')
    expect(vite).not.toMatch(/'version\.json'\s*,?/)
    const updater = read('src/core/pwa-update.ts')
    expect(updater).toContain('./version.json?nochat-check=')
    expect(updater).toContain("cache: 'no-store'")
  })

  it('入口启用静默更新，桌面壳仍走原生更新', () => {
    const boot = read('src/bootstrap.ts')
    expect(boot).toContain("import { installPwaAutoUpdate } from './core/pwa-update'")
    expect(boot).toContain('void installPwaAutoUpdate()')
    expect(boot).not.toContain('runCacheGuard')
    const sw = read('src/sw.ts')
    expect(sw).toContain("event.data?.type === 'nochat:skip-waiting'")
    expect(read('src/core/update.ts')).toMatch(/nochatDesktop\?\.isDesktop/)
    for (const f of ['src/views/MeView.vue', 'src/views/AboutView.vue']) {
      expect(read(f)).not.toContain('UpgradeFlow')
      expect(read(f)).not.toContain('about.check.action')
    }
  })
})
