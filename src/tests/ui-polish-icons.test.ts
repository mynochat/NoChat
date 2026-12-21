import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')
const icon = read('src/components/NcIcon.vue')
const app = read('src/App.vue')
const layout = read('src/layouts/AppMainLayout.vue')
const empty = read('src/components/NcEmptyState.vue')
const css = read('src/styles/theme.css')

describe('P2-A 图标线性风格与全 SVG 基线', () => {
  it('NcIcon 保持 24 网格 / currentColor / 1.5 描边 / 圆角端点', () => {
    expect(icon).toContain('viewBox="0 0 24 24"')
    expect(icon).toContain('fill="none"')
    expect(icon).toContain('stroke="currentColor"')
    expect(icon).toContain('stroke-width="1.5"')
    expect(icon).toContain('stroke-linecap="round"')
    expect(icon).toContain('stroke-linejoin="round"')
    expect(icon).toContain('class="nc-icon"')
    expect(icon).toContain('.nc-icon { display: inline-block;')
  })

  it('本任务改动文件不引入裸 SVG 或图标 fill 覆盖', () => {
    for (const src of [app, layout, empty]) expect(src).not.toMatch(/<svg[\s>]/)
    expect(css).not.toContain('.nc-tab--active .nc-tab__icon { fill:')
  })
})
