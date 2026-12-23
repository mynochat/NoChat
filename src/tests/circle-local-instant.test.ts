import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { clearAll, getProfile, getKV, saveIdentity } from '../core/db'
import { deriveIdentity, sign } from '../core/crypto'
import { profileCanonical } from '../core/events'
import { mergeProfile, mergeSetting } from '../core/sync'
import { buildSignedEvent } from '../core/events'
import { receiveEvent } from '../core/chat'
import { publishCirclePost } from '../core/circle'
import { relay } from '../core/relay'
import { randomSeed } from '../core/mnemonic'
import type { Profile } from '../core/types'

const read = (p: string) => readFileSync(p, 'utf8')

describe('圈子图片预览/发布/本机优先显示（2026-12-21）', () => {
  it('发布页新缩略图预算 ≤6KiB，9 图不会超 160KiB；旧缓存不再把 blobQ 写进 img.src', () => {
    const post = read('src/views/CirclePostView.vue')
    expect(post).toContain('const THUMB_BUDGET = 6 * 1024')
    expect(post).toContain("im.src.startsWith('data:image/')")
    expect(post).toContain('media: Array.isArray(p.media) ? p.media : undefined')
    expect(post).toContain('readAsDataUrl')
    expect(post).toContain('thumb: thumbUrl')
    expect(post).not.toContain("src: im.src && im.src.length > 32_000 ? (im.art || '') : im.src")
  })

  it('手机/PC 圈子先读本地资料与封面，不等网络；缺图从本机原图回填', () => {
    for (const f of ['src/views/CircleView.vue', 'src/views/PCCircleView.vue']) {
      const s = read(f)
      expect(s, f).toContain('loadMyProfileNow')
      expect(s, f).toContain('hydrateLocalImages')
      expect(s, f).toContain('readLocalCircleImage')
      expect(s, f).toContain('nochat:profile-updated')
      expect(s, f).toContain("COVER_KEY = 'circle-cover'")
    }
    const mobile = read('src/views/CircleView.vue')
    expect(mobile).toContain('const [savedCover, localList] = await Promise.all')
    expect(mobile.indexOf('const [savedCover, localList]')).toBeLessThan(mobile.indexOf('await store.refresh()'))
    expect(mobile).toContain("syncSetting('circleCover'")
    const pc = read('src/views/PCCircleView.vue')
    expect(pc).toContain('pc-circle-card')
    expect(pc).toContain('pc-circle-cover')
    expect(pc).toContain("prof?.avatar || snap?.avatar")
  })

  it('PC 资料与本机封面走多端同步：手机改头像/昵称/封面，PC 跟随', () => {
    const sync = read('src/core/sync.ts')
    expect(sync).toContain("op: 'profile'")
    expect(sync).toContain('export async function mergeProfile')
    expect(sync).toContain("op.key === 'circleCover'")
    expect(read('src/stores/app.ts')).toContain('sync.syncProfilePut(prof)')
    expect(read('src/stores/app.ts')).toContain('...contactList.value.map(c => c.pubkey)')
    expect(read('src/stores/app.ts')).toContain('...groupList.value.flatMap')
    expect(read('src/views/ProfileEditView.vue')).toContain('saveMyProfileSnapshot')
    expect(read('src/views/ChatView.vue')).toContain('saveMyProfileSnapshot')
  })

  it('mergeProfile 验签更新本机 profile 与快照；重复旧资料被拒', async () => {
    await clearAll()
    const id = await deriveIdentity(randomSeed())
    await saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    const p: Profile = { pubkey: id.edPubHex, xpub: id.xPubHex, displayName: '手机改的新昵称', realName: '', avatar: 'data:image/jpeg;base64,AAAA', bio: '', sig: '', updatedAt: Date.now() }
    p.sig = await sign(id.edSeedHex, profileCanonical(p))
    expect(await mergeProfile({ op: 'profile', entry: p, rev: p.updatedAt, device: 'phone-device' })).toBe(true)
    expect((await getProfile(id.edPubHex))?.displayName).toBe('手机改的新昵称')
    expect((await getKV<{ displayName: string }>('nochat:my-profile-snapshot'))?.displayName).toBe('手机改的新昵称')
    expect(await mergeProfile({ op: 'profile', entry: p, rev: p.updatedAt, device: 'phone-device' })).toBe(false)
  })

  it('同号其他端收到自己的 PROFILE 事件也会更新资料/快照（不被“自己发的丢弃”挡住）', async () => {
    await clearAll()
    const id = await deriveIdentity(randomSeed())
    await saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    const p: Profile = { pubkey: id.edPubHex, xpub: id.xPubHex, displayName: '手机端新昵称', realName: '', avatar: 'data:image/jpeg;base64,BBBB', bio: '新签名', sig: '', updatedAt: Date.now() }
    p.sig = await sign(id.edSeedHex, profileCanonical(p))
    const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, 1003, [['v', '1']], JSON.stringify(p))
    await receiveEvent(ev)
    expect((await getProfile(id.edPubHex))?.displayName).toBe('手机端新昵称')
    expect((await getKV<{ displayName: string; avatar: string }>('nochat:my-profile-snapshot'))?.avatar).toBe('data:image/jpeg;base64,BBBB')
  })

  it('circleCover 设置同步写入本机 KV', async () => {
    await clearAll()
    const cover = 'data:image/jpeg;base64,COVER'
    expect(await mergeSetting({ op: 'setting', key: 'circleCover', value: cover, rev: Date.now(), device: 'phone-device' })).toBe(true)
    expect(await getKV<string>('circle-cover')).toBe(cover)
  })

  it('发布 9 张带缩略图动态仍能成功，thumb 保留在加密正文媒体里', async () => {
    await clearAll()
    const id = await deriveIdentity(randomSeed())
    await saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    ;(relay as any).publishWithAck = async (ev: any) => ({ id: ev.id, status: 'delivered' as const })
    ;(relay as any).publish = () => true
    const thumb = 'data:image/jpeg;base64,' + 'A'.repeat(8000) // ~6KiB binary
    const media = Array.from({ length: 9 }, (_, i) => ({
      kind: 'image' as const, mime: 'image/jpeg', size: 6000, w: 1080, h: 1080,
      blobQ: (i + 1).toString(16).padStart(32, 'a'), key: '', thumb
    }))
    const originals: Record<string, string> = {}
    for (const m of media) originals[m.blobQ] = thumb
    const res = await publishCirclePost({ text: '九图', media, originals, visibility: 'contacts' })
    expect(res.post.media).toHaveLength(9)
    expect(res.post.media?.[0].thumb).toBe(thumb)
    expect(res.q).toHaveLength(32)
  }, 20000)
})
