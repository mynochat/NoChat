// 多设备身份交接（新设备发起 → 老设备扫码批准）。
// 铁律：身份 = 12 词身份码，绝不明文上网。
//
// 流程：
//  1) 新设备（没有身份）点「从老设备迁移」→ createClaim()：
//     内存里生成一次性 X25519 密钥对（不落盘、不当身份）+ 随机 sessionId。
//     二维码内容 = 当前站点/#/add-device?s=<sessionId>&x=<临时xPub>（不含任何身份信息）。
//     同时通过 relay 持续订阅 #claim=<sessionId> 等待批准。
//  2) 老设备（有身份）用浏览器扫码 → 打开 /add-device 页 → 用户确认 →
//     approveHandoff()：用新设备临时 xPub 加密身份码，发 IDENTITY_HANDOFF 事件
//     （标签带 claim=sessionId；content 是密文，中继看不到内容）。
//  3) 新设备收到事件 → 用内存里的临时 xPriv 解密 → 核对 SAS/指纹 → restoreFromPhrase → 恢复通讯录。
//
// 安全边界（2026-12-05 加固，04 篇 G03 / §6.5 S-6.5-1..4）：
//  - 二维码泄露了也只能让对方「请求批准」，拿不到身份；批准权永远在老设备手里。
//  - 中继只见密文与随机 session 标签。
//  - 临时密钥只在当前页面内存，关页即失效；session 一次性（拿到即停止订阅）。
//  - **SAS 短认证码**：两端从同一个 ECDH 共享秘密派生 6 位数字（HKDF-SHA256）。
//    老设备批准前显示、新设备解密后显示，用户肉眼比对一致才算接入 —— 这是防
//    「旁观者抢在真机之前注入自己身份」的唯一手段（新设备此时还没有身份，无法验签）。
//  - **身份指纹**：fp = 批准者 edPub 前 6 hex；既校验「自称」与真实签名者一致，
//    也校验「身份码派生出的公钥」确实属于签名者（防转发别人的码）。
//  - **exp 过期**：批准载荷带 exp（默认 3 分钟），过期事件一律拒收（防事后补投/重放）。
//  - 旧版本（v1 纯 12 词 / v2 JSON 无 sas）仍可解，但 meta.verified=false，UI 必须降级提示。
import { toHex, fromHex, toB64, fromB64, deriveIdentity } from './crypto'
// 低版本 iOS 兼容（2026-12-12）：WebCrypto 的 X25519 iOS Safari 17 才有、HKDF deriveBits
// 也很晚 —— 交接流程（添加设备）在老 iOS 上会静默失败。这里所有 X25519/HKDF 都改成
// 「原生可用走原生，否则纯 ES5 回退」，shared secret 字节级一致（见 handoff-crypto.test.ts）。
// 2026-12-13：noble 换成本地 curve-es5（tweetnacl）+ WebCrypto HMAC HKDF，主包零 BigInt。
import { x25519PublicKey, x25519SharedSecret } from './curve-es5'
import { hkdfSha256 } from './hkdf'
import { caps } from './capabilities'
import { phraseToBytes } from './mnemonic'
import { buildSignedEvent } from './events'
import { EVENT_KIND, TAGS } from './types'
import type { WireEvent, DeviceInfo } from './types'
import { relay } from './relay'
import { getIdentity, getDeviceId, listDevices, saveDevices } from './db'
import { syncDevice } from './sync'
import { scannableBase } from './config'

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 添加设备二维码的有效期：3 分钟（方案 §1.2 路径 B / B2 页脚文案） */
export const HANDOFF_TTL_MS = 180000

/** 批准载荷版本：3 起带 sas / fp / exp（v1 纯 12 词，v2 带设备清单） */
export const HANDOFF_PAYLOAD_VERSION = 3

/**
 * SAS 派生域（跨端必须逐字一致，改了就是全端不兼容）。
 * 规格 S-6.5-1 原文写作 `HKDF(shared, "nochat-handoff-sas")`，此处按 RFC 5869 落地：
 *   salt = 空（规格未指定，取空 salt 即 HKDF 默认）
 *   info = "nochat-handoff-sas"（规格原文）+ "|<批准者 edPub 小写 hex>"（见 deriveHandoffSas 注释）
 * 之所以在 info 后缀批准者公钥：只用 shared 派生时，拿到二维码的攻击者能算出同一个 6 位数，
 * 双端比对必然"一致"，SAS 就失效了 —— 绑定批准者后攻击者算出的值必然不同。
 * 这是对规格的必要加固，不是偏离；跨端实现照此拼接 info 即可互通。
 */
