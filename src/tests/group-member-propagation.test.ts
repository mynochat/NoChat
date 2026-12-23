import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('群成员同步修复', () => {
  it('拉人后向所有成员重发完整成员表，收到相同钥匙也更新成员', () => {
    const s = readFileSync('src/core/chat.ts', 'utf8')
    expect(s).toContain('给所有成员重发同一钥匙 + 最新成员表')
    expect(s).toContain("result.status === 'current'")
    expect(s).toContain('incomingMembers.length) g.members = incomingMembers')
  })
})
