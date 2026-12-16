// NC号 v2：密码学自算、无用户输入、纯字母数字、工程上唯一。（老板 2026-12-12 定案：
// 号码不让用户填，密码学自己算；尽可能短；不能重号。）
//
// 号码 = SHA-256(身份公钥) 前 6 字节（48bit）→ Crockford base32 → 10 字符（如 4C7JQKP9XM）。
//   · 唯一性：号码是身份的函数，不同身份同号概率 ≈ 用户数²/2^50（10 万用户 ~1e-6，百万用户 ~1e-4）；
//   · 防伪铁律：声明必须由号主身份签名，且号码必须等于从签名者公钥重算的指纹——
//     号码无法抢注、无法伪造；即使理论性撞号，加密目标仍是各自公钥，绝不冒充、绝不加错人；
//   · 旧版 v1 号（用户名+4位后缀）查询兼容：老声明仍能查到。
// 没有中心目录——声明发布在中继（转话站）上，谁都能按号查到，但只有号的主人签得出来。
import { getIdentity, getProfile } from './db'
import { buildSignedEvent, verifyEvent, profileCanonical } from './events'
import { verify } from './crypto'
import { relay } from './relay'
import { makeMyCard } from './friend'
import { EVENT_KIND } from './types'
import type { WireEvent, Profile } from './types'

// Crockford base32：无 I/L/O/U（易混字符），输入端把 O→0、I/L→1 归一化。
const A32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

async function sha256Hex(hex: string): Promise<string> {
  const bytes = (hex.match(/.{2}/g) || []).map(h => parseInt(h, 16))
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
}

/**
 * v2 号码 = 身份公钥的密码学指纹（10 字符 Crockford base32）。
 * 异步：内部做 SHA-256。同一公钥永远算出同一个号；不同公钥同号概率 ~2^-50 量级。
 */
export async function makeNCNumber(pubHex: string): Promise<string> {
  const digest = await sha256Hex(pubHex)
  // 48bit 大端整数用 Number 而不是 BigInt：BigInt 字面量（32n）在 iOS 14 之前是
  // 解析期 SyntaxError（整包白屏）；48bit ≤ 2^48 在 double 内可精确表示，运算结果一致。
  let v = parseInt(digest.slice(0, 12), 16)
  let out = ''
  for (let i = 0; i < 10; i++) { out = A32[v % 32] + out; v = Math.floor(v / 32) }
  return out
}

/** 旧版 v1 号（名字 2-16 位 + 4 位身份后缀）——仅为兼容旧声明查询保留。 */
const A32V1 = 'ABCDEFGHJKLMNPQRSTUVWXYZ234567'
function suffixOfV1(pubHex: string): string {
  const bytes = Array.from(pubHex.match(/.{2}/g) || []).slice(0, 4).map(h => parseInt(h, 16))
  let bits = 0, val = 0, out = ''
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8
    // 字母表 30 个字符不是 2 的幂，必须取模不能用 & 31（否则越界拼出 undefined）
    while (bits >= 5) { out += A32V1[(val >>> (bits - 5)) % A32V1.length]; bits -= 5 }
  }
  return out.slice(0, 4)
}
function makeNCNumberV1(name: string, pubHex: string): string {
  const clean = name.trim().replace(/[-\s]/g, '').slice(0, 16).toUpperCase()
  return `${clean}${suffixOfV1(pubHex)}`
}

