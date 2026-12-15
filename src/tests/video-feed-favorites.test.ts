import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import * as db from '../core/db'
import { buildVideoFeed } from '../core/video-feed-tabs'
import { listVideoFavorites, toggleVideoFavorite } from '../core/video-favorites'

const T0 = 1_700_000_000_000
const items = [
  { q: 'a', author: 'alice', createdAt: T0, likeCount: 1, likedBy: ['bob'] },
  { q: 'b', author: 'bob', createdAt: T0 + 1000, likeCount: 5, likedBy: [] },
  { q: 'c', author: 'carol', createdAt: T0 + 2000, likeCount: 0, likedBy: [] },
]

describe('视频号 feed 三 Tab 端侧纯函数（0.8.0 P0）', () => {
  it('关注：只保留关注作者，按时间倒序', () => {
    const out = buildVideoFeed(items, 'following', { follows: ['alice', 'carol'], friends: [] })
    expect(out.map(x => x.video.q)).toEqual(['c', 'a'])
  })
  it('朋友：好友发布或赞过的进入，并标注 likedByFriend', () => {
    const out = buildVideoFeed(items, 'friends', { follows: [], friends: ['bob'] })
    expect(out.map(x => x.video.q)).toEqual(['b', 'a'])
    expect(out.find(x => x.video.q === 'a')?.likedByFriend).toBe('bob')
  })
  it('推荐：纯端侧确定性排序，同样输入输出一致', () => {
    const a = buildVideoFeed(items, 'recommend', { follows: ['alice'], friends: ['bob'] })
    const b = buildVideoFeed(items, 'recommend', { follows: ['alice'], friends: ['bob'] })
    expect(a.map(x => x.video.q)).toEqual(b.map(x => x.video.q))
    expect(a.map(x => x.video.q)).toEqual(['a', 'b', 'c'])
  })
})

describe('视频号本机收藏（D3）', () => {
  beforeEach(async () => { await db.clearAll() })
  it('toggle 收藏/取消并持久化在 video-favorites', async () => {
    expect(await listVideoFavorites()).toEqual([])
    expect(await toggleVideoFavorite('q1')).toBe(true)
    expect(await toggleVideoFavorite('q2')).toBe(true)
    expect(await listVideoFavorites()).toEqual(['q2', 'q1'])
    expect(await db.getKV('video-favorites')).toEqual(['q2', 'q1'])
    expect(await toggleVideoFavorite('q1')).toBe(false)
    expect(await listVideoFavorites()).toEqual(['q2'])
  })
})