const SAS_SALT = ''
const SAS_INFO = 'nochat-handoff-sas'

export interface HandoffClaim {
  sessionId: string
  xPubHex: string       // 给老设备加密用的临时公钥
  xSeedHex: string      // 新设备本地解密用的临时私钥种子（只在内存）
  url: string           // 二维码内容（#/add-device?s=...&x=...）
}

/** 交接事件里附带的多设备元信息（方案 §3.4：新设备凭它一次性认全三端）。 */
export interface HandoffMeta {
  deviceId?: string
  deviceList?: DeviceInfo[]
  rev?: number
  /** 6 位 SAS 短认证码（两端应显示同一串，用户比对） */
  sas?: string
  /** 批准者身份指纹（edPub 前 6 hex） */
  fingerprint?: string
  /** 载荷过期时间（ms）；0 表示旧版本载荷没带 */
  exp?: number
  /** 是否通过了 v3 全部校验（sas/fp/exp/短语归属）；旧版本载荷为 false */
  verified?: boolean
  /** 是否旧版本载荷（v1/v2），UI 需要降级提示 */
  legacy?: boolean
}

/** 交给 UI 的待确认交接（用户核对 SAS 后再决定是否接受）。 */
export interface HandoffOffer {
  phrase: string
  fromPub: string
  meta: HandoffMeta
  sas: string
  fingerprint: string
  exp: number
  verified: boolean
  legacy: boolean
}

/** 老设备侧的批准预览：先拿到 SAS 给用户看，确认后才发布。 */
export interface HandoffApproval {
  sas: string
  fingerprint: string
  exp: number
  approve(phrase: string): Promise<boolean>
}

/** 身份指纹：edPub 前 6 个 hex（24 bit），用于人眼核对。格式不对返回空串。 */
export function identityFingerprint(pubHex: string): string {
  const h = String(pubHex || '').toLowerCase()
  return /^[0-9a-f]{64}$/.test(h) ? h.slice(0, 6) : ''
}

/**
 * 从 ECDH 共享秘密 + **批准者身份公钥**派生 6 位 SAS（HKDF-SHA256 → 前 4 字节 → mod 1e6）。
 *
 * 为什么必须绑定 approverPubHex（G03 的真正命门）：
 * 只用 shared 派生时，任何拿到二维码（含临时 xPub）的攻击者都能算出**同一个** 6 位数，
 * 用户比对两端会看到相同的码 —— SAS 形同虚设。绑定批准者公钥后：
 *   老设备算 HKDF(shared, 我的 edPub) → 屏上显示；
 *   新设备算 HKDF(shared, 事件签名者 ev.pub) → 屏上显示。
 * 两者相等 **当且仅当** 事件确实由老设备签出；攻击者用自己的身份签，SAS 必然不同，
 * 用户一比就露馅。这正是 §6.5「新设备还没有身份、无法验签，认证只能靠 SAS」的落点。
 */
