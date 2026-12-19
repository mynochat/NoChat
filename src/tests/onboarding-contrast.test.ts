import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read=(p:string)=>readFileSync(p,'utf8')

describe('低版本 iPhone 身份入口对比度', () => {
  it('身份入口固定浅色且次按钮文字不随深色主题变白', () => {
    const s=read('src/views/IdentityView.vue')
    expect(s).toContain('color-scheme: light')
    expect(s).toContain('--text: #111318')
    expect(s).toContain('background: #ededed; color: #111318')
    expect(s).toContain('-webkit-appearance: none')
  })
  it('安装入口固定浅色且链接按钮文字可见', () => {
    const s=read('src/views/InstallView.vue')
    expect(s).toContain('color-scheme: light')
    expect(s).toContain('.install__link { background: none;')
    expect(s).toContain('color: #2f6fed')
    expect(s).toContain('.install__main--done { background: #ededed; color: #111318; }')
  })
})
