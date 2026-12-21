import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, sign } from '../core/crypto'
import { profileCanonical } from '../core/events'
import { parseCard } from '../core/friend'
import type { IdentityKeys, Profile } from '../core/types'
import {
  encodeCardCompact, decodeCardCompact, encodeCardCompact2, decodeCardCompact2,
  encodeCardCompact3, decodeCardCompact3, extractCardFromScan, makeCardUrl,
  makeCompactCardUrl, makeCompactCardUrl3, makeSpreadCommand, parseSpreadInput
} from '../core/spread'

async function signedCard(id: IdentityKeys, displayName: string): Promise<Profile> {
  const p: Profile = {
    pubkey: id.edPubHex, xpub: id.xPubHex, displayName, realName: '',
    avatar: '', bio: '', sig: '', updatedAt: Date.now()
  }
  p.sig = await sign(id.edSeedHex, profileCanonical(p))
  return p
}

describe('NCQ3 紧凑名片码', () => {
  it('比 NCQ2 更短，且扫码还原后仍能验签', async () => {
    const id = await deriveIdentity(randomSeed())
    const json = JSON.stringify({ p: await signedCard(id, '张三'), ts: Date.now() })
    const q2 = encodeCardCompact2(json)
    const q3 = encodeCardCompact3(json)
    expect(q3.startsWith('NCQ3:')).toBe(true)
    expect(q3.length).toBeLessThan(q2.length)
    expect(decodeCardCompact3(q3)).toBeTruthy()
    const parsed = await parseCard(extractCardFromScan(q3))
    expect(parsed.pubkey).toBe(id.edPubHex)
    expect(parsed.displayName).toBe('张三')
  })

  it('我的二维码 NCQ3 链接比 NCQ2 更短且能还原', async () => {
    const id = await deriveIdentity(randomSeed())
    const json = JSON.stringify({ p: await signedCard(id, '好友B'), ts: Date.now() })
    const base = 'https://mynochat.github.io/NoChat/'
    const url2 = makeCompactCardUrl(base, json)
    const url3 = makeCompactCardUrl3(base, json)
    expect(url3.length).toBeLessThan(url2.length)
    expect(url3).toContain('?add=NCQ3:')
    const parsed = await parseCard(extractCardFromScan(url3))
    expect(parsed.pubkey).toBe(id.edPubHex)
  })

  it('输入框粘贴 NCQ3 / NCQ2 / NCQ1 都直接识别为名片', async () => {
    const id = await deriveIdentity(randomSeed())
    const json = JSON.stringify({ p: await signedCard(id, '扫码好友'), ts: Date.now() })
    for (const code of [encodeCardCompact3(json), encodeCardCompact2(json), encodeCardCompact(json)]) {
      const parsed = parseSpreadInput(code)
      expect(parsed?.type).toBe('command')
      if (parsed?.type === 'command') expect((await parseCard(parsed.cardJson)).pubkey).toBe(id.edPubHex)
    }
  })

  it('兼容 NCQ2/NCQ1/旧 ?add/NCADD/裸 JSON', () => {
    const json = JSON.stringify({
      p: { pubkey: 'a'.repeat(64), xpub: 'b'.repeat(64), displayName: '张三', realName: '', avatar: '', bio: '', sig: 'c'.repeat(128), updatedAt: 123456 },
      ts: 654321
    })
    const base = 'https://mynochat.github.io/NoChat/'
    expect(decodeCardCompact2(encodeCardCompact2(json))).toBe(json)
    expect(decodeCardCompact(encodeCardCompact(json))).toBe(json)
    expect(extractCardFromScan(makeCardUrl(base, json))).toBe(json)
    expect(extractCardFromScan(makeSpreadCommand(json))).toBe(json)
    expect(extractCardFromScan(json)).toBe(json)
  })

  it('三条线的页面都接了 NCQ3 与增强识码', () => {
    const read = (f: string) => readFileSync(f, 'utf8')
    const qr = read('src/views/MyQrView.vue')
    const add = read('src/views/AddFriendNoView.vue')
    const scan = read('src/views/FriendScanView.vue')
    expect(qr).toContain('makeShortQrUrl(installUrl(), nc)')
    expect(qr).toContain('store.setNCNumber()')
    expect(read('src/core/spread.ts')).toContain('decodeCardCompact3')
    expect(qr).toContain('width: 440')
    expect(qr).toContain('width: 220px')
    expect(add).toContain('decodeCardCompact3(raw) || decodeCardCompact2(raw) || decodeCardCompact(raw) || decodeCardParam(raw)')
    expect(scan).toContain('extractCardFromScan(text)')
    expect(scan).toContain('decodeWithScales')
    expect(scan).toContain('[0.75, 1, 1.5, 2]')
    expect(scan).toContain('Otsu')
    expect(scan).toContain('accept="image/*"')
  })
})