export async function deriveHandoffSas(shared: ArrayBuffer | Uint8Array, approverPubHex: string): Promise<string> {
  const approver = String(approverPubHex || '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(approver)) throw new Error('handoff sas: approver pubkey required')
  // HKDF-SHA256：RFC 5869 标准实现，只依赖 WebCrypto HMAC-SHA256（iOS 11+），
  // 与 WebCrypto deriveBits 逐字节等价（单测对照）；老 iOS 也能跑。shared 无论来自
  // 原生 X25519 还是纯 JS 回退，都是同一份 ECDH 字节，两端 SAS 必然一致。
  const bytes = shared instanceof Uint8Array ? shared : new Uint8Array(shared)
  const u = await hkdfSha256(bytes, enc.encode(SAS_SALT), enc.encode(`${SAS_INFO}|${approver}`), 32)
  const n = (((u[0] << 24) | (u[1] << 16) | (u[2] << 8) | u[3]) >>> 0) % 1000000
  return String(n).padStart(6, '0')
}

function b64urlNoPad(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b)
  return toB64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64urlToBuf(s: string): ArrayBuffer {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const u = fromB64(b64)
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
}
function b64urlToHex(s: string): string {
  return toHex(fromB64(s.replace(/-/g, '+').replace(/_/g, '/')))
}

function currentBase(): string {
  // 二维码必须手机能扫：本地/回环/局域网地址回退到公网可信入口（GitHub Pages），
  // fork/在线域名保持跟随当前站点（抗封铁律）。
  return scannableBase().replace(/\/$/, '')
}

// ---- X25519 双实现：原生 WebCrypto（iOS 17+）优先，纯 ES5 回退 ----
// 纯 JS 与 WebCrypto 的 X25519 是同一条曲线同一套运算：scalarMult(basePoint, scalar)
// 生成公钥、scalarMult 得 shared secret，字节级一致（对照单测 handoff-crypto.test.ts）。
// 私钥种子 = 32B 任意字节（两种实现同构），因此临时密钥格式完全兼容，老事件也能解。

/**
 * 生成一次性 X25519 密钥（32B 私钥种子 + 32B raw 公钥）。
 * 原生可用（iOS 17+/桌面）：generateKey 一次拿到密钥对，公钥 exportKey('raw')、
 * 种子取 pkcs8 末尾 32 字节 —— WebCrypto 没有"从种子重建公钥"的 API，所以公钥必须
 * 在生成时一并拿到；原生不可用（老 iOS）或任何一步抛错 → 纯 JS：随机种子 + 标量乘基点。
 * 两种实现的种子/公钥形态完全同构，存储与协议格式不变。
 */
async function newX25519Keypair(): Promise<{ seed: Uint8Array; pub: Uint8Array }> {
  if (caps().subtleX25519) {
    try {
      const kp = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']) as CryptoKeyPair
      const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))
      const seed = pkcs8.slice(pkcs8.length - 32) // pkcs8 X25519 私钥末尾 32 字节就是私钥种子
      return { seed, pub }
    } catch { /* 构造通过但真跑失败（部分 iOS 版本）→ 纯 JS 回退 */ }
  }
  const seed = crypto.getRandomValues(new Uint8Array(32))
  return { seed, pub: x25519PublicKey(seed) }
}

/** ECDH：我的私钥种子 × 对方 raw 公钥 → 32B shared secret（字节级跨实现一致）。 */
async function x25519Shared(seed: Uint8Array, peerPubRaw: Uint8Array): Promise<Uint8Array> {
  if (caps().subtleX25519) {
    try {
      const pkcs8 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20, ...seed])
      const priv = await crypto.subtle.importKey('pkcs8', pkcs8.buffer as BufferSource, { name: 'X25519' }, false, ['deriveBits'])
      const peer = await crypto.subtle.importKey('raw', peerPubRaw.buffer.slice(peerPubRaw.byteOffset, peerPubRaw.byteOffset + peerPubRaw.byteLength) as BufferSource, { name: 'X25519' }, false, [])
      return new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, priv, 256))
    } catch { /* 纯 JS 回退 */ }
  }
  return x25519SharedSecret(seed, peerPubRaw)
}

// 新设备：生成一次性密钥对与扫码地址。
// 二维码指向 #/add-device（方案 §1.2 路径 B：新设备永远出码，其它端永远扫）。
export async function createClaim(baseUrl?: string): Promise<HandoffClaim> {
  // X25519 双实现（原生优先 / 纯 JS 回退）：种子+公钥一次生成，格式与老端完全兼容
  const { seed, pub } = await newX25519Keypair()
  const xSeedHex = toHex(seed)
  const xPubHex = toHex(pub)
  const sessionId = toHex(crypto.getRandomValues(new Uint8Array(16)))
  const base = (baseUrl || currentBase()).replace(/\/$/, '')
  const url = `${base}/#/add-device?s=${sessionId}&x=${b64urlNoPad(fromHex(xPubHex))}`
  return { sessionId, xPubHex, xSeedHex, url }
}

/**
 * 老设备：准备批准（不发布）。先拿到 sas/fingerprint 给用户核对，再调 approve(phrase)。
 * 返回 null 表示本机还没有身份。
 */
