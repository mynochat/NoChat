// 好友请求服务：二维码=公开号码；扫码=拨号（发请求）；通过=接听（双方才互进通讯录）。
// 核心原则不变：没通过之前，对方不在我通讯录，他发的消息被 chat.receiveEvent 白名单挡掉——这就是「不接听」。
import { getIdentity, getProfile, putContact, getContact, listRequests, replaceRequest, delRequest, getKV, setKV } from './db'
import { encryptFor, decryptFrom, sign } from './crypto'
import { buildSignedEvent, profileCanonical } from './events'
import { parseCard } from './friend'
import { EVENT_KIND } from './types'
import type { Profile, WireEvent, FriendRequest } from './types'
import { relay } from './relay'
import { buildDigest, matchDigest, newNonce, saveMutualPubkeys, clearMutualPubkeys, consumeNonce } from './mutual'
import { syncContactPut } from './sync'

// 请求/通过事件里携带的内容：我的签名名片（+ 请求时的一句话 + 可选共同好友指纹）。
interface HandshakePayload {
  card: Profile
  greeting?: string
  digest?: string
  nonce?: string
}

// 指纹只是附加信息：任何失败都静默省略，好友请求/通过主流程照常进行。
async function withDigest<T extends HandshakePayload>(payload: T, xSeedHex: string, peerXPubHex: string): Promise<T> {
  try {
    const nonce = newNonce()
    const digest = await buildDigest(xSeedHex, peerXPubHex, nonce)
    return { ...payload, digest, nonce }
  } catch { return payload }
}

// 收到指纹时本地比对并落 kv；digest/nonce 缺失、nonce 重放或任何异常一律静默跳过。
async function recordMutual(payload: HandshakePayload, peerXPubHex: string, peerPub: string): Promise<void> {
  if (!payload.digest || !payload.nonce) return
  try {
    if (!await consumeNonce(payload.nonce)) return
    const pubs = await matchDigest(
      (await getIdentity())?.xSeedHex || '', peerXPubHex, payload.digest, payload.nonce
    )
    await saveMutualPubkeys(peerPub, pubs)
  } catch { /* 共同好友失败绝不影响好友主流程 */ }
}

// 用当前已保存的资料签一张名片，让对方看得见是谁在请求。
export async function mySignedCard(): Promise<Profile> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const saved = await getProfile(id.edPubHex)
  const profile: Profile = saved && saved.pubkey === id.edPubHex
    ? { ...saved }
    : { pubkey: id.edPubHex, xpub: id.xPubHex, displayName: '', realName: '', avatar: '', bio: '', sig: '', updatedAt: 0 }
  profile.updatedAt = Date.now()
  profile.sig = await sign(id.edSeedHex, profileCanonical(profile))
  return profile
}

const SENT_REQUESTS_KEY = 'friend-request-sent-v1'

async function markSentRequest(pub: string): Promise<void> {
  const list = await getKV<string[]>(SENT_REQUESTS_KEY) || []
  if (list.includes(pub)) return
  await setKV(SENT_REQUESTS_KEY, [pub, ...list].slice(0, 200))
}

/** 只有本机真正发出过请求的设备才提示“对方通过”，避免同号其他端或重放事件误报。 */
export async function consumeSentRequest(pub: string): Promise<boolean> {
  const list = await getKV<string[]>(SENT_REQUESTS_KEY) || []
  if (!list.includes(pub)) return false
  await setKV(SENT_REQUESTS_KEY, list.filter(x => x !== pub))
  return true
}
// 扫码后「拨号」：把我的名片加密发给对方，请对方通过。不直接进通讯录。
// 会短暂等待中继连上；若确实发不出去则抛错，让 UI 明确提示（不能假装发出去了）。
export async function sendFriendRequest(targetCard: Profile, greeting = ''): Promise<void> {
  const id = await getIdentity()
  if (!id || !targetCard?.xpub || !targetCard?.pubkey) throw new Error('bad invite')
  for (let i = 0; i < 15 && !relay.hasConnection(); i++) await new Promise(r => setTimeout(r, 200))
  const card = await mySignedCard()
  const base: HandshakePayload = { card, greeting: greeting.slice(0, 60) }
  const payload = await withDigest(base, id.xSeedHex, targetCard.xpub)
  const content = await encryptFor(targetCard.xpub, JSON.stringify(payload))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.FRIEND_REQUEST,
    [['p', targetCard.pubkey], ['v', '1']], content)
  if (!relay.publish(ev)) throw new Error('relay unavailable')
}

