import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity } from '../core/crypto'
import * as db from '../core/db'
import { createGroup } from '../core/chat'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from '../core/types'
import { buildSignedEvent, verifyEvent } from '../core/events'
import { relay } from '../core/relay'
import { getGroupRoles, transferOwner, setGroupAdmin, receiveGroupMeta, roleLabel } from '../core/group'

describe('群角色（群主 / 管理员）落到 core', () => {
  let me = ''
  const friend = 'f'.repeat(64)
  let localStorageSetItem: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    localStorageSetItem = vi.fn()
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: vi.fn(() => null), setItem: localStorageSetItem, removeItem: vi.fn(), clear: vi.fn() },
      configurable: true
    })
    await db.clearAll()
    const id = await deriveIdentity(randomSeed())
    me = id.edPubHex
    await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
  })

  afterEach(() => { vi.restoreAllMocks() })

  // #986/1419093：db 层会写同步身份提示键 nochat:has-identity（localStorage），不算群角色写 localStorage。
  const nonHintSetItemCalls = () => localStorageSetItem.mock.calls.filter((c: any[]) => c[0] !== 'nochat:has-identity')

  async function groupWithFriend(): Promise<string> {
    const gid = await createGroup()
    const g = (await db.getGroup(gid))!
    await db.putGroup({ ...g, members: [...g.members, { pubkey: friend, invitedBy: me }] })
    return gid
  }

  it('角色读写只走 IndexedDB，不写 localStorage；术语是群主 / 管理员', async () => {
    const publish = vi.spyOn(relay, 'publish').mockReturnValue(true)
    const gid = await groupWithFriend()
    const r0 = await getGroupRoles(gid, me)
    expect(r0.owner).toBe(me)
    expect(r0.myRoleLabel).toBe('群主')
    expect(roleLabel('admin')).toBe('管理员')

    await setGroupAdmin(gid, friend, true)
    const r1 = await getGroupRoles(gid, friend)
    expect(r1.myRoleLabel).toBe('管理员')
    expect(r1.admins).toEqual([friend])
    const raw = await db.getGroup(gid) as any
    expect(raw.owner).toBe(me)
    expect(raw.metaRev).toBe(1)
    expect(raw.members.find((m: any) => m.pubkey === friend).role).toBe('admin')
    expect(nonHintSetItemCalls()).toEqual([])
    expect(publish).toHaveBeenCalled()
  })

  it('群主转让：落库 + GROUP_META(1043) 事件正确，且绝不删聊天记录', async () => {
    const publish = vi.spyOn(relay, 'publish').mockReturnValue(true)
    const gid = await groupWithFriend()
    await db.putMessage({ id: 'm1', convId: gid, kind: 'group', from: me, type: 'text', plaintext: '保留', ciphertext: 'c', ts: 1, status: 'sent' })
    const result = await transferOwner(gid, friend)
    expect(result.owner).toBe(friend)
    expect(result.rev).toBe(1)
    expect(result.published).toBe(true)

    const raw = await db.getGroup(gid) as any
    expect(raw.owner).toBe(friend)
    expect(raw.metaRev).toBe(1)
    expect(raw.members.find((m: any) => m.pubkey === me).role).toBe('member')
    expect((await db.listMessages(gid)).length).toBe(1) // 删除铁律：转让不删记录

    const ev = publish.mock.calls[0][0] as WireEvent
    expect(ev.kind).toBe(EVENT_KIND.GROUP_META)
    expect(firstTag(ev.tags, TAGS.group)).toBe(gid)
    expect(firstTag(ev.tags, TAGS.role)).toBe('1')
    expect(await verifyEvent(ev)).toBe(true)
    expect(JSON.parse(ev.content)).toMatchObject({ g: gid, rev: 1, owner: friend, by: me })

    // 交接后原群主不再是群主：不能再发转让。
    await expect(transferOwner(gid, me)).rejects.toThrow('只有群主')
    expect((await db.getGroup(gid) as any).owner).toBe(friend)
    expect(nonHintSetItemCalls()).toEqual([])
  })

  it('GROUP_META 接收：非群主签名拒绝，合法事件按 rev 同步，重放忽略', async () => {
    vi.spyOn(relay, 'publish').mockReturnValue(false) // 离线也要能读本地
    const gid = await groupWithFriend()
    const other = await deriveIdentity(randomSeed())
    const g = (await db.getGroup(gid))!
    await db.putGroup({ ...g, owner: other.edPubHex, members: [...g.members, { pubkey: other.edPubHex, invitedBy: me }] } as any)

    const meta = (owner: string, rev: number, signer: { edSeedHex: string; edPubHex: string }) =>
      buildSignedEvent(signer.edSeedHex, signer.edPubHex, EVENT_KIND.GROUP_META,
        [[TAGS.group, gid], [TAGS.version, '1'], [TAGS.role, String(rev)]],
        JSON.stringify({ g: gid, rev, owner, admins: [], joinPolicy: 'confirm', name: '群聊', announcement: '', by: signer.edPubHex, ts: Date.now() }))

    const ownId = await db.getIdentity()
    const forged = await meta(friend, 1, { edSeedHex: ownId!.edSeedHex, edPubHex: me }) // 我不是群主
    expect(await receiveGroupMeta(forged)).toBe(false)
    expect((await db.getGroup(gid) as any).owner).toBe(other.edPubHex)

    const valid = await meta(friend, 1, other)
    expect(await receiveGroupMeta(await valid)).toBe(true)
    expect((await db.getGroup(gid) as any).owner).toBe(friend)
    expect(await receiveGroupMeta(await valid)).toBe(false) // 同一事件重放
    const roles = await getGroupRoles(gid, friend)
    expect(roles.myRoleLabel).toBe('群主')
    expect(nonHintSetItemCalls()).toEqual([])
  })

  it('转让给自己 / 非成员一律拒绝，群角色不变', async () => {
    vi.spyOn(relay, 'publish').mockReturnValue(true)
    const gid = await groupWithFriend()
    await expect(transferOwner(gid, me)).rejects.toThrow()
    await expect(transferOwner(gid, 'a'.repeat(64))).rejects.toThrow()
    expect((await getGroupRoles(gid, me)).owner).toBe(me)
    expect((await db.getGroup(gid) as any).metaRev || 0).toBe(0)
  })
})
