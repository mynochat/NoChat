import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import * as db from '../core/db'
import { deriveIdentity, sign } from '../core/crypto'
import { randomSeed } from '../core/mnemonic'
import { buildSignedEvent, profileCanonical } from '../core/events'
import { EVENT_KIND, TAGS, type IdentityKeys, type Profile, type WireEvent } from '../core/types'
import * as tr from '../core/terminal-relay'

async function useIdentity(id: IdentityKeys): Promise<void> {
  await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
}
async function card(id: IdentityKeys, name: string): Promise<Profile> {
  const p: Profile = { pubkey: id.edPubHex, xpub: id.xPubHex, displayName: name, realName: '', avatar: '', bio: '', sig: '', updatedAt: Date.now() }
  p.sig = await sign(id.edSeedHex, profileCanonical(p))
  return p
}
async function announceFrom(id: IdentityKeys, deviceId: string, ts = Date.now()): Promise<WireEvent> {
  return buildSignedEvent(
    id.edSeedHex, id.edPubHex, EVENT_KIND.TERMINAL_RELAY_ANNOUNCE,
    [[TAGS.recipient, id.edPubHex], [TAGS.device, deviceId], [TAGS.version, '1']],
    JSON.stringify({ v: 1, deviceId, pubkey: id.edPubHex, xpub: id.xPubHex, ts, capabilities: { storeForward: true, webrtc: true, cache: 0 } })
  )
}

describe('终端转话站（每个登录终端都是缓存/转发节点）', () => {
  let me: IdentityKeys
  let peer: IdentityKeys
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    await db.clearAll()
    await tr._resetForTest()
    tr.start()
    me = await deriveIdentity(randomSeed())
    peer = await deriveIdentity(randomSeed())
    await useIdentity(me)
    await db.saveDeviceId('my-device')
  })
  afterEach(async () => { await tr._resetForTest(); vi.restoreAllMocks() })

  it('公告是签名的零内容节点声明，可被验签解析；篡改即拒', async () => {
    const ev = await tr.buildAnnounceEvent()
    expect(ev).toBeTruthy()
    expect(ev!.kind).toBe(EVENT_KIND.TERMINAL_RELAY_ANNOUNCE)
    expect(ev!.tags.find(t => t[0] === TAGS.recipient)?.[1]).toBe(me.edPubHex)
    const parsed = await tr.parseAnnouncement(ev!)
    expect(parsed).toMatchObject({ v: 1, deviceId: 'my-device', pubkey: me.edPubHex, xpub: me.xPubHex })
    expect(parsed!.capabilities.webrtc).toBe(false) // node 单测环境无 RTCPeerConnection
    expect(await tr.parseAnnouncement({ ...ev!, content: ev!.content.replace('my-device', 'hacked') } as WireEvent)).toBeNull()
  })

  it('只接受通讯录/群成员/同号的新鲜公告；过期或陌生人公告拒绝', async () => {
    await db.putContact({ pubkey: peer.edPubHex, remark: '', profile: await card(peer, '乙'), addedAt: Date.now() })
    const fresh = await announceFrom(peer, 'peer-device')
    expect(await tr.handleAnnounce(fresh)).toBe(true)
    expect((await tr.getStatus()).candidates).toBe(1)

    const stale = await announceFrom(peer, 'stale-device', Date.now() - 10 * 60 * 1000)
    expect(await tr.handleAnnounce(stale)).toBe(false)

    const stranger = await deriveIdentity(randomSeed())
    expect(await tr.handleAnnounce(await announceFrom(stranger, 'stranger-device'))).toBe(false)
    expect((await tr.getStatus()).candidates).toBe(1)
  })

  it('终端收到同伴转发的密文事件：验签、缓存、只回调应用一次、重复帧去重', async () => {
    await db.putContact({ pubkey: peer.edPubHex, remark: '', profile: await card(peer, '乙'), addedAt: Date.now() })
    const dm = await buildSignedEvent(peer.edSeedHex, peer.edPubHex, EVENT_KIND.DM, [[TAGS.recipient, me.edPubHex], [TAGS.version, '1']], 'cipher-body')
    const handler = vi.fn()
    tr.setEventHandler(handler)

    expect(await tr._handlePeerEventForTest(dm, 2, 'peer-device')).toBe(true)
    expect(await tr._handlePeerEventForTest(dm, 2, 'peer-device')).toBe(false)
    expect(handler).toHaveBeenCalledTimes(1)
    expect(tr._cacheSizeForTest()).toBe(1)
    expect((await tr.getStatus()).deliveredViaPeer).toBe(1)

    const cachedForMe = await tr._cachedForTest(me.edPubHex, 0)
    expect(cachedForMe.some(x => x.ev.id === dm.id)).toBe(true)
    expect((await tr._cachedForTest('f'.repeat(64), 0)).some(x => x.ev.id === dm.id)).toBe(false)
  })

  it('本机从中继收到的密文事件也会进缓存，并给其他终端补拉使用', async () => {
    const dm = await buildSignedEvent(peer.edSeedHex, peer.edPubHex, EVENT_KIND.DM, [[TAGS.recipient, me.edPubHex], [TAGS.version, '1']], 'cipher-relay')
    await tr.observeIncoming(dm)
    await tr.observeIncoming(dm)
    expect(tr._cacheSizeForTest()).toBe(1)
    const status = await tr.getStatus()
    expect(status.received).toBe(1)
    expect(status.cached).toBe(1)
  })

  it('转话站缓存只把属于某用户的事件补发给他（发给他/他发的/共同群）', async () => {
    await db.putContact({ pubkey: peer.edPubHex, remark: '', profile: await card(peer, '乙'), addedAt: Date.now() })
    await db.putGroup({ id: 'g1', name: '群', key: 'k', keyVersion: 1, members: [{ pubkey: me.edPubHex }, { pubkey: peer.edPubHex }], createdAt: 1 } as never)
    const dm = await buildSignedEvent(peer.edSeedHex, peer.edPubHex, EVENT_KIND.DM, [[TAGS.recipient, me.edPubHex], [TAGS.version, '1']], 'for-me')
    const groupMsg = await buildSignedEvent(peer.edSeedHex, peer.edPubHex, EVENT_KIND.GROUP, [[TAGS.group, 'g1'], [TAGS.version, '1']], 'group-cipher')
    await tr.observeIncoming(dm)
    await tr.observeIncoming(groupMsg)
    expect((await tr._cachedForTest(me.edPubHex, 0)).map(x => x.ev.id).sort()).toEqual([dm.id, groupMsg.id].sort())
    expect((await tr._cachedForTest('e'.repeat(64), 0)).some(x => x.ev.id === dm.id)).toBe(false)
  })

  it('reset(true) 清空终端转话站缓存与状态（退出账号/清数据用）', async () => {
    const dm = await buildSignedEvent(peer.edSeedHex, peer.edPubHex, EVENT_KIND.DM, [[TAGS.recipient, me.edPubHex], [TAGS.version, '1']], 'x')
    await tr.observeIncoming(dm)
    expect(tr._cacheSizeForTest()).toBe(1)
    await tr.reset(true)
    expect(tr._cacheSizeForTest()).toBe(0)
    expect((await tr.getStatus()).cached).toBe(0)
  })
})