export async function prepareHandoff(
  sessionId: string,
  newXPubB64url: string,
  opts?: { edSeedHex?: string; edPubHex?: string; meta?: HandoffMeta; ttlMs?: number }
): Promise<HandoffApproval | null> {
  const xPubHex = b64urlToHex(newXPubB64url)
  // X25519 双实现：原生优先，老 iOS（无 WebCrypto X25519）落纯 JS —— shared 字节级一致
  const eph = await newX25519Keypair()
  const ephPubRaw = eph.pub
  const shared = await x25519Shared(eph.seed, fromHex(xPubHex))

  // 先确定「我是谁」，再派生 SAS —— SAS 必须绑定批准者公钥（见 deriveHandoffSas 注释）。
  const myId = await getIdentity()
  const seed = opts?.edSeedHex || myId?.edSeedHex
  const pub = opts?.edPubHex || myId?.edPubHex
  if (!seed || !pub) return null
  // 收窄后捕获为常量：approve 是闭包，TS 不会把外层的窄化带进去
  const signSeed: string = seed
  const signPub: string = pub
  const fingerprint = identityFingerprint(pub)
  if (!fingerprint) return null
  const sas = await deriveHandoffSas(shared, signPub)
  const exp = Date.now() + (opts?.ttlMs ?? HANDOFF_TTL_MS)
  const meta = opts?.meta

  async function approve(phrase: string): Promise<boolean> {
    const key = await crypto.subtle.importKey('raw', shared as unknown as BufferSource, { name: 'AES-GCM' }, false, ['encrypt'])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    // 载荷版本 3：phrase + 设备清单 + exp/sas/fp（旧端读不懂会忽略，不影响其解出 phrase）
    const payload = JSON.stringify({
      v: HANDOFF_PAYLOAD_VERSION,
      phrase: phrase.trim(),
      deviceId: meta?.deviceId || await getDeviceId(),
      deviceList: meta?.deviceList || await listDevices(),
      rev: meta?.rev || Date.now(),
      exp,
      sas,
      fp: fingerprint
    })
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(payload))
    const content = `${toB64(ephPubRaw)}:${toB64(iv)}:${toB64(cipher)}`
    // 2026-12-15 修（跨端 E2E 抓到的 P0）：主网中继基本都不给自定义标签建索引，
    // 订阅 `#claim` 会被直接 CLOSED（"unsupported: #claim is not indexed"），
    // 交接载荷根本投不进新设备。所以同时打标准 `p` 标签（NIP-01 必索引、聊天主链路也用它），
    // 新设备按 `#p=<自己的临时公钥>` 订阅；`claim` 标签保留做会话绑定与防串台。
    const ev = await buildSignedEvent(signSeed, signPub, EVENT_KIND.IDENTITY_HANDOFF,
      [[TAGS.claim, sessionId], [TAGS.recipient, xPubHex], [TAGS.version, '1']], content)
    // 等中继连上再发，最多 8 秒（国内慢网络给足时间）
    for (let i = 0; i < 40 && !relay.hasConnection(); i++) await new Promise(r => setTimeout(r, 200))
    // 发布失败（全部中继都在冷却/刚断线）时短暂重试：交接只发一次，丢了新设备就永远等不到。
    for (let attempt = 0; attempt < 3; attempt++) {
      if (relay.publish(ev)) return true
      await new Promise(r => setTimeout(r, 600))
    }
    return false
  }

  return { sas, fingerprint, exp, approve }
}

// 老设备：用新设备临时公钥加密身份码并发布交接事件（一步到位版，内部走 prepareHandoff）。
// edSeedHex/edPubHex 是老设备自己的身份，用来给事件签名（证明是签名者发的）。
// 同号任意一端都能批准（三端平等）：附带自己的 deviceId 与设备清单，新设备一次认全三端。
export async function approveHandoff(
  sessionId: string,
  newXPubB64url: string,
  phrase: string,
  edSeedHex?: string,
  edPubHex?: string,
  meta?: HandoffMeta
): Promise<boolean> {
  const prep = await prepareHandoff(sessionId, newXPubB64url, { edSeedHex, edPubHex, meta })
  if (!prep) return false
  return prep.approve(phrase)
}

