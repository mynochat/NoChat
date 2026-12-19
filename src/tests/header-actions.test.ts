import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read=(p:string)=>readFileSync(p,'utf8')
describe('顶栏操作按钮不重叠', () => {
  it('一级页右侧操作区使用 flex 布局，图标不再全部 absolute', () => {
    const theme=read('src/styles/theme.css')
    expect(theme).toContain('.nc-header--top > .nc-icon-btn { position: absolute; right: 8px; }')
    expect(theme).toContain('.nc-header--top .nc-header__actions .nc-icon-btn { position: static;')
    const contacts=read('src/views/ContactsView.vue')
    expect(contacts).toContain('class="nc-header__actions"')
    expect(contacts).toContain('name="search"')
    expect(contacts).toContain('name="plus"')
  })
})