// 收到好友请求：解密 -> 验对方名片签名 -> 存入收件箱（不自动加通讯录）。
// 若我方仍保留对方为好友（对方先删了我再重新扫我），新请求自动回一份「通过」，让对端恢复好友关系；
// 同一 event id 的重放只记一次，绝不重复回执或重新冒出「新的朋友」。
const SEEN_REQUESTS_KEY = 'friend-request-seen-v1'
async function publishAccept(toPub: string, toXPub: string): Promise<void> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  for (let i = 0; i < 15 && !relay.hasConnection(); i++) await new Promise(r => setTimeout(r, 200))
  const card = await mySignedCard()
  const payload = await withDigest<HandshakePayload>({ card }, id.xSeedHex, toXPub)
  const content = await encryptFor(toXPub, JSON.stringify(payload))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.FRIEND_ACCEPT,
    [['p', toPub], ['v', '1']], content)
  if (!relay.publish(ev)) throw new Error('relay unavailable')
}

export async function receiveFriendRequest(ev: WireEvent): Promise<boolean> {
  const id = await getIdentity()
  if (!id || ev.pub === id.edPubHex) return false
  try {
    let seen: string[] = []
    try { seen = (await getKV<string[]>(SEEN_REQUESTS_KEY)) || [] } catch { seen = [] }
    if (ev.id && seen.includes(ev.id)) return true // 同一请求重放：忽略
    const payload: HandshakePayload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content))
    const profile = await parseCard(JSON.stringify({ p: payload.card, ts: ev.created_at * 1000 }))
    if (profile.pubkey !== ev.pub) return false // 名片身份必须与事件签名者一致，防掉包
    if (ev.id) {
      try { await setKV(SEEN_REQUESTS_KEY, [ev.id, ...seen].slice(0, 200)) } catch { /* 记不住就靠时间兜底 */ }
    }
    const existingContact = await getContact(profile.pubkey)
    if (existingContact) {
      // 对方删了我后又重新加我：我方仍在通讯录里，直接回执通过，避免请求被静默吞掉。
      try { await publishAccept(profile.pubkey, profile.xpub) } catch { /* 回执失败保留原好友关系 */ }
      return false
    }
    try { await recordMutual(payload, profile.xpub, profile.pubkey) } catch { /* 指纹失败静默 */ }
    const r: FriendRequest = { pub: profile.pubkey, card: profile, greeting: payload.greeting || '', ts: ev.created_at * 1000 }
    const existing = await listRequests()
    const old = existing.find(x => x.pub === r.pub)
    if (old && old.ts >= r.ts) return true // 已是较新的同一请求
    await replaceRequest(r)
    return true
  } catch { return false }
}

// 「接听」：把请求方加进我的通讯录，并把我的名片加密回给他，让他也把我加进去。
export async function acceptRequest(pub: string): Promise<boolean> {
  const id = await getIdentity()
  if (!id) return false
  const req = (await listRequests()).find(x => x.pub === pub)
  if (!req) return false
  // 先把「通过」回执发出去：发不出去就不动本地通讯录，避免单边加好友。
  await publishAccept(req.pub, req.card.xpub)
  const contact = { pubkey: req.card.pubkey, remark: '', profile: req.card, addedAt: Date.now() }
  await putContact(contact)
  syncContactPut(contact)
  await delRequest(pub)
  return true
}

// 收到「通过」：解密 -> 验签名 -> 把对方加进通讯录。到此双方才真正互为好友。
export async function receiveFriendAccept(ev: WireEvent): Promise<boolean> {
  const id = await getIdentity()
  if (!id || ev.pub === id.edPubHex) return false
  try {
    const payload: HandshakePayload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content))
    const profile = await parseCard(JSON.stringify({ p: payload.card, ts: ev.created_at * 1000 }))
    if (profile.pubkey !== ev.pub) return false
    try { await recordMutual(payload, profile.xpub, profile.pubkey) } catch { /* 指纹失败静默 */ }
    const old = await getContact(profile.pubkey)
    if (old) {
      if (!old.profile || (profile.updatedAt || 0) > (old.profile.updatedAt || 0)) {
        const next = { ...old, profile }
        await putContact(next)
        syncContactPut(next)
      }
      return true
    }
    const contact = { pubkey: profile.pubkey, remark: '', profile, addedAt: Date.now() }
    await putContact(contact)
    syncContactPut(contact)
    return true
  } catch { return false }
}

// 「忽略」：从收件箱删掉，不加通讯录，也不回执——对方一直停在「已发出、等待通过」。
export async function ignoreRequest(pub: string) {
  await delRequest(pub)
  try { await clearMutualPubkeys(pub) } catch { /* 清理失败不影响忽略请求 */ }
}