/** 解密 + 全套安全校验（G03）。任何一项不通过都返回 null（静默忽略，不打断会话）。 */
async function openOffer(ev: WireEvent, xPriv: Uint8Array): Promise<HandoffOffer | null> {
  const [ephB64, ivB64, cipherB64] = ev.content.split(':')
  if (!ephB64 || !ivB64 || !cipherB64) return null
  const shared = await x25519Shared(xPriv, fromB64(ephB64))
  const key = await crypto.subtle.importKey('raw', shared as BufferSource, { name: 'AES-GCM' }, false, ['decrypt'])
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(ivB64) as BufferSource }, key, fromB64(cipherB64) as BufferSource)
  const text = dec.decode(plain).trim()

  // 兼容 v1（纯 12 词）与 v2/v3（JSON）
  let phrase = text
  let payload: Record<string, any> | null = null
  if (text.startsWith('{')) {
    try { payload = JSON.parse(text) as Record<string, any> } catch { return null }
    phrase = String(payload.phrase || '').trim()
  }
  // 身份码必须能解成种子（带 nc1 前缀也行），否则直接丢
  try { phraseToBytes(phrase) } catch { return null }

  const fromPub = ev.pub
  const fingerprint = identityFingerprint(fromPub)
  if (!fingerprint) return null
  // SAS 用「事件签名者公钥」重算：攻击者签自己的身份 → 与老设备屏上的值不同。
  const localSas = await deriveHandoffSas(shared, fromPub)
  const version = Number(payload?.v || 0)
  const legacy = version < HANDOFF_PAYLOAD_VERSION

  if (!legacy) {
    // S-6.5-4 exp：过期拒收（防事后补投、防旧会话重放）
    const exp = Number(payload?.exp)
    if (!Number.isFinite(exp) || exp <= 0 || Date.now() > exp) return null
    // S-6.5-4 补：exp 不得超过 TTL 上限，否则攻击者可用超长 exp 绕开"事后补投"防护
    if (exp > Date.now() + HANDOFF_TTL_MS) return null
    // S-6.5-1 sas：载荷里的 sas 必须等于本地按签名者重算的值（不是本会话的载荷一律丢）
    if (String(payload?.sas ?? '') !== localSas) return null
    // S-6.5-2 指纹：批准者自称的 fp 必须等于真实签名者
    if (String(payload?.fp ?? '').toLowerCase() !== fingerprint) return null
    // S-6.5-2 补：身份码派生出的公钥必须就是签名者本人（防转发别人的身份码）
    try {
      const derived = await deriveIdentity(phraseToBytes(phrase))
      if (identityFingerprint(derived.edPubHex) !== fingerprint) return null
    } catch { return null }
  }

  const meta: HandoffMeta = {
    deviceId: payload?.deviceId,
    deviceList: payload?.deviceList,
    rev: payload?.rev,
    sas: localSas,
    fingerprint,
    exp: Number(payload?.exp) || 0,
    verified: !legacy,
    legacy
  }
  return { phrase, fromPub, meta, sas: localSas, fingerprint, exp: meta.exp || 0, verified: !legacy, legacy }
}

/** 接受后把老设备给的设备清单登记进来（自己由 initMyDevice 负责，避免重复）。 */
export async function mergeDeviceList(meta: HandoffMeta): Promise<void> {
  if (!Array.isArray(meta.deviceList) || !meta.deviceList.length) return
  const myDevice = await getDeviceId()
  const merged = new Map<string, DeviceInfo>()
  for (const d of await listDevices()) merged.set(d.id, d)
  for (const d of meta.deviceList) {
    if (!d?.id || d.id === myDevice) continue
    const cur = merged.get(d.id)
    merged.set(d.id, cur ? { ...cur, ...d } : d)
  }
  await saveDevices([...merged.values()])
  for (const d of meta.deviceList) if (d?.id && d.id !== myDevice) syncDevice(d, meta.rev || Date.now())
}

/**
 * 新设备：订阅等待批准（**带用户确认**的安全版）。
 *  - check(offer)：UI 显示 SAS + 指纹，用户与老设备屏幕比对后返回 true/false；
 *    返回 false 表示"这不是我要的那台设备"，保持订阅继续等真正的批准。
 *  - onAccepted(offer)：已接受，设备清单已合并，可以 restoreFromPhrase 了。
 * 返回 cancel()。
 */
