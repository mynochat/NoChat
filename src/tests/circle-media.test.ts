import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { deriveIdentity, sha256Hex, toB64 } from '../core/crypto'
import {
  buildCircleMediaEvents, cacheCircleMediaChunk, circleMediaQ,
  getCircleImageByQ, readLocalCircleImage, readCircleAuthorSnapshot,
  rememberCircleImage, rollbackCircleMedia, saveCircleAuthorSnapshot
} from '../core/circle-media'
import { EVENT_KIND, TAGS, firstTag } from '../core/types'
import { SHARD_MAX_BYTES } from '../core/erasure'

const read = (p: string) => readFileSync(p, 'utf8')
const key = toB64(new Uint8Array(32).fill(7))

describe('圈子原图分发点（按 q 取原图）', () => {
  it('取件号稳定、本机原图快照可读写', async () => {
    const dataUrl = 'data:image/jpeg;base64,' + 'A'.repeat(2048)
    const q = await circleMediaQ(dataUrl)
    expect(q).toMatch(/^[0-9a-f]{32}$/)
    expect(q).toBe(await circleMediaQ(dataUrl))
    await rememberCircleImage(q, dataUrl)
    expect((await readLocalCircleImage(q))?.dataUrl).toBe(dataUrl)
    await rollbackCircleMedia([q])
    expect(await readLocalCircleImage(q)).toBeUndefined()
  })

  it('作者本机存原图与分片，1019 role=media 分片可校验、可按需拼接解密', async () => {
    const id = await deriveIdentity(new Uint8Array(12).fill(5))
    const dataUrl = 'data:image/jpeg;base64,' + 'B'.repeat(40 * 1024)
    const q = await circleMediaQ(dataUrl)
    const built = await buildCircleMediaEvents(id.edSeedHex, id.edPubHex, q, id.edPubHex, dataUrl, key, 9999999999)
    expect(built.total).toBeGreaterThan(2)
    expect(built.events).toHaveLength(built.total)
    for (const ev of built.events) {
      expect(ev.kind).toBe(EVENT_KIND.CIRCLE_CHUNK)
      expect(firstTag(ev.tags, TAGS.role)).toBe('media')
      expect(firstTag(ev.tags, TAGS.query)).toBe(q)
      expect(ev.content.length).toBeLessThanOrEqual(SHARD_MAX_BYTES)
      const hash = firstTag(ev.tags, TAGS.hash)
      expect((await sha256Hex(ev.content)).slice(0, 16)).toBe(hash)
    }
    expect((await readLocalCircleImage(q))?.dataUrl).toBe(dataUrl)
    // 本机快照命中时不需要网络
    expect(await getCircleImageByQ(q, key)).toBe(dataUrl)

    // 模拟朋友端：清掉原图，只凭 q + 已缓存的密文分片还原
    await rollbackCircleMedia([q])
    for (const ev of built.events) expect(await cacheCircleMediaChunk(ev)).toBe(true)
    expect(await getCircleImageByQ(q, key)).toBe(dataUrl)
  })

  it('篡改分片指纹不落本机缓存', async () => {
    const id = await deriveIdentity(new Uint8Array(12).fill(9))
    const dataUrl = 'data:image/jpeg;base64,' + 'C'.repeat(16 * 1024)
    const q = await circleMediaQ(dataUrl)
    const built = await buildCircleMediaEvents(id.edSeedHex, id.edPubHex, q, id.edPubHex, dataUrl, key, 9999999999)
    const bad = { ...built.events[0], content: built.events[0].content.slice(0, -4) + 'AAAA' }
    expect(await cacheCircleMediaChunk(bad)).toBe(false)
    await rollbackCircleMedia([q])
  })

  it('作者昵称/头像本机快照可读写', async () => {
    await saveCircleAuthorSnapshot('pub-circle-test', '小圈', 'data:image/jpeg;base64,xx')
    const snap = await readCircleAuthorSnapshot('pub-circle-test')
    expect(snap?.name).toBe('小圈')
    expect(snap?.avatar).toBe('data:image/jpeg;base64,xx')
  })

  it('发布页按压缩原图生成 blobQ，列表/详情/PC 点击才取原图', () => {
    const post = read('src/views/CirclePostView.vue')
    expect(post).toContain('circleMediaQ(full.dataUrl)')
    expect(post).toContain('blobQ: x.q')
    expect(post).toContain('originals[x.q] = x.src')
    expect(post).toContain('所在位置')
    expect(post).toContain('谁可以看')
    expect(post).toContain('提醒谁看')
    for (const f of ['src/views/CircleView.vue', 'src/views/CircleDetailView.vue', 'src/views/PCCircleView.vue']) {
      const src = read(f)
      expect(src, f).toContain('resolveCircleImage(')
      expect(src, f).toContain('saveCircleImageFile(')
      expect(src, f).toContain('来自通讯录')
    }
    expect(read('src/views/CircleView.vue')).toContain('aria-label="相机"')
  })
})
