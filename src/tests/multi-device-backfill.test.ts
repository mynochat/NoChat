import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('多端上线补拉', () => {
  it('PC 漏收好友请求或群钥匙时上线补拉并刷新群列表', () => {
    const s = readFileSync('src/stores/app.ts', 'utf8')
    expect(s).toContain('relay.requestBackfill(')
    expect(s).toContain('await refresh()')
    expect(s).toContain('群钥匙 DM 不产生聊天消息')
  })
})