import { diag } from './diag'
export function waitForHandoffOffer(
  sessionId: string,
  xSeedHex: string,
  check: (offer: HandoffOffer) => boolean,
  onAccepted: (offer: HandoffOffer) => void,
  ttlMs = HANDOFF_TTL_MS
): () => void {
  let done = false
  // 低版本 iOS 兼容：临时私钥只持有 32B 种子（openOffer 内部走 x25519Shared 双实现），
  // 不再 importKey('pkcs8', X25519)（iOS 17 前直接抛 NotSupportedError → 交接永远收不到）。
  const xSeed = fromHex(xSeedHex)
  if (xSeed.length !== 32) throw new Error('handoff: bad xSeedHex length')

  const off = relay.onEvent(async (ev: WireEvent) => {
    if (done || ev.kind !== EVENT_KIND.IDENTITY_HANDOFF) return
    diag('HANDOFF_EVENT', ev.id?.slice(0, 8), ev.tags.find(t => t[0] === TAGS.claim)?.[1]?.slice(0, 8) || 'no-claim')
    if (!ev.tags.some(t => t[0] === TAGS.claim && t[1] === sessionId)) return
    let offer: HandoffOffer | null = null
    try { offer = await openOffer(ev, xSeed); diag('OFFER_DECRYPT', offer ? 'ok' : 'null') } catch (e) { diag('OFFER_DECRYPT_ERR', String(e)); return }
    if (!offer || done) return
    let accepted = false
    try { accepted = check(offer) === true } catch { accepted = false }
    if (!accepted) return                                          // 用户不认（SAS 不符）→ 继续等
    try { await mergeDeviceList(offer.meta) } catch { /* 设备清单合并失败不影响身份恢复 */ }
    if (done) return
    done = true
    cancel()
    onAccepted(offer)
  })

  // 持续订阅「发给我的临时公钥」的交接事件。
  // 2026-12-15：主网中继不给自定义 `claim` 标签建索引（REQ 直接被 CLOSED：
  // "unsupported: #claim is not indexed"），所以改成标准 `#p`（NIP-01 必索引，
  // 聊天主链路一直靠它）；会话绑定仍由回调里的 `claim` 标签判断兜底。
  const xPubHex = toHex(x25519PublicKey(xSeed))
  const subId = `nochat-claim-${sessionId.slice(0, 8)}`
  const since = Math.floor(Date.now() / 1000) - 300
  diag('WAIT_START', subId, xPubHex.slice(0, 8))
  const kindSubId = subId + '-kind'
  const sendReq = () => {
    relay.openTaggedSubscription(TAGS.recipient, xPubHex, subId, since)
    relay.openKindSubscription([EVENT_KIND.IDENTITY_HANDOFF], kindSubId, since)
  }
  sendReq()
  const reqRetry = setInterval(sendReq, 1500)

  const timer = setTimeout(() => { done = true; cancel() }, ttlMs)
  function cancel() {
    clearInterval(reqRetry)
    clearTimeout(timer)
    off()
    relay.closeSubscription(subId)
  }
  return cancel
}

// 新设备：订阅等待老设备批准。拿到后用临时私钥解密身份码，返回明文 12 词。
// 回调第三参 meta 带老设备的 deviceId、设备清单，以及 sas/fingerprint/verified（旧版载荷为 false）。
//
// ⚠️ 这是「无人工比对」的自动接受版，只保留给既有调用方。它对 G03 的防护是：
//   **只接受通过 v3 全套校验（sas/指纹/exp/身份码归属）的载荷**；旧版 v1/v2 载荷
//   （攻击者最容易伪造的形态，没有任何 SAS 可对）一律拒绝，绝不静默恢复。
//   要支持旧端，UI 必须改用 waitForHandoffOffer 让用户亲眼比对 SAS。
export function waitForHandoff(
  sessionId: string,
  xSeedHex: string,
  onPhrase: (phrase: string, fromPub: string, meta: HandoffMeta) => void,
  ttlMs = HANDOFF_TTL_MS
): () => void {
  return waitForHandoffOffer(
    sessionId,
    xSeedHex,
    offer => offer.verified === true,   // 自动路径不接受未验证载荷（G03）
    offer => onPhrase(offer.phrase, offer.fromPub, offer.meta),
    ttlMs
  )
}
