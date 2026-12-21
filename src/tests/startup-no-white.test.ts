import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('启动不阻塞白屏', () => {
  it('默认转话站一次性写库，不逐条 putRelay', () => {
    const src = read('src/core/relay-defaults.ts')
    expect(src).toContain('setRelayVault(next)')
    expect(src).not.toContain('putRelay(')
    expect(read('src/core/db.ts')).toContain('export async function setRelayVault')
  })
  it('默认转话站启用不阻塞 store.init', () => {
    const src = read('src/stores/app.ts')
    expect(src).toContain('void ensureDefaultRelaysEnabled()')
    expect(src).not.toContain('await ensureDefaultRelaysEnabled()')
  })
})

describe('P2-A 不回归秒开与 PWA 静默更新', () => {
  const app = read('src/App.vue')
  const vite = read('vite.config.ts')
  const html = read('index.html')

  it('启动壳先渲染，初始化仍有 1200ms 硬超时', () => {
    expect(app).toContain('v-if="booting" class="nc-boot-app"')
    expect(app).toContain('await Promise.race([initPromise, new Promise<void>(resolve => setTimeout(resolve, 1200))])')
    expect(app).toContain('background: var(--primary)')
  })

  it('PWA 静默更新配置未被改动', () => {
    expect(vite).toContain("registerType: 'autoUpdate'")
    expect(vite).toContain('injectRegister: false')
    expect(vite).toContain("strategies: 'injectManifest'")
  })

  it('首帧主题引导脚本仍在样式前', () => {
    expect(html).toContain("localStorage.getItem('nochat-theme')")
    expect(html).toContain('document.documentElement.dataset.theme')
    expect(html.indexOf("localStorage.getItem('nochat-theme')")).toBeLessThan(html.indexOf('<style'))
  })
})
