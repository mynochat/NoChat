import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')
const css = read('src/styles/theme.css')
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
const app = read('src/App.vue')

describe('P2-A 设计 token 与深色校准', () => {
  it('radius / spacing / color / shadow / motion token 齐全', () => {
    for (const token of [
      '--radius-xs', '--radius-sm', '--radius-md', '--radius-lg', '--radius-pill',
      '--radius-control', '--radius-card', '--radius-sheet',
      '--space-1', '--space-4', '--space-8',
      '--primary', '--surface', '--border', '--text',
      '--shadow-none', '--duration-fast', '--duration-normal', '--ease-out',
      '--z-toast', '--z-sheet', '--skeleton-bg', '--skeleton-ink',
    ]) expect(css).toContain(token + ':')
    expect(css).toMatch(/--radius-control: var\(--radius-sm\);/)
    expect(cssNoComments).not.toMatch(/var\(\s*--[\w-]+\s*,[^)]*\)/)
  })

  it('深色气泡复用语义 token，去掉硬编码渐变与投影', () => {
    expect(css).not.toContain('linear-gradient')
    expect(css).not.toMatch(/box-shadow:\s*0/)
    expect(css).toContain('html[data-theme="dark"] .nc-bubble { background: var(--bubble-other)')
    expect(css).toContain('html[data-theme="dark"] .nc-msg--self .nc-bubble { background: var(--bubble-self)')
  })

  it('低版本 iPhone 身份/安装入口固定浅色', () => {
    expect(app).toContain('LEGACY_IOS_MAJOR = 16')
    expect(app).toContain("LIGHT_ENTRY_PATHS = ['/identity', '/install', '/add-device', '/recovery']")
    expect(app).toContain("dataset.ncForceLight = force ? 'true' : 'false'")
    expect(app).toContain("path.startsWith(p + '/')")
    expect(css).toContain(':root[data-nc-force-light="true"]')
    expect(css).toContain('color-scheme: light;')
  })

  it('启动壳保持首帧可见且无渐变', () => {
    expect(app).toContain('v-if="booting" class="nc-boot-app"')
    expect(app).toContain('background: var(--primary)')
    expect(app).not.toContain('linear-gradient')
  })
})
