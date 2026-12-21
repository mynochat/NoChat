import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, sign } from '../core/crypto'
import { clearAll, getContact, listRequests, saveIdentity } from '../core/db'
import { profileCanonical } from '../core/events'
import type { IdentityKeys, Profile, WireEvent } from '../core/types'
import {
  extractCardFromScan, makeCardUrl, makeCompactCardUrl, encodeCardParam, makeSpreadCommand
} from '../core/spread'
import {
  acceptRequest, receiveFriendAccept, receiveFriendRequest, sendFriendRequest
} from '../core/friend-request'
import { relay } from '../core/relay'
import { parseCard } from '../core/friend'

async function useIdentity(id: IdentityKeys): Promise<void> {
  await saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
}

async function signedCard(id: IdentityKeys, displayName: string): Promise<Profile> {
  const profile: Profile = {
    pubkey: id.edPubHex, xpub: id.xPubHex, displayName, realName: '',
    avatar: '', bio: '', sig: '', updatedAt: Date.now()
  }
  profile.sig = await sign(id.edSeedHex, profileCanonical(profile))
  return profile
}

const cardJson = JSON.stringify({
  p: { pubkey: 'a'.repeat(64), xpub: 'b'.repeat(64), displayName: '张三', sig: 'c', updatedAt: 1 }, ts: 1
})

describe('扫码名片解析 extractCardFromScan', () => {
  it('品牌页 ?add=<base64url> 可还原名片', () => {
    const url = makeCardUrl('https://mynochat.github.io/NoChat/', cardJson)
    expect(url).toContain('?add=')
    expect(extractCardFromScan(url)).toBe(cardJson)
  })

  it('紧凑名片码比旧码短得多，且扫码后仍还原同一张名片', () => {
    const realCard = JSON.stringify({ p: {
      pubkey: 'a'.repeat(64), xpub: 'b'.repeat(64), displayName: '张三',
      realName: '', avatar: '', bio: '', sig: 'c'.repeat(128), updatedAt: 123456
    }, ts: 654321 })
    const oldUrl = makeCardUrl('https://mynochat.github.io/NoChat/', realCard)
    const compactUrl = makeCompactCardUrl('https://mynochat.github.io/NoChat/', realCard)
    expect(compactUrl.length).toBeLessThan(oldUrl.length * 0.55)
    expect(extractCardFromScan(compactUrl)).toBe(realCard)
  })

  it('紧凑码还原后的名片签名仍通过验签', async () => {
    const B = await deriveIdentity(randomSeed())
    const profile = await signedCard(B, '紧凑名片')
    const card = JSON.stringify({ p: profile, ts: Date.now() })
    const scanned = extractCardFromScan(makeCompactCardUrl('https://mynochat.github.io/NoChat/', card))
    expect(scanned).toBeTruthy()
    const parsed = await parseCard(scanned!)
    expect(parsed.pubkey).toBe(B.edPubHex)
    expect(parsed.displayName).toBe('紧凑名片')
  })

  it('兼容旧版 ?c=、裸 JSON、NCADD: 口令', () => {
    expect(extractCardFromScan('https://example.com/?c=' + encodeURIComponent(cardJson))).toBe(cardJson)
    expect(extractCardFromScan(cardJson)).toBe(cardJson)
    expect(extractCardFromScan(makeSpreadCommand(cardJson))).toBe(cardJson)
  })

  it('设备登录码、群邀请码、普通文本、损坏参数都不误判', () => {
    expect(extractCardFromScan('https://x/#/add-device?s=' + 'a'.repeat(32) + '&x=' + 'b'.repeat(44))).toBe('')
    expect(extractCardFromScan('nochat://group-join?g=abc&t=1&x=def')).toBe('')
    expect(extractCardFromScan('https://example.com/hello')).toBe('')
    expect(extractCardFromScan('随便一段文字')).toBe('')
    expect(extractCardFromScan('https://mynochat.github.io/NoChat/?add=!!!')).toBe('')
    expect(extractCardFromScan('')).toBe('')
  })

  it('系统相机打开链接的加好友页也兼容紧凑 ?add=', () => {
    const src = readFileSync('src/views/AddFriendNoView.vue', 'utf8')
    expect(src).toContain('decodeCardCompact3(raw) || decodeCardCompact2(raw) || decodeCardCompact(raw) || decodeCardParam(raw)')
  })

  it('扫码页确实走统一解析（不再只认 ?c=）', () => {
    const src = readFileSync('src/views/FriendScanView.vue', 'utf8')
    expect(src).toContain('extractCardFromScan(text)')
    expect(src).not.toContain('function extractCard(')
  })
})

describe('好友请求端到端：扫码 → 发请求 → 通过 → 双方互为好友', () => {
  beforeEach(async () => { await clearAll(); vi.restoreAllMocks() })
  afterEach(() => vi.restoreAllMocks())

  it('A 扫 B 的二维码后能完成双向好友关系', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const cardB = await signedCard(B, '好友B')
    const published: WireEvent[] = []
    vi.spyOn(relay, 'hasConnection').mockReturnValue(true)
    vi.spyOn(relay, 'publish').mockImplementation(ev => { published.push(ev); return true })

    // B 的「我的二维码」内容
    const qr = makeCardUrl('https://mynochat.github.io/NoChat', JSON.stringify({ p: cardB, ts: Date.now() }))
    const scanned = extractCardFromScan(qr)
    expect(scanned).toBeTruthy()

    // A 扫码 → 发请求
    await useIdentity(A)
    await sendFriendRequest(JSON.parse(scanned).p, '扫码加好友')
    const requestEv = published.find(e => e.kind === 1006)
    expect(requestEv).toBeTruthy()

    // B 收到请求并通过
    await clearAll()
    await useIdentity(B)
    expect(await receiveFriendRequest(requestEv!)).toBe(true)
    expect((await listRequests()).some(r => r.pub === A.edPubHex)).toBe(true)
    expect(await acceptRequest(A.edPubHex)).toBe(true)
    expect(await getContact(A.edPubHex)).toBeTruthy()
    const acceptEv = published.find(e => e.kind === 1007)
    expect(acceptEv).toBeTruthy()

    // A 收到通过 → 双方互为好友
    await clearAll()
    await useIdentity(A)
    expect(await receiveFriendAccept(acceptEv!)).toBe(true)
    expect(await getContact(B.edPubHex)).toBeTruthy()
  })

  it('通过回执发不出去时不能单边加好友', async () => {
    const A = await deriveIdentity(randomSeed())
    const B = await deriveIdentity(randomSeed())
    const cardA = await signedCard(A, 'A')
    vi.spyOn(relay, 'hasConnection').mockReturnValue(true)
    vi.spyOn(relay, 'publish').mockReturnValue(false)

    await useIdentity(B)
    const { replaceRequest } = await import('../core/db')
    await replaceRequest({ pub: A.edPubHex, card: cardA, greeting: '', ts: Date.now() })
    await expect(acceptRequest(A.edPubHex)).rejects.toThrow('relay unavailable')
    expect(await getContact(A.edPubHex)).toBeFalsy()
    expect((await listRequests()).some(r => r.pub === A.edPubHex)).toBe(true)
  })
})