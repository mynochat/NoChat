// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import * as db from '../core/db'
import {
  checkVideoPublish, loadVideoCover, planVideoPublish, rollbackLocalVideo, saveVideoCover,
  VIDEO_PUBLISH_TARGET_BYTES
} from '../core/video-publish'

const read = (p: string) => readFileSync(p, 'utf8')

describe('视频号发布状态机', () => {
  beforeEach(async () => { await db.clearAll() })

  it('缺省 public、非法值回退 contacts、文案/话题/标题按口径裁剪', () => {
    expect(checkVideoPublish({}).visibility).toBe('public')
    const r = checkVideoPublish({ caption: '#爬山 ' + 'x'.repeat(1200), visibility: 'weird' as never, title: ' 标题 ' })
    expect(r.caption.length).toBe(1000)
    expect(r.title).toBe('标题')
    expect(r.visibility).toBe('contacts')
    expect(r.topics).toContain('爬山')
  })

  it('超限视频进入裁剪计划，普通视频直接发布', () => {
    const small = planVideoPublish({ blobSize: 2 * 1024 * 1024, durationSec: 20, caption: '#周末' })
    expect(small.needsTrim).toBe(false)
    expect(small.visibility).toBe('public')
    expect(small.topics).toEqual(['周末'])
    const big = planVideoPublish({ blobSize: 30 * 1024 * 1024, durationSec: 90 })
    expect(big.needsTrim).toBe(true)
    expect(big.reasons.length).toBeGreaterThanOrEqual(2)
    expect(VIDEO_PUBLISH_TARGET_BYTES).toBe(14 * 1024 * 1024)
  })

  it('封面可持久化，失败回滚会清掉封面/本机作品痕迹', async () => {
    await saveVideoCover('q1', 'data:image/jpeg;base64,ZmFrZQ==')
    expect(await loadVideoCover('q1')).toBe('data:image/jpeg;base64,ZmFrZQ==')
    await db.setKV('circle:video-manifests:local', [{ q: 'q1', author: 'a' }])
    await db.setKV('circle:video-blobs:q1', new Blob(['x'], { type: 'video/webm' }))
    await db.setKV('circle:video-keys', { q1: 'key' })
    await rollbackLocalVideo('q1')
    expect(await loadVideoCover('q1')).toBe('')
    expect(await db.getKV('circle:video-manifests:local')).toEqual([])
    expect(await db.getKV('circle:video-blobs:q1')).toBeUndefined()
    expect(await db.getKV('circle:video-keys')).toEqual({})
  })
})

describe('视频号发布页与路由契约', () => {
  it('发布页只发布本机视频，不再提供链接发布', () => {
    const publish = read('src/views/VideoPublishView.vue')
    expect(publish).toContain('publishVideoFile')
    expect(publish).toContain(':allow-link="false"')
    expect(publish).not.toContain('publishCircleVideoLink')
    expect(publish).toContain('captureVideoCover')
    expect(publish).toContain('正在发布')
    const feed = read('src/views/VideoFeedView.vue')
    expect(feed).toContain("router.push('/v/publish')")
    expect(feed).not.toContain('publishCircleVideoLink')
    expect(feed).not.toContain('VideoPickerSheet')
  })

  it('/v/publish 静态路由存在且先于作者动态路由', async () => {
    const { routes } = await import('../router')
    const idx = routes.findIndex(r => r.path === '/v/publish')
    const authorIdx = routes.findIndex(r => r.path === '/v/:pub')
    expect(idx).toBeGreaterThanOrEqual(0)
    expect(authorIdx).toBeGreaterThanOrEqual(0)
    expect(idx).toBeLessThan(authorIdx)
    expect(String((routes[idx].meta as Record<string, unknown>).title)).toBe('发布视频')
  })

  it('feed 右栏按微信顺序：头像/关注/赞/评/藏/转', () => {
    const src = read('src/views/VideoFeedView.vue')
    const rail = src.slice(src.indexOf('<div class="vf-rail">'), src.indexOf('</div>\n\n        <div class="vf-progress"'))
    const order = [
      'class="vf-avatar"', 'class="vf-follow"', 'name="heart"',
      'name="message-square"', 'name="star"', 'name="share"'
    ]
    let cursor = -1
    for (const token of order) {
      const at = rail.indexOf(token, cursor + 1)
      expect(at, token).toBeGreaterThan(cursor)
      cursor = at
    }
  })

  it('作者页有作品/喜欢，互动页有赞藏/评论/关注三 Tab', () => {
    const author = read('src/views/VideoAuthorView.vue')
    expect(author).toContain('>作品</button>')
    expect(author).toContain('>喜欢</button>')
    expect(author).toContain('listVideoFavorites')
    expect(author).toContain('—')
    const inbox = read('src/views/VideoInboxView.vue')
    expect(inbox).toContain('groupVideoInbox')
    expect(inbox).toContain('赞与收藏')
    expect(inbox).toContain('评论与@')
    expect(inbox).toContain('新增关注')
  })
})