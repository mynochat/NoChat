import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('任务线 D · PC 微信式三栏', () => {
  it('聊天区高度受窗口约束，输入区不会被消息挤出', () => {
    const s = read('src/views/PCMainView.vue')
    expect(s).toMatch(/\.pc-chat \{[^}]*min-height: 0[^}]*overflow: hidden/)
    expect(s).toContain('.pc-chat__msgs {')
    expect(s).toContain('.pc-chat__tools {')
  })

  it('PC 主界面是 64px 导轨 + 会话列 + 聊天区 + 资料栏', () => {
    const s = read('src/views/PCMainView.vue')
    expect(s).toMatch(/flex: 0 0 64px/)
    expect(s).toContain('class="pc-list"')
    expect(s).toContain('class="pc-chat"')
    expect(s).toContain('class="pc-info"')
    expect(s).toMatch(/\.pc-list \{[\s\S]*?flex: 0 0 clamp/)
    expect(s).toMatch(/\.pc-info \{[\s\S]*?flex: 0 0 clamp/)
  })

  it('PC 导轨只有消息/通讯录/发现/我，设置不单独高亮', () => {
    for (const f of ['PCMainView', 'PCContactsView', 'PCSettingsView']) {
      const s = read(`src/views/${f}.vue`)
      expect(s, f).not.toContain('title="设置"')
      expect(s, f).not.toContain('name="settings"')
      expect(s, f).not.toContain("aria-label=\"设置\"")
      expect(s, f).toContain('title="我"')
      expect(s, f).toContain('railActive(\'me\')')
      expect(s, f).toMatch(/flex: 0 0 64px/)
    }
  })

  it('PC 设置页挂在我下面，旧 /pc/settings 也高亮我', () => {
    const s = read('src/views/PCSettingsView.vue')
    expect(s).toContain('我 · 设置')
    expect(s).toContain('我 / {{ sectionTitle }}')
    expect(s).toContain("p.startsWith('/pc/') ? p.slice(3) : p")
    expect(s).toContain("resolvePane(activePath.value")
  })

  it('共享 PC 导轨不包含独立设置入口', () => {
    const s = read('src/layouts/AppSideNav.vue')
    expect(s).not.toContain("path: '/settings'")
    expect(s).not.toContain('aria-label="设置"')
    expect(s).toContain("key: 'me'")
  })
})
