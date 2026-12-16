import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, deriveSharedKey, encryptFor, sign, toHex } from '../core/crypto'
import { clearAll, getContact, listRequests, putContact, replaceRequest, saveIdentity } from '../core/db'
import { buildSignedEvent, profileCanonical } from '../core/events'
import { EVENT_KIND } from '../core/types'
import type { Contact, IdentityKeys, Profile, WireEvent } from '../core/types'
import {
  buildDigest, matchDigest, newNonce, consumeNonce,
  saveMutualPubkeys, loadMutualPubkeys, clearMutualPubkeys
} from '../core/mutual'
import {
  sendFriendRequest, receiveFriendRequest, acceptRequest, receiveFriendAccept, ignoreRequest
} from '../core/friend-request'
import { relay } from '../core/relay'

async function useIdentity(id: IdentityKeys): Promise<void> {
  await saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
}

async function signedCard(id: IdentityKeys, displayName: string, realName = ''): Promise<Profile> {
  const profile: Profile = {
    pubkey: id.edPubHex, xpub: id.xPubHex, displayName, realName,
    avatar: '', bio: '', sig: '', updatedAt: Date.now()
  }
  profile.sig = await sign(id.edSeedHex, profileCanonical(profile))
  return profile
}

async function putContacts(contacts: Contact[]): Promise<void> {
  for (const c of contacts) await putContact(c)
}

function fakePub(i: number): string { return (i + 1).toString(16).padStart(64, '0') }

