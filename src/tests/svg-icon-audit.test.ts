import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(p, 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (p.endsWith('.vue')) out.push(p.replace(/\\/g, '/'))
  }
  return out
}

describe('全 SVG 图标门禁', () => {
  it('生产 .vue 模板不得残留裸 <svg>（NcIcon.vue 除外）', () => {
    const files = [...walk('src/views'), ...walk('src/layouts'), ...walk('src/components')]
      .filter(f => !f.endsWith('/NcIcon.vue'))
    const bad: string[] = []
    for (const f of files) {
      if (/<svg[\s>]/i.test(read(f))) bad.push(f)
    }
    expect(bad, `仍有裸 SVG：${bad.join(', ')}`).toEqual([])
  })

  it('图标基座统一 24 视框 / currentColor / 1.5 描边', () => {
    const icon = read('src/components/NcIcon.vue')
    expect(icon).toContain('viewBox="0 0 24 24"')
    expect(icon).toContain('stroke="currentColor"')
    expect(icon).toContain('stroke-width="1.5"')
    expect(read('src/styles/theme.css')).not.toContain('.nc-tab--active .nc-tab__icon { fill:')
  })

  it('消息/联系人/通话页不得用 emoji 当图标，也不得用 window.confirm/NcInfoTip', () => {
    const msg = read('src/views/MessagesView.vue')
    expect(msg).not.toContain('📹')
    expect(msg).not.toContain('📞')
    expect(msg).not.toContain('＋')
    for (const f of ['src/views/ChatView.vue', 'src/views/ContactsView.vue', 'src/views/GroupView.vue']) {
      const s = read(f)
      expect(s, f).not.toContain('window.confirm')
      expect(s, f).not.toContain('NcInfoTip')
    }
  })
})
