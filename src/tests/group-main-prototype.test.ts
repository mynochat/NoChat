import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('群聊主态设计稿对齐', () => {
  it('顶部有群名/加密副标题，三点打开八宫格群聊设置', () => {
    const s = readFileSync('src/views/GroupView.vue', 'utf8')
    expect(s).toContain('nc-header--group')
    expect(s).toContain('g-head__name')
    expect(s).toContain("t('about.e2ee')")
    expect(s).toContain('g-sheet__grid')
    for (const act of ["go('notice')", "go('nickname')", 'toggleMute', 'togglePin', "go('members')", 'showInvite=true', "go('qr')", 'leave()']) {
      expect(s, act).toContain(act)
    }
  })
})