describe('阶段1 共同好友核心', () => {
  beforeEach(async () => { await clearAll(); vi.restoreAllMocks() })
  afterEach(() => vi.restoreAllMocks())

  it('deriveSharedKey 双方一致、严格校验 hex 长度', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const key = await deriveSharedKey(A.xSeedHex, B.xPubHex)
    expect(key).toHaveLength(32)
    expect(toHex(key)).toHaveLength(64)
    expect(toHex(await deriveSharedKey(B.xSeedHex, A.xPubHex))).toBe(toHex(key))
    await expect(deriveSharedKey(A.xSeedHex.slice(0, 62), B.xPubHex)).rejects.toThrow()
    await expect(deriveSharedKey(A.xSeedHex, 'zz'.repeat(32))).rejects.toThrow()
  })

  it('A/B 共同好友 C 双向命中，非共同好友 D/E 不出现', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const C = await deriveIdentity(randomSeed())
    const D = await deriveIdentity(randomSeed())
    const E = await deriveIdentity(randomSeed())

    await useIdentity(A)
    await putContacts([
      { pubkey: C.edPubHex, remark: '', profile: await signedCard(C, '共同好友C'), addedAt: 1 },
      { pubkey: D.edPubHex, remark: '', profile: await signedCard(D, '仅A好友D'), addedAt: 1 }
    ])
    const nonceA = newNonce()
    expect(nonceA).toHaveLength(32)
    const digestA = await buildDigest(A.xSeedHex, B.xPubHex, nonceA)

    await clearAll()
    await useIdentity(B)
    await putContacts([
      { pubkey: C.edPubHex, remark: '', profile: await signedCard(C, '共同好友C'), addedAt: 1 },
      { pubkey: E.edPubHex, remark: '', profile: await signedCard(E, '仅B好友E'), addedAt: 1 }
    ])
    const matchForB = await matchDigest(B.xSeedHex, A.xPubHex, digestA, nonceA)
    expect(matchForB).toContain(C.edPubHex)
    expect(matchForB).not.toContain(D.edPubHex)

    const nonceB = newNonce()
    const digestB = await buildDigest(B.xSeedHex, A.xPubHex, nonceB)
    await clearAll()
    await useIdentity(A)
    await putContacts([
      { pubkey: C.edPubHex, remark: '', profile: await signedCard(C, '共同好友C'), addedAt: 1 },
      { pubkey: D.edPubHex, remark: '', profile: await signedCard(D, '仅A好友D'), addedAt: 1 }
    ])
    const matchForA = await matchDigest(A.xSeedHex, B.xPubHex, digestB, nonceB)
    expect(matchForA).toContain(C.edPubHex)
    expect(matchForA).not.toContain(E.edPubHex)

    // 换 nonce 后旧 digest 失效。
    expect(await matchDigest(A.xSeedHex, B.xPubHex, digestB, newNonce())).toEqual([])
  })

  it('非法 digest 返回空，nonce 只用一次', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    await useIdentity(A)
    expect(await matchDigest(A.xSeedHex, B.xPubHex, '', 'n')).toEqual([])
    expect(await matchDigest(A.xSeedHex, B.xPubHex, 'abc', 'n')).toEqual([])
    expect(await matchDigest(A.xSeedHex, B.xPubHex, 'zz'.repeat(16), 'n')).toEqual([])
    expect(await matchDigest(A.xSeedHex, B.xPubHex, 'a'.repeat(8016), 'n')).toEqual([])
    const nonce = newNonce()
    expect(await consumeNonce(nonce)).toBe(true)
    expect(await consumeNonce(nonce)).toBe(false)
  })

  it('500 人 digest 为 8000 字符（<9KB），501 人确定性截断', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    await useIdentity(A)
    const nonce = 'fixed-nonce-for-boundary'
    await putContacts(Array.from({ length: 501 }, (_, i) => ({ pubkey: fakePub(i), remark: '', addedAt: 1 })))
    const digest501 = await buildDigest(A.xSeedHex, B.xPubHex, nonce)
    expect(digest501).toHaveLength(8000)
    expect(Buffer.byteLength(digest501, 'utf8')).toBeLessThan(9 * 1024)

    await clearAll()
    await useIdentity(A)
    await putContacts(Array.from({ length: 500 }, (_, i) => ({ pubkey: fakePub(i), remark: '', addedAt: 1 })))
    expect(await buildDigest(A.xSeedHex, B.xPubHex, nonce)).toBe(digest501)
  }, 15000)

  it('老 payload 无 digest/nonce，请求、通过、收通过都正常', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const cardA = await signedCard(A, '请求方')
    const cardB = await signedCard(B, '接收方')
    const published: WireEvent[] = []
    vi.spyOn(relay, 'publish').mockImplementation(ev => { published.push(ev); return true })

    await useIdentity(A)
    const oldRequest = await buildSignedEvent(
      A.edSeedHex, A.edPubHex, EVENT_KIND.FRIEND_REQUEST,
      [['p', B.edPubHex], ['v', '1']],
      await encryptFor(B.xPubHex, JSON.stringify({ card: cardA, greeting: '老请求' }))
    )

    await clearAll()
    await useIdentity(B)
    expect(await receiveFriendRequest(oldRequest)).toBe(true)
    expect((await listRequests()).some(r => r.pub === A.edPubHex)).toBe(true)
    expect(await acceptRequest(A.edPubHex)).toBe(true)
    // 回放防护：通过后再收到同一条请求（中继重放/重订阅）不应重新出现在「新的朋友」里
    expect(await receiveFriendRequest(oldRequest)).toBe(true)
    expect((await listRequests()).some(r => r.pub === A.edPubHex)).toBe(false)
    const acceptEv = published[published.length - 1]
    expect(acceptEv).toBeTruthy()
    expect(acceptEv.kind).toBe(EVENT_KIND.FRIEND_ACCEPT)

    await clearAll()
    await useIdentity(A)
    expect(await receiveFriendAccept(acceptEv)).toBe(true)
    expect(await getContact(B.edPubHex)).toBeTruthy()
  })

  it('wire event 中不含通讯录明文或好友 pubkey', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const C = await deriveIdentity(randomSeed())
    const cardB = await signedCard(B, '目标好友')
    const published: WireEvent[] = []
    vi.spyOn(relay, 'hasConnection').mockReturnValue(true)
    vi.spyOn(relay, 'publish').mockImplementation(ev => { published.push(ev); return true })

    await useIdentity(A)
    await putContact({
      pubkey: C.edPubHex, remark: '本地备注-不外传',
      profile: await signedCard(C, '昵称-不外传', '真名-不外传'), addedAt: 1
    })
    await sendFriendRequest(cardB, '你好')
    const wire = JSON.stringify(published[0])
    expect(wire).not.toContain('昵称-不外传')
    expect(wire).not.toContain('真名-不外传')
    expect(wire).not.toContain('本地备注-不外传')
    expect(wire).not.toContain(C.edPubHex)
  })

  it('共同好友缓存只存 pubkey，忽略请求时清理', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const C = await deriveIdentity(randomSeed())
    await useIdentity(A)
    await saveMutualPubkeys(B.edPubHex, [C.edPubHex, C.edPubHex])
    expect(await loadMutualPubkeys(B.edPubHex)).toEqual([C.edPubHex])

    await replaceRequest({
      pub: B.edPubHex, card: await signedCard(B, 'B'), greeting: '', ts: Date.now()
    })
    await ignoreRequest(B.edPubHex)
    expect(await loadMutualPubkeys(B.edPubHex)).toEqual([])
    await clearMutualPubkeys(B.edPubHex)
    expect(await loadMutualPubkeys(B.edPubHex)).toEqual([])
  })
})