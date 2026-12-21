import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')
const app = read('src/App.vue')
const css = read('src/styles/theme.css')
const empty = read('src/components/NcEmptyState.vue')
const i18n = read('src/i18n/index.ts')
const composable = read('src/i18n/composables/useI18n.ts')
const settings = read('src/views/SettingsView.vue')

describe('P2-A 全局 Toast 与骨架屏', () => {
  it('全局事件统一入口，替换旧消息、同文案 1 秒去重', () => {
    expect(app).toContain("const TOAST_EVENT = 'nochat:toast'")
    expect(app).toContain('window.addEventListener(TOAST_EVENT, onGlobalToast as EventListener)')
    expect(app).toContain('window.removeEventListener(TOAST_EVENT, onGlobalToast as EventListener)')
    expect(app).toContain('<Transition name="nc-toast">')
    expect(app).toContain('role="status" aria-live="polite"')
    expect(app).toContain('duration = 3000')
    expect(app).toContain('now - lastToastAt < 1000')
  })

  it('骨架屏走全局 token 且不使用循环动画', () => {
    expect(css).toContain('.nc-skeleton {')
    expect(css).toContain('animation: nc-skeleton-in var(--duration-normal)')
    expect(css).not.toMatch(/nc-skeleton[^}]*infinite/)
    expect(app).toContain('nc-boot-app__skeleton')
    expect(empty).toContain('loading?: boolean')
    expect(empty).toContain('nc-skeleton__circle')
  })

  it('首次语言跟随系统，用户可在设置页修改', () => {
    expect(i18n).toContain('navigator.languages ?? [navigator.language]')
    expect(i18n).toContain("storage()?.getItem(LOCALE_KEY)")
    expect(i18n).toContain('export function setLocale(next: Locale): void')
    expect(composable).toContain('setLocale: (next) =>')
    expect(settings).toContain("router.push('/settings/language')")
  })
})
