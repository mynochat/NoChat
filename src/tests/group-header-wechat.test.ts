import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('微信群聊头部手感', () => {
  it('群聊右上角只有三个点，点开群成员与群信息，不放通话图标和悬浮按钮', () => {
    const s = readFileSync('src/views/GroupView.vue', 'utf8')
    expect(s).toContain('<NcIcon name="more-horizontal" :size="22" />')
    expect(s).toContain('@click="showManage = true"')
    expect(s).not.toContain('g-entries-fab')
    expect(s).not.toMatch(/nc-header__actions[\s\S]*?name="video"/)
    expect(s).not.toMatch(/nc-header__actions[\s\S]*?name="phone"/)
  })
})
