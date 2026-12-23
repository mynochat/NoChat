// 身份服务：首次生成、身份码恢复、名片签名与发布。
import { randomSeed, bytesToPhrase, phraseToBytes } from './mnemonic'
import { deriveIdentity, pubFromEdSeed, sign, verify, type IdentityKeys } from './crypto'
import { getIdentity, saveIdentity, putProfile, getProfile, getKV, setKV, type StoredIdentity } from './db'
import { buildSignedEvent, profileCanonical } from './events'
import type { Profile } from './types'
import { relay } from './relay'
import { EVENT_KIND } from './types'

export async function hasIdentity(): Promise<boolean> { return !!(await getIdentity()) }

/**
 * 2026-12-15 曲线升级：签名从 Ed25519 换成 secp256k1（BIP340，x-only 公钥），见 core/crypto.ts 注释。
 * 老身份记录里的 edPubHex 是 Ed25519 公钥；拿它当 secp256k1 的 pubkey 发事件，中继会以 bad pubkey 拒收。
 * 所以启动时按同一份私钥种子重算公钥并写回：
 *   · 12 词身份码不变（seed 不变）→ 仍可恢复；
 *   · 公钥变了 → NC号 随之变化，旧联系人（旧 NC号）需要重新添加；
 *   · 本地聊天记录不受影响（按会话 id 存，不校验公钥）。
 */
export async function migrateIdentityCurve(): Promise<{ changed: boolean; oldPub?: string; newPub?: string }> {
  const id = await getIdentity()
  if (!id) return { changed: false }
  const pub = await pubFromEdSeed(id.edSeedHex)
  if (pub === id.edPubHex) return { changed: false }
  await saveIdentity({ ...id, edPubHex: pub })
  return { changed: true, oldPub: id.edPubHex, newPub: pub }
}

export async function createIdentity(): Promise<{ id: StoredIdentity; phrase: string }> {
  const seed = randomSeed()
  const phrase = bytesToPhrase(seed)
  const keys = await deriveIdentity(seed)
  const id: StoredIdentity = { ...keys, recoveryConfirmed: false, createdAt: Date.now() }
  await saveIdentity(id)
  return { id, phrase }
}

export async function restoreFromPhrase(phrase: string): Promise<StoredIdentity> {
  const seed = phraseToBytes(phrase)
  const keys = await deriveIdentity(seed)
  const id: StoredIdentity = { ...keys, recoveryConfirmed: true, createdAt: Date.now() }
  await saveIdentity(id)
  return id
}

export async function myProfile(): Promise<Profile> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  return {
    pubkey: id.edPubHex, xpub: id.xPubHex,
    displayName: '', realName: '', avatar: '', bio: '',
    sig: '', updatedAt: 0
  }
}

export async function saveAndPublishProfile(p: {
  displayName: string; realName: string; avatar: string; bio: string
}): Promise<Profile> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const profile: Profile = {
    pubkey: id.edPubHex, xpub: id.xPubHex,
    displayName: p.displayName, realName: p.realName,
    avatar: p.avatar, bio: p.bio,
    sig: '', updatedAt: Date.now()
  }
  profile.sig = await sign(id.edSeedHex, profileCanonical(profile))
  await putProfile(profile)
  // 发布到中继（content = 资料 JSON，签名在事件层再做一次）
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.PROFILE,
    [['v', '1']], JSON.stringify(profile))
  if (await relay.publishReliably(ev, 3, 1000)) {
    try { await setKV('profile-published-at', Date.now()) } catch { /* ignore */ }
  }
  return profile
}

/** 资料事件可靠补发：启动/定时发现最近 6 小时没有确认发布过，就重新签名发布头像昵称。 */
export async function republishProfileIfNeeded(): Promise<void> {
  const id = await getIdentity()
  if (!id) return
  const last = await getKV<number>('profile-published-at').catch(() => 0)
  if (last && Date.now() - last < 6 * 60 * 60 * 1000) return
  const profile = await getProfile(id.edPubHex)
  if (!profile) return
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.PROFILE,
    [['v', '1']], JSON.stringify(profile))
  if (await relay.publishReliably(ev, 2, 900)) {
    try { await setKV('profile-published-at', Date.now()) } catch { /* ignore */ }
  }
}

export async function verifyProfile(p: Profile): Promise<boolean> {
  return verify(p.pubkey, p.sig, profileCanonical(p))
}
