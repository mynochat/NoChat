import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import * as db from '../core/db'
import { checkVideoPublish, saveVideoDraft, loadVideoDraft, clearVideoDraft } from '../core/video-publish'
import { addVideoInboxItem, listVideoInbox, unreadVideoInboxCount, markVideoInboxRead, groupVideoInbox } from '../core/video-inbox'

describe('视频号发布校验与草稿（0.8.0 P0）', () => {
  beforeEach(async () => { await db.clearAll() })
  it('文案截 1000、话题≤5×20、标题可空、可见性默认 contacts', () => {
    const r = checkVideoPublish({ caption: 'x'.repeat(1200) + ' #a #b', visibility: 'weird' as never })
    expect(r.ok).toBe(true)
    expect(r.caption.length).toBe(1000)
    expect(r.title).toBe('')
    expect(r.visibility).toBe('contacts') // 非法值回退 contacts（缺省值见下一条）
  })
  it('发布页缺省可见范围=public；非法链接拒绝；三值保留', () => {
    expect(checkVideoPublish({}).visibility).toBe('public')
    expect(checkVideoPublish({ url: 'javascript:alert(1)' }).ok).toBe(false)
    expect(checkVideoPublish({ url: 'https://example.com/a.mp4', visibility: 'public' }).visibility).toBe('public')
    expect(checkVideoPublish({ url: 'https://example.com/a.mp4', visibility: 'self' }).visibility).toBe('self')
  })
  it('草稿保存/恢复/清除', async () => {
    await saveVideoDraft({ caption: '文案 #爬山', title: '', visibility: 'public', failed: true })
    const d = await loadVideoDraft()
    expect(d?.caption).toBe('文案 #爬山')
    expect(d?.topics).toEqual(['爬山'])
    expect(d?.failed).toBe(true)
    await clearVideoDraft()
    expect(await loadVideoDraft()).toBeNull()
  })
})

describe('视频号互动消息（0.8.0 P0 本机）', () => {
  beforeEach(async () => { await db.clearAll() })
  it('追加/去重/未读计数/分组/标已读', async () => {
    await addVideoInboxItem({ kind: 'like', fromPub: 'u1', q: 'q1', ts: 1 })
    await addVideoInboxItem({ kind: 'comment', fromPub: 'u2', q: 'q1', text: '好看', ts: 2 })
    await addVideoInboxItem({ kind: 'follow', fromPub: 'u3', ts: 3 })
    await addVideoInboxItem({ kind: 'like', fromPub: 'u1', q: 'q1', ts: 1 })
    const list = await listVideoInbox()
    expect(list).toHaveLength(3)
    expect(await unreadVideoInboxCount()).toBe(3)
    const g = groupVideoInbox(list)
    expect(g.likes).toHaveLength(1)
    expect(g.comments).toHaveLength(1)
    expect(g.follows).toHaveLength(1)
    await markVideoInboxRead()
    expect(await unreadVideoInboxCount()).toBe(0)
    expect(await db.getKV('video-inbox')).toBeTruthy()
  })
})

