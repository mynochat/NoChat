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
  it('启动不等待 runCacheGuard', () => {
    expect(read('src/bootstrap.ts')).not.toContain('runCacheGuard')
  })
})