/** 输入归一化：大写、去分隔符、易混字符归一（O→0、I/L→1、U→V）。 */
function normalizeNC(input: string): string {
  return input.trim().toUpperCase().replace(/[-\s]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V')
}

// 发布号码声明：把「我的号(=身份指纹) -> 我的签名名片」发到中继。号码无用户输入，自动算。
export async function publishNCNumber(): Promise<string> {
  const id = await getIdentity()
  if (!id) throw new Error('还没有身份')
  const number = await makeNCNumber(id.edPubHex)
  const prof = await getProfile(id.edPubHex)
  const card = await makeMyCard(prof?.displayName || '') // 签名名片：含身份+加密公钥
  const content = JSON.stringify({ number, card, ts: Date.now(), v: 2 })
  // 国内慢网络给 8 秒等待；仍连不上则明确提示，让用户知道该换转话站或联网
  if (!(await relay.waitForConnection(8000))) throw new Error('转话站还没连上，请检查网络或在「我」页添加国内可用的转话站')
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.NC_CLAIM,
    [['p', id.edPubHex], ['n', number], ['v', '2']], content)
  if (!relay.publish(ev)) throw new Error('转话站暂时发不出去，请稍后再试或换一个转话站')
  return number
}

export interface NCResolution { number: string; pub: string; card: Profile }

// 输入号码找人：按号查声明，聚合窗口内全部有效声明取最优（v2 优先、同版本取最早声明）。
// 严格校验——v2：号码必须等于从签名者公钥重算的指纹；v1 旧号按旧规则校验。伪造一律拒收。
export function resolveNCNumber(input: string, timeoutMs = 8000): Promise<NCResolution | null> {
  const number = normalizeNC(input)
  if (!/^[0-9A-Z]{6,20}$/.test(number)) return Promise.resolve(null)
  return new Promise(resolve => {
    let done = false
    let close: (() => void) | null = null
    let best: { number: string; pub: string; card: Profile; v: number; ts: number } | null = null
    const finish = () => {
      if (done) return
      done = true
      if (close) close()
      resolve(best ? { number: best.number, pub: best.pub, card: best.card } : null)
    }
    close = relay.queryOnce(
      [{ kinds: [EVENT_KIND.NC_CLAIM], '#n': [number] }],
      'nc-lookup-' + number,
      (ev: WireEvent) => {
        if (ev.kind !== EVENT_KIND.NC_CLAIM) return
        void (async () => {
          const okEv = await verifyEvent(ev)
          if (!okEv || done) return
          try {
            const body = JSON.parse(ev.content)
            if (!body || body.number !== number || !body.card) return
            // G-I 修复（#948）：publishNCNumber 写的是 ContactCard 包裹 `{ p: Profile, ts }`，
            // 而旧版 resolve 把 body.card 当扁平 Profile 读（body.card.pubkey 永远是 undefined → 全被丢弃，
            // 导致按 NC 号查人永远「查无结果」）。这里兼容两种结构，统一归一成 Profile 再验签。
            const rawCard = body.card
            const card: Profile = rawCard && typeof rawCard === 'object' && rawCard.p && typeof rawCard.p === 'object'
              ? rawCard.p
              : rawCard
            if (!card || typeof card !== 'object' || !card.pubkey || !card.sig) return
            // 防伪铁律：v2 号必须 = 签名者公钥的指纹（重算比对）；对不上即伪造，拒收。
            const isV2 = (await makeNCNumber(ev.pub)) === body.number
            if (!isV2) {
              // v1 旧号兼容校验：末 4 位是旧后缀，名字部分 + 签名者公钥重算必须一致
              if (number.length < 6) return
              const namePart = number.slice(0, -4)
              if (makeNCNumberV1(namePart, ev.pub) !== number) return
            }
            if (card.pubkey !== ev.pub) return
            // 名片本身也要验签（中继上的内容不可信）
            const ok = await verify(card.pubkey, card.sig, profileCanonical(card))
            if (!ok || done) return
            const cand = { number, pub: ev.pub, card, v: isV2 ? 2 : 1, ts: Number(body.ts) || 0 }
            if (!best || cand.v > best.v || (cand.v === best.v && cand.ts < best.ts)) best = cand
          } catch { /* ignore */ }
        })()
      },
      timeoutMs
    )
    setTimeout(finish, timeoutMs + 500) // 兜底关掉，窗口内收齐即取最优
  })
}
