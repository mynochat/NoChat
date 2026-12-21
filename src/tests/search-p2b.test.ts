import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('P2-B 搜索结果分组 · 联系人/群/聊天记录/文件', () => {
  const v = read('src/views/SearchView.vue')

  it('保留联系人、群聊、聊天记录三组', () => {
    expect(v).toContain("t('search.contactsGroup'")
    expect(v).toContain("t('search.groupsGroup'")
    expect(v).toContain("t('search.messagesGroup'")
  })

  it('新增文件分组，按文件名匹配并复用统一摘要/时间', () => {
    for (const s of [
      'matchedFiles', "m.type === 'file'", 'm.media?.fileName',
      "t('msg.summary.file')", 'formatMessageSummary', 'formatConversationTime',
    ]) expect(v, s).toContain(s)
  })

  it('空结果判断包含文件分组', () => {
    expect(v).toContain('!matchedFiles.value.length')
  })
})