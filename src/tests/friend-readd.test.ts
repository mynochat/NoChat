import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, sign } from '../core/crypto'
import { clearAll, getContact, listRequests, putContact, saveIdentity } from '../core/db'
import { profileCanonical } from '../core/events'
import type { IdentityKeys, Profile, WireEvent } from '../core/types'
import { sendFriendRequest, receiveFriendRequest, receiveFriendAccept } from '../core/friend-request'
import { relay } from '../core/relay'

async function useIdentity(id: IdentityKeys): Promise<void> {
  await saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
}
async function card(id: IdentityKeys, name: string): Promise<Profile> {
  const p: Profile = { pubkey: id.edPubHex, xpub: id.xPubHex, displayName: name, realName: '', avatar: '', bio: '', sig: '', updatedAt: Date.now() }
  p.sig = await sign(id.edSeedHex, profileCanonical(p))
  return p
}

describe('删除好友后重新加回（2026-12-21）', () => {
  let published: WireEvent[] = []
  beforeEach(async () => {
    await clearAll()
    published = []
    ;(relay as any).hasConnection = () => true
    ;(relay as any).publish = (ev: WireEvent) => { published.push(ev); return true }
    ;(relay as any).publishWithAck = async (ev: WireEvent) => { published.push(ev); return { id: ev.id, status: 'delivered' as const } }
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('对方仍保留我为好友时，新的好友请求自动回执通过，双方恢复好友', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    await useIdentity(A)
    const cardB = await card(B, '好友B')
    await putContact({ pubkey: B.edPubHex, remark: '', profile: cardB, addedAt: Date.now() })

    await sendFriendRequest(cardB, '我删了你，重新加一下')
    const requestEv = published.find(e => e.kind === 1006)
    expect(requestEv).toBeTruthy()

    // B 端：B 还没删 A，通讯录里仍有 A
    await clearAll(); await useIdentity(B)
    await putContact({ pubkey: A.edPubHex, remark: '', profile: await card(A, '好友A'), addedAt: Date.now() })
    published = []
    const accepted = await receiveFriendRequest(requestEv!)
    expect(accepted).toBe(false) // 不重复进「新的朋友」，直接自动通过
    expect(await listRequests()).toHaveLength(0)
    const acceptEv = published.find(e => e.kind === 1007)
    expect(acceptEv).toBeTruthy()

    // 同一请求重放不会再次回执
    published = []
    expect(await receiveFriendRequest(requestEv!)).toBe(true)
    expect(published.filter(e => e.kind === 1007)).toHaveLength(0)

    // A 端收到通过 → B 回到 A 的通讯录
    await clearAll(); await useIdentity(A)
    expect(await getContact(B.edPubHex)).toBeFalsy()
    expect(await receiveFriendAccept(acceptEv!)).toBe(true)
    expect(await getContact(B.edPubHex)).toBeTruthy()
  })
})
