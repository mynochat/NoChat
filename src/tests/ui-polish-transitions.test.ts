import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')
const layout = read('src/layouts/AppMainLayout.vue')
const app = read('src/App.vue')
const css = read('src/styles/theme.css')

describe('P2-A 路由与弹层转场', () => {
  it('iOS 右滑，Android/PC 轻淡入', () => {
    expect(layout).toContain("return isIOS ? 'nc-route-ios' : 'nc-route-fade'")
    expect(layout).toContain('/iPhone|iPad|iPod/i.test(ua)')
    expect(css).toContain('--route-shift: 100%;')
    expect(css).toContain('transform: translate3d(var(--route-shift), 0, 0);')
    expect(css).toContain('.nc-route-fade-enter-active')
  })

  it('弹层底部上滑且不依赖旧 fade 名', () => {
    expect(css).toContain('transform: translate3d(0, var(--sheet-shift), 0);')
    expect(app).toContain('<Transition name="nc-sheet">')
    expect(layout).toContain("return 'nc-sheet'")
    expect(app).not.toContain('nc-call-fade')
  })

  it('三端详情区都接入转场，路由 key 用 fullPath', () => {
    expect(layout.match(/<Transition :name="routeTransitionName" mode="out-in">/g)?.length).toBe(3)
    expect(layout).toContain('const routeKey = computed(() => route.fullPath)')
  })

  it('减弱动效仍瞬时降级', () => {
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('transition-duration: .01ms !important')
  })
})
