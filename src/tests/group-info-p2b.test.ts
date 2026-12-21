import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('P2-B 群详情 · 九宫格与公告置顶', () => {
  const v = read('src/views/GroupInfoView.vue')

  it('成员区改为 3 列九宫格，前 8 位 + 添加入口', () => {
    expect(v).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
    expect(v).toContain('visibleMembers')
    expect(v).toContain('members.value.slice(0, 8)')
    expect(v).toContain("go('invite')")
  })

  it('有群公告时在页面顶部显示提示并可点进详情', () => {
    expect(v).toContain('announcement')
    expect(v).toContain('g-notice-banner')
    expect(v).toContain("go('notice')")
    expect(v).toContain('v-if="announcement"')
  })

  it('超过 8 位成员提供查看全部入口', () => {
    expect(v).toContain('memberCount > 8')
    expect(v).toContain('/group/${gid}/members')
  })
})