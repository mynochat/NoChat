import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('任务线 D · 平板两栏微信式分栏', () => {
  const s = read('src/views/TabletChatView.vue')

  it('平板只保留会话列 + 聊天两栏，不再渲染第三栏资料', () => {
    expect(s).toContain('class="tc__list"')
    expect(s).toContain('class="tc__chat"')
    expect(s).not.toContain('class="tc__info"')
    expect(s).toMatch(/width: 248px; flex: 0 0 248px/)
    expect(s).not.toMatch(/min-width: 900px/)
  })

  it('Esc 先关附件预览，再退出聊天回到会话列表', () => {
    expect(s).toContain('function onGlobalKeydown(')
    expect(s).toContain("if (e.key !== 'Escape') return")
    expect(s).toContain('viewer.value = null')
    expect(s).toContain("activeId.value = ''")
    expect(s).toContain("window.addEventListener('keydown', onGlobalKeydown)")
    expect(s).toContain("window.removeEventListener('keydown', onGlobalKeydown)")
    expect(s).toContain('<section v-if="activeId" class="tc__chat">')
    expect(s).toContain('按 Esc 可返回这一步')
  })

  it('Enter 发送、Shift+Enter 换行，组合输入期不误发', () => {
    expect(s).toContain('function onInputKeydown(')
    expect(s).toContain('if (e.shiftKey) return')
    expect(s).toContain('e.keyCode === 229')
    expect(s).toContain('void sendText()')
    expect(s).toContain('@keydown="onInputKeydown"')
  })

  it('设置入口归到「我」，顶栏没有独立设置高亮', () => {
    expect(s).toContain('aria-label="我"')
    expect(s).toContain("router.push('/me')")
    expect(s).not.toContain('aria-label="设置"')
  })
})
