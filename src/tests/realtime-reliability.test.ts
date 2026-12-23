import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import * as db from '../core/db'
import { deriveIdentity, sign, sha256Hex } from '../core/crypto'
import { randomSeed } from '../core/mnemonic'
import { profileCanonical, pushHintTags } from '../core/events'
import { EVENT_KIND, type IdentityKeys, type Profile, type WireEvent } from '../core/types'
import { receiveFriendAccept, acceptRequest } from '../core/friend-request'
import { handlePushHintEvent } from '../core/push'
import * as sync from '../core/sync'
import { relay } from '../core/relay'

async function useIdentity(id: IdentityKeys): Promise<void> {
  await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
}
async function card(id: IdentityKeys, name: string): Promise<Profile> {
  const p: Profile = { pubkey: id.edPubHex, xpub: id.xPubHex, displayName: name, realName: '', avatar: '', bio: '', sig: '', updatedAt: Date.now() }
  p.sig = await sign(id.edSeedHex, profileCanonical(p))
  return p
}

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms))

describe('实时通讯与多端同步修复（0.8.48）', () => {
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    await db.clearAll()
    sync._resetSyncQueue()
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('收到好友通过后会把新联系人写入多端同步队列（手机也能拿到 A）', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    await useIdentity(B)
    await db.saveDeviceId('b-phone')
    const cardA = await card(A, '甲')
    const content = await (await import('../core/crypto')).encryptFor(B.xPubHex, JSON.stringify({ card: cardA }))
    const ev = await buildAcceptEvent(A, B.edPubHex, content)

    expect(await receiveFriendAccept(ev)).toBe(true)
    expect(await db.getContact(A.edPubHex)).toBeTruthy()
    await tick()
    const ops = sync.pendingSyncOps()
    expect(ops.some(op => op.op === 'contact' && op.act === 'put' && op.entry.pubkey === A.edPubHex)).toBe(true)
  })

  it('本机通过好友申请后也会把新联系人写入多端同步队列', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    await useIdentity(B)
    await db.saveDeviceId('b-pc')
    const cardA = await card(A, '甲')
    await db.replaceRequest({ pub: A.edPubHex, card: cardA, greeting: '', ts: Date.now() })
    ;(relay as any).hasConnection = () => true
    ;(relay as any).publishWithAck = async (ev: WireEvent) => ({ id: ev.id, status: 'delivered' as const })
    ;(relay as any).publish = () => true

    expect(await acceptRequest(A.edPubHex)).toBe(true)
    expect(await db.getContact(A.edPubHex)).toBeTruthy()
    await tick()
    const ops = sync.pendingSyncOps()
    expect(ops.some(op => op.op === 'contact' && op.act === 'put' && op.entry.pubkey === A.edPubHex)).toBe(true)
  })

  it('重连回放的旧 PUSH_HINT（昨天的未接来电）不得再次触发系统通知', async () => {
    const me = await deriveIdentity(randomSeed())
    await useIdentity(me)
    await db.saveDeviceId('me-phone')
    const grant = {
      ownerPub: me.edPubHex, deviceId: 'me-phone', endpoint: 'https://push.example/sub',
      keys: { p256dh: 'k', auth: 'a' }, expiresAt: Date.now() + 86400000,
      createdAt: Date.now(), sourceEventId: 'g1'
    }
    await db.setKV('push-node-grants', { [`${me.edPubHex}|me-phone|https://push.example/sub`]: grant })
    const sendWebPush = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('window', { nochatDesktop: { sendWebPush } })

    // 600 秒前的旧提示（超过 60 秒来电/180 秒消息新鲜窗口）
    const oldHint = await buildOldHint(me, EVENT_KIND.PUSH_HINT, [['p', me.edPubHex], ['e', 'old-ev'], ['t', 'call'], ['x', '30'], ['d', 'd1'], ['v', '1']], 600)
    expect(await handlePushHintEvent(oldHint)).toBe(false)
    expect(sendWebPush).not.toHaveBeenCalled()

    // 新提示正常推送一次，重复回放不再推
    const fresh = await buildOldHint(me, EVENT_KIND.PUSH_HINT, [['p', me.edPubHex], ['e', 'new-ev'], ['t', 'call'], ['x', '30'], ['d', 'd1'], ['v', '1']], 5)
    expect(await handlePushHintEvent(fresh)).toBe(true)
    expect(sendWebPush).toHaveBeenCalledTimes(1)
    expect(await handlePushHintEvent(fresh)).toBe(false)
    expect(sendWebPush).toHaveBeenCalledTimes(1)
    const seen = await db.getKV<string[]>('push-hint-seen-v1')
    expect(seen).toContain(fresh.id)
  })

  it('群消息订阅按 #g 精确过滤，不再拉全网群消息洪流', () => {
    const s = readFileSync('src/core/relay.ts', 'utf8')
    expect(s).toContain('[tagFilter(TAGS.group)]: this.groupIds')
    expect(s).not.toContain('filters.push({ kinds: [EVENT_KIND.GROUP, EVENT_KIND.GROUP_META')
    const app = readFileSync('src/stores/app.ts', 'utf8')
    expect(app).toContain('const groupIds = groupList.value.map(g => g.id)')
  })

  it('PC 设置页有退出账号入口：清本机数据并回到扫码登录页', () => {
    const app = readFileSync('src/stores/app.ts', 'utf8')
    expect(app).toContain('async function logoutAccount()')
    expect(app).toContain('logout, logoutAccount,')
    // PC 端「我」页真正渲染的是 MeView 内嵌的 SettingsView（PCSettingsView 是无入口死路由）
    expect(readFileSync('src/views/MeView.vue', 'utf8')).toContain('<SettingsView')
    const view = readFileSync('src/views/SettingsView.vue', 'utf8')
    expect(view).toContain('v-if="!isPhone"')
    expect(view).toContain('退出账号')
    expect(view).toContain('logoutOpen = true')
    expect(view).toContain('store.logoutAccount()')
    expect(view).toContain("router.replace({ path: '/add-device', query: { role: 'new' } })")
    expect(readFileSync('src/components/NcIcon.vue', 'utf8')).toContain("'log-out'")
  })

  it('消息出站队列只做有界补投，不再 7 天每 60 秒重发', () => {
    const chat = readFileSync('src/core/chat.ts', 'utf8')
    const outbox = readFileSync('src/core/outbox.ts', 'utf8')
    expect(chat).toContain('MAILBOX_MAX_REPUBLISH')
    expect(chat).toContain('task.republishCount = count + 1')
    expect(outbox).toContain('export const MAILBOX_MAX_REPUBLISH = 2')
    expect(outbox).not.toContain('MAILBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000')
  })
})

async function buildAcceptEvent(from: IdentityKeys, toPub: string, content: string): Promise<WireEvent> {
  const created_at = Math.floor(Date.now() / 1000)
  const tags = [['p', toPub], ['v', '1']]
  const kind = EVENT_KIND.FRIEND_ACCEPT
  const base = JSON.stringify([0, from.edPubHex, created_at, kind, tags, content])
  const id = await sha256Hex(base)
  const sig = await sign(from.edSeedHex, id)
  return { id, pub: from.edPubHex, created_at, kind, tags, content, sig }
}

async function buildOldHint(me: IdentityKeys, kind: number, tags: string[][], ageSec: number): Promise<WireEvent> {
  const created_at = Math.floor(Date.now() / 1000) - ageSec
  const content = ''
  const base = JSON.stringify([0, me.edPubHex, created_at, kind, tags, content])
  const id = await sha256Hex(base)
  const sig = await sign(me.edSeedHex, id)
  return { id, pub: me.edPubHex, created_at, kind, tags, content, sig }
}
