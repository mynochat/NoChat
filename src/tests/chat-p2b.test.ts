// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  MESSAGE_SUMMARY, formatMessageSummary, formatConversationTime,
  isMentionedMessage, readChatDraft, writeChatDraft, clearChatDraft,
} from '../core/attachment'

const read = (p: string) => readFileSync(p, 'utf8')

describe('P2-B 消息摘要 · 微信口径', () => {
  it('媒体类摘要使用方括号占位', () => {
    expect(formatMessageSummary({ type: 'image' })).toBe(MESSAGE_SUMMARY.image)
    expect(formatMessageSummary({ type: 'voice' })).toBe(MESSAGE_SUMMARY.voice)
    expect(formatMessageSummary({ type: 'file' })).toBe(MESSAGE_SUMMARY.file)
    expect(formatMessageSummary({ type: 'file', media: { fileName: 'a.pdf' } })).toBe('[文件]')
  })

  it('撤回 / @我 / 草稿优先级符合微信列表习惯', () => {
    expect(formatMessageSummary({ type: 'text', plaintext: '原文', recalled: true })).toBe(MESSAGE_SUMMARY.recall)
    expect(formatMessageSummary({ type: 'text', plaintext: '原文', recalled: true }, { mine: true })).toBe(MESSAGE_SUMMARY.recallSelf)
    expect(formatMessageSummary({ type: 'text', plaintext: '你好' }, { mention: true })).toBe(MESSAGE_SUMMARY.mention)
    expect(formatMessageSummary({ type: 'text', plaintext: '你好' }, { draft: '还没发出去' })).toBe('[草稿] 还没发出去')
    expect(formatMessageSummary({ type: 'image' }, { draft: '图片草稿', mention: true })).toBe('[草稿] 图片草稿')
  })

  it('关闭预览时只保留占位，不泄露正文/草稿内容', () => {
    expect(formatMessageSummary({ type: 'text', plaintext: '机密' }, { preview: false })).toBe('[消息]')
    expect(formatMessageSummary({ type: 'image' }, { preview: false })).toBe('[图片]')
    expect(formatMessageSummary(null, { preview: false, draft: '草稿内容' })).toBe('[草稿]')
  })

  it('识别 @我 / @所有人 / 昵称或公钥点名', () => {
    expect(isMentionedMessage({ plaintext: '早上好 @我 看下' })).toBe(true)
    expect(isMentionedMessage({ plaintext: '@所有人 开会' })).toBe(true)
    expect(isMentionedMessage({ plaintext: '@Alice 请确认' }, '', 'Alice')).toBe(true)
    expect(isMentionedMessage({ plaintext: '@abc123 请确认' }, 'abc123')).toBe(true)
    expect(isMentionedMessage({ plaintext: '普通消息' }, '', 'Alice')).toBe(false)
  })
})

describe('P2-B 会话时间 · 全应用统一', () => {
  const now = new Date(2026, 11, 18, 15, 30).getTime()

  it('今天 HH:MM，昨天「昨天」，同年 MM-DD，跨年 YYYY/MM/DD', () => {
    expect(formatConversationTime(new Date(2026, 11, 18, 9, 5).getTime(), now, '昨天')).toBe('09:05')
    expect(formatConversationTime(new Date(2026, 11, 17, 23, 59).getTime(), now, '昨天')).toBe('昨天')
    expect(formatConversationTime(new Date(2026, 10, 3, 8, 1).getTime(), now, '昨天')).toBe('11-03')
    expect(formatConversationTime(new Date(2025, 0, 2, 8, 1).getTime(), now, '昨天')).toBe('2025/01/02')
  })

  it('非法时间返回空串，不显示 Invalid Date', () => {
    expect(formatConversationTime(0, now)).toBe('')
    expect(formatConversationTime(Number.NaN, now)).toBe('')
  })
})

describe('P2-B 草稿 · 会话行与聊天输入框共享', () => {
  beforeEach(() => { localStorage.clear() })

  it('写入 / 读取 / 清空草稿', () => {
    writeChatDraft('conv-1', '未发送的内容')
    expect(readChatDraft('conv-1')).toBe('未发送的内容')
    clearChatDraft('conv-1')
    expect(readChatDraft('conv-1')).toBe('')
  })
})

describe('P2-B 视图接线契约', () => {
  it('消息列表接入摘要/时间/草稿与会话长按菜单', () => {
    const v = read('src/views/MessagesView.vue')
    for (const s of [
      'formatMessageSummary', 'formatConversationTime', 'isMentionedMessage',
      'readChatDraft', 'clearChatDraft', 'onConvTouchStart', 'onConvContextMenu',
      'placeContextMenu(', 'markUnread', 'togglePin', 'confirmDeleteConv',
      'delMessagesByConv', '>标为未读<', '<Teleport to="body">',
    ]) expect(v, s).toContain(s)
  })

  it('聊天页持久化草稿、图片长按进大图并采用微信气泡', () => {
    const v = read('src/views/ChatView.vue')
    for (const s of [
      'readChatDraft(id.value)', 'writeChatDraft(id.value, value)', 'clearChatDraft(id.value)',
      "if (m.type === 'image') { openAttachment(m); return }",
      '@contextmenu.stop.prevent="openAttachment(m)"',
      '#2f6fed', 'border-color: transparent #fff', 'border-color: transparent transparent transparent #2f6fed',
    ]) expect(v, s).toContain(s)
  })

  it('附件查看器支持大图长按保存与文件打开/保存/分享', () => {
    const v = read('src/components/AttachmentViewer.vue')
    for (const s of [
      'startImagePress', '@contextmenu.prevent="onSave"',
      'onOpen()', 'onSave()', 'onShare()',
      'openDataUrl', 'downloadDataUrl', 'shareDataUrl',
    ]) expect(v, s).toContain(s)
  })

  it('聊天详情删除会话同时清本机消息、草稿并隐藏会话', () => {
    const v = read('src/views/ChatDetailView.vue')
    for (const s of ['clearChatDraft(convId.value)', 'hidden: true', 'delMessagesByConv(convId.value)']) {
      expect(v, s).toContain(s)
    }
  })
})