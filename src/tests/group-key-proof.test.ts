import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { randomSeed } from '../core/mnemonic'
import { decryptFrom, deriveIdentity, makeGroupKey, verify as verifySig } from '../core/crypto'
import * as db from '../core/db'
import { EVENT_KIND, type IdentityKeys, type WireEvent } from '../core/types'
import { buildSignedEvent, groupJoinDecideTags } from '../core/events'
import { relay } from '../core/relay'
import {
  createGroupInvite, decideGroupJoin, parseGroupInviteCode, receiveGroupJoinDecide,
  receiveGroupJoinRequest, receiveGroupMeta, requestGroupJoin, setGroupAdmin,
  transferOwner
} from '../core/group'
import {
  applyGroupKeyProof, applyMemberChange, groupKeyProofPayload, signGroupKeyProof,
  verifyGroupKeyProof, verifyGroupKeyProofSignature, type GroupMemberRecord
} from '../core/group-key'

async function useIdentity(id: IdentityKeys): Promise<void> {
  await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
}

describe('群钥匙凭据与成员墓碑裁决', () => {
  let A: IdentityKeys
  let B: IdentityKeys
  let C: IdentityKeys
  let X: IdentityKeys
  let published: WireEvent[]

  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    await db.clearAll()
    vi.restoreAllMocks()
    published = []
    vi.spyOn(relay, 'publish').mockImplementation((ev: any) => { published.push(ev as WireEvent); return true })
    A = await deriveIdentity(randomSeed())
    B = await deriveIdentity(randomSeed())
    C = await deriveIdentity(randomSeed())
    X = await deriveIdentity(randomSeed())
    await useIdentity(A)
  })

  afterEach(() => { vi.restoreAllMocks() })

  async function seedGroup(members: IdentityKeys[], admins: string[] = []): Promise<string> {
    const gid = 'gk-' + Math.random().toString(36).slice(2, 10)
    await db.putGroup({
      id: gid, name: '凭据测试群', key: makeGroupKey(), keyVersion: 1,
      owner: A.edPubHex, admins, metaRev: 0, createdAt: Date.now(),
      members: members.map((m, i) => ({
        pubkey: m.edPubHex,
        invitedBy: A.edPubHex,
        role: m.edPubHex === A.edPubHex ? 'owner' : admins.includes(m.edPubHex) ? 'admin' : 'member',
        rev: i === 0 ? 1 : 0
      }))
    } as any)
    return gid
  }

  async function decision(to: IdentityKeys, from: IdentityKeys, gid: string, body: Record<string, unknown>): Promise<WireEvent> {
    return buildSignedEvent(
      from.edSeedHex, from.edPubHex, EVENT_KIND.GROUP_JOIN_DECIDE,
      groupJoinDecideTags(gid, to.edPubHex), JSON.stringify(body)
    )
  }

  it('越权签发的群钥匙：普通成员/外人签名都不能提权或换钥', async () => {
    const gid = await seedGroup([A, B, C], [B.edPubHex])
    const before = (await db.getGroup(gid))!

    const proof = await signGroupKeyProof({
      groupId: gid, key: 'attacker-key', keyVersion: 2, issuer: X.edPubHex, metaRev: 0, ts: Date.now()
    }, X)
    expect(await verifyGroupKeyProofSignature(proof)).toBe(true)
    expect(await verifySig(proof.issuer, proof.sig, groupKeyProofPayload(proof))).toBe(true)
    expect(await verifyGroupKeyProof(proof, {
      groupId: gid, owner: A.edPubHex, admins: [B.edPubHex], metaRev: 0
    })).toBe(false)

    const ev = await decision(C, X, gid, {
      g: gid, to: C.edPubHex, from: X.edPubHex, ok: true, ts: Date.now(),
      key: proof.key, keyVersion: proof.keyVersion, proof,
      members: [{ pubkey: C.edPubHex, role: 'admin' }], owner: X.edPubHex, admins: [X.edPubHex], metaRev: 0
    })

    await useIdentity(C)
    expect(await receiveGroupJoinDecide(ev)).toBe(false)
    const after = (await db.getGroup(gid))!
    expect(after.key).toBe(before.key)
    expect(after.keyVersion).toBe(1)
    expect((after as any).owner).toBe(A.edPubHex)
    expect((after as any).admins).toEqual([B.edPubHex])
    expect((after.members.find(m => m.pubkey === C.edPubHex) as any).role).toBe('member')
  })

  it('旧的无凭据审批格式只兼容读取：不换钥、不提权、不凭空建群', async () => {
    const gid = await seedGroup([A, C])
    const before = (await db.getGroup(gid))!
    const legacy = await decision(C, A, gid, {
      g: gid, to: C.edPubHex, from: A.edPubHex, ok: true, ts: Date.now(),
      key: 'legacy-new-key', keyVersion: 99, metaRev: 9,
      members: [
        { pubkey: A.edPubHex, role: 'owner' },
        { pubkey: C.edPubHex, role: 'admin' },
        { pubkey: X.edPubHex, role: 'admin' }
      ],
      owner: A.edPubHex, admins: [C.edPubHex, X.edPubHex]
    })

    await useIdentity(C)
    expect(await receiveGroupJoinDecide(legacy)).toBe(false)
    const after = (await db.getGroup(gid))!
    expect(after.key).toBe(before.key)
    expect(after.keyVersion).toBe(1)
    expect((after as any).metaRev).toBe(0)
    expect((after as any).admins).toEqual([])
    expect((after.members.find(m => m.pubkey === C.edPubHex) as any).role).toBe('member')
    expect(after.members.some(m => m.pubkey === X.edPubHex)).toBe(false)

    const freshGid = 'gk-legacy-fresh'
    const freshLegacy = await decision(C, A, freshGid, {
      g: freshGid, to: C.edPubHex, from: A.edPubHex, ok: true, ts: Date.now(),
      key: 'legacy-key', keyVersion: 1, members: [{ pubkey: C.edPubHex, role: 'owner' }]
    })
    expect(await receiveGroupJoinDecide(freshLegacy)).toBe(false)
    expect(await db.getGroup(freshGid)).toBeUndefined()
  })

  it('非审批人伪造拒绝不能清掉待审申请', async () => {
    const gid = await seedGroup([A])
    await useIdentity(A)
    const inv = await createGroupInvite(gid)
    const parsed = parseGroupInviteCode(inv.code)!

    await useIdentity(C)
    await requestGroupJoin(parsed)
    const reqEv = published.find(e => e.kind === EVENT_KIND.GROUP_JOIN_REQUEST)!
    await useIdentity(A)
    expect(await receiveGroupJoinRequest(reqEv)).toBe(true)

    const forged = await decision(C, X, gid, {
      g: gid, to: C.edPubHex, from: X.edPubHex, ok: false, reason: '伪造拒绝', ts: Date.now()
    })
    await useIdentity(C)
    expect(await receiveGroupJoinDecide(forged)).toBe(false)

    // 申请仍在：真正的审批人拒绝仍然可达。
    const genuine = await decision(C, A, gid, {
      g: gid, to: C.edPubHex, from: A.edPubHex, ok: false, reason: '群主拒绝', ts: Date.now()
    })
    expect(await receiveGroupJoinDecide(genuine)).toBe(true)
  })

  it('管理员审批可达：申请人按本地群角色验证管理员签发的钥匙凭据', async () => {
    const gid = await seedGroup([A, B], [B.edPubHex])
    await useIdentity(A)
    const inv = await createGroupInvite(gid)
    const parsed = parseGroupInviteCode(inv.code)!

    await useIdentity(C)
    await requestGroupJoin(parsed)
    const reqEv = published.find(e => e.kind === EVENT_KIND.GROUP_JOIN_REQUEST)!
    expect(firstTag(reqEv.tags, 'p')).toBe(A.edPubHex)
    await useIdentity(A)
    expect(await receiveGroupJoinRequest(reqEv)).toBe(true)

    published = []
    await useIdentity(B)
    const decided = await decideGroupJoin(gid, C.edPubHex, true)
    expect(decided.approved).toBe(true)
    expect(decided.published).toBe(true)
    const decEv = published.find(e => e.kind === EVENT_KIND.GROUP_JOIN_DECIDE)!
    const body = JSON.parse(await decryptFrom(C.xSeedHex, decEv.content)) as any
    expect(body.proof).toBeTruthy()
    expect(body.proof.issuer).toBe(B.edPubHex)
    expect(await verifyGroupKeyProof(body.proof, {
      groupId: gid, owner: A.edPubHex, admins: [B.edPubHex], metaRev: 0
    })).toBe(true)

    // 模拟申请人设备此前已同步到群元数据（owner=A，admin=B），但还没有最新群钥。
    await db.putGroup({
      id: gid, name: '凭据测试群', key: 'old-key', keyVersion: 0,
      owner: A.edPubHex, admins: [B.edPubHex], metaRev: 0, createdAt: 1,
      members: [
        { pubkey: A.edPubHex, invitedBy: A.edPubHex, role: 'owner', rev: 1 },
        { pubkey: B.edPubHex, invitedBy: A.edPubHex, role: 'admin', rev: 1 }
      ]
    } as any)

    await useIdentity(C)
    expect(await receiveGroupJoinDecide(decEv)).toBe(true)
    const joined = (await db.getGroup(gid))!
    expect(joined.key).toBe(body.proof.key)
    expect(joined.keyVersion).toBe(1)
    expect((joined as any).owner).toBe(A.edPubHex)
    expect((joined as any).admins).toEqual([B.edPubHex])
    expect(joined.members.some(m => m.pubkey === C.edPubHex)).toBe(true)
    expect(await receiveGroupJoinDecide(decEv)).toBe(false)
  })

  it('角色变更目标必须仍是群成员：非成员不能当管理员或新群主', async () => {
    const gid = await seedGroup([A, B])
    await useIdentity(A)
    await expect(setGroupAdmin(gid, X.edPubHex, true)).rejects.toThrow(/群成员/)
    await expect(transferOwner(gid, X.edPubHex)).rejects.toThrow()
    const g = (await db.getGroup(gid))!
    expect((g as any).admins || []).toEqual([])
    expect((g as any).owner).toBe(A.edPubHex)

    const meta = await buildSignedEvent(A.edSeedHex, A.edPubHex, EVENT_KIND.GROUP_META,
      [[ 'g', gid ], [ 'v', '1' ], [ 'r', '1' ], [ 'p', C.edPubHex ]],
      JSON.stringify({ g: gid, rev: 1, owner: A.edPubHex, admins: [X.edPubHex], joinPolicy: 'confirm', name: '凭据测试群', announcement: '', by: A.edPubHex, ts: Date.now() }))
    expect(await receiveGroupMeta(meta)).toBe(true)
    expect((await db.getGroup(gid)) as any).toMatchObject({ owner: A.edPubHex, admins: [] })
  })

  it('applyGroupKeyProof 拒绝无凭据的新钥匙，applyMemberChange 用墓碑阻止旧同步复活', async () => {
    const gid = await seedGroup([A])
    const authority = { groupId: gid, owner: A.edPubHex, admins: [], metaRev: 0 }
    const valid = await signGroupKeyProof({
      groupId: gid, key: 'new-key', keyVersion: 2, issuer: A.edPubHex, metaRev: 0, ts: Date.now()
    }, A)

    expect((await applyGroupKeyProof({
      currentKey: 'old-key', currentVersion: 1, proof: valid, authority
    }))).toMatchObject({ status: 'applied', key: 'new-key', keyVersion: 2 })
    expect((await applyGroupKeyProof({
      currentKey: 'old-key', currentVersion: 1, proof: undefined,
      authority, legacy: { key: 'legacy-key', keyVersion: 2 }
    }))).toMatchObject({ status: 'rejected' })
    expect((await applyGroupKeyProof({
      currentKey: 'old-key', currentVersion: 1, proof: { ...valid, key: 'tampered' }, authority
    }))).toMatchObject({ status: 'rejected' })

    const members: GroupMemberRecord[] = [
      { pubkey: A.edPubHex, invitedBy: A.edPubHex, rev: 1 },
      { pubkey: B.edPubHex, invitedBy: A.edPubHex, rev: 1 }
    ]
    let tombstones: GroupMemberRecord[] = []
    const kicked = applyMemberChange(members, { groupId: gid, pubkey: B.edPubHex, action: 'leave', rev: 2, actor: A.edPubHex, ts: 20 }, tombstones)
    expect(kicked.members.some(m => m.pubkey === B.edPubHex)).toBe(false)
    expect(kicked.tombstones.some(m => m.pubkey === B.edPubHex && m.removed === true)).toBe(true)
    tombstones = kicked.tombstones

    const resurrect = applyMemberChange(kicked.members, { groupId: gid, pubkey: B.edPubHex, action: 'join', rev: 1, actor: A.edPubHex, ts: 30 }, tombstones)
    expect(resurrect.applied).toBe(false)
    expect(resurrect.members.some(m => m.pubkey === B.edPubHex)).toBe(false)

    const rejoin = applyMemberChange(kicked.members, { groupId: gid, pubkey: B.edPubHex, action: 'join', rev: 3, actor: A.edPubHex, ts: 40 }, tombstones)
    expect(rejoin.applied).toBe(true)
    expect(rejoin.members.some(m => m.pubkey === B.edPubHex)).toBe(true)
  })
})

function firstTag(tags: string[][], name: string): string | undefined {
  const hit = tags.find(t => t[0] === name)
  return hit?.[1]
}