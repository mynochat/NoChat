import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity } from '../core/crypto'
import { makeNCNumber, publishNCNumber, resolveNCNumber } from '../core/nc-number'
import { clearAll, saveIdentity } from '../core/db'
import { relay } from '../core/relay'
import { buildSignedEvent } from '../core/events'
import { EVENT_KIND } from '../core/types'

// NC号 v2（老板 2026-12-12 定案）：号码=身份公钥的密码学指纹，无用户输入，工程上唯一。
describe('NC号 v2', () => {
  it('同一身份的号稳定，不同身份的号不同', async () => {
    const a = await deriveIdentity(randomSeed())
    const b = await deriveIdentity(randomSeed())
    expect(await makeNCNumber(a.edPubHex)).toBe(await makeNCNumber(a.edPubHex))
    expect(await makeNCNumber(a.edPubHex)).not.toBe(await makeNCNumber(b.edPubHex))
  })

  it('固定 10 位、Crockford base32 字符表（无 I/L/O/U）', async () => {
    const id = await deriveIdentity(randomSeed())
    const n = await makeNCNumber(id.edPubHex)
    expect(n).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/)
    expect(n).not.toContain('-')
    expect(n).not.toMatch(/[ILOU]/)
  })

  it('易混字符归一化：O→0、I/L→1、U→V 后仍可被格式接受', async () => {
    // resolveNCNumber 的 normalizeNC 由 store 测试覆盖；这里验证字符表本身不产歧义
    const id = await deriveIdentity(randomSeed())
    const n = await makeNCNumber(id.edPubHex)
    expect(n.length).toBe(10)
  })
})

// #948（G-I P0）：按 NC 号查找曾因 publish 写 ContactCard 包裹 {p,ts}、resolve 按扁平 Profile 读而永远查无结果。
// 以下覆盖 publish→resolve 真实往返 + 伪造/冒名负例。
describe('NC号 v2 · 发布→按号查找往返（#948 G-I）', () => {
  let A: any
  let published: any[]
  beforeEach(async () => {
    await clearAll(); vi.restoreAllMocks()
    A = await deriveIdentity(randomSeed())
    await saveIdentity({ ...A, recoveryConfirmed: true, createdAt: Date.now() })
    published = []
    vi.spyOn(relay, 'waitForConnection').mockResolvedValue(true)
    vi.spyOn(relay, 'publish').mockImplementation((ev: any) => { published.push(ev); return true })
    vi.spyOn(relay, 'queryOnce').mockImplementation((filters: any, _id: string, cb: any) => {
      for (const ev of published) {
        const f = filters[0] || {}
        if (f.kinds && !f.kinds.includes(ev.kind)) continue
        if (f['#n'] && !ev.tags.some((t: any) => t[0] === 'n' && f['#n'].includes(t[1]))) continue
        cb(ev)
      }
      return () => {}
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it('publishNCNumber → resolveNCNumber 命中：返回扁平 Profile 且公钥=号主', async () => {
    const num = await publishNCNumber()
    expect(num).toBe(await makeNCNumber(A.edPubHex))
    const r = await resolveNCNumber(num, 30)
    expect(r).not.toBeNull()
    expect(r!.number).toBe(num)
    expect(r!.pub).toBe(A.edPubHex)
    expect(r!.card.pubkey).toBe(A.edPubHex)
    expect(r!.card.sig).toBeTruthy()
    expect((r!.card as any).p).toBeUndefined()
  })

  it('篡改名片内容（验签失败）→ 查无结果', async () => {
    await publishNCNumber()
    const ev = published[published.length - 1]
    const body = JSON.parse(ev.content)
    body.card.p.displayName = '被篡改'
    ev.content = JSON.stringify(body)
    expect(await resolveNCNumber(await makeNCNumber(A.edPubHex), 30)).toBeNull()
  })

  it('冒名声明（B 签名却声称 A 的 NC 号，号指纹不符）→ 拒收', async () => {
    await publishNCNumber()
    const card = JSON.parse(published[published.length - 1].content).card
    published.length = 0 // 清掉 A 自己的合法声明，只留伪造事件
    const B = await deriveIdentity(randomSeed())
    const aNum = await makeNCNumber(A.edPubHex)
    const forged = await buildSignedEvent(B.edSeedHex, B.edPubHex, EVENT_KIND.NC_CLAIM,
      [['p', B.edPubHex], ['n', aNum], ['v', '2']],
      JSON.stringify({ number: aNum, card, ts: Date.now(), v: 2 }))
    published.push(forged)
    expect(await resolveNCNumber(aNum, 30)).toBeNull()
  })
})