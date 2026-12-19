import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read=(p:string)=>readFileSync(p,'utf8')

describe('PWA 冷启动门禁', () => {
  it('index.html 与种子页都带主题预置脚本', () => {
    const idx=read('index.html')
    expect(idx).toContain("localStorage.getItem('nochat-theme')")
    expect(idx).toContain('document.documentElement.dataset.theme')
    const seed=read('public/nochat-seed.html')
    expect(seed).toContain("localStorage.getItem('nochat-theme')")
    expect(seed).toContain('document.documentElement.dataset.theme')
  })
  it('SW 导航零等待返回缓存首屏', () => {
    const sw=read('src/sw.ts')
    expect(sw).toContain('const instantNavigation = async')
    expect(sw).toContain('NAV_NETWORK_TIMEOUT_MS = 800')
    expect(sw).toContain('return fallbackIndex({ event } as never)')
  })
  it('SW 在第一帧前注册，不等首包/load 事件', () => {
    const idx=read('index.html')
    expect(idx).toContain('navigator.serviceWorker.register("./sw.js"')
    const boot=read('src/bootstrap.ts')
    expect(boot).toContain('void installPwaAutoUpdate()')
    expect(boot.indexOf('void installPwaAutoUpdate()')).toBeLessThan(boot.indexOf('purgeAfterLoad'))
  })
  it('预缓存只放秒开必需资源，其余静态资源运行时缓存', () => {
    const cfg=read('vite.config.ts')
    expect(cfg).toContain("'assets/index-*.js'")
    expect(cfg).toContain("'assets/bootstrap-*.js'")
    expect(cfg).not.toContain("'**/*.{js,css,html,svg,png,woff2}'")
    const sw=read('src/sw.ts')
    expect(sw).toContain('new CacheFirst')
    expect(sw).toContain("cacheName: 'nochat-runtime'")
  })
  it('启动不等待 runCacheGuard', () => {
    expect(read('src/bootstrap.ts')).not.toContain('runCacheGuard')
  })
})
