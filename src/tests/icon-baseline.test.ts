import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read=(p:string)=>readFileSync(p,'utf8')
describe('图标基线', () => {
  it('NcIcon 统一 SVG 线性 1.5 描边', () => {
    const s=read('src/components/NcIcon.vue')
    expect(s).toContain('stroke-width="1.5"')
    expect(s).not.toContain('stroke-width="1.6"')
  })
  it('消息页未接来电不再用 emoji 当图标', () => {
    const s=read('src/views/MessagesView.vue')
    expect(s).not.toContain("m.video ? '📹' : '📞'")
    expect(s).toContain(":name=\"m.video ? 'video-missed' : 'phone-missed'\"")
  })
  it('已移除 tab 选中态 SVG fill 覆盖', () => {
    expect(read('src/styles/theme.css')).not.toContain('.nc-tab--active .nc-tab__icon { fill:')
  })
})
