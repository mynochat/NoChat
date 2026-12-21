// 传播三件套（P0-1）：NC口令 + 纯数据二维码 + 统一解析。
//
// 目标：把加好友信息变成一段可以在任何聊天工具里复制粘贴的纯文本，
// 微信/WhatsApp 不会拦文字，微信扫一扫对非 URL 二维码也只显示文本。
//
// 格式：NCADD:{base64url(JSON(ContactCard))}
//   ContactCard 含签名名片（昵称/头像/公钥/加密公钥），对方粘贴回来即解析加好友。
//   裸 NC号 是退化形式，两者共用解析入口。

const PREFIX = 'NCADD:'
const COMPACT_PREFIX = 'NCQ1:'
const COMPACT2_PREFIX = 'NCQ2:'
const COMPACT3_PREFIX = 'NCQ3:'

/** 把我的签名名片编码为 NC 口令（一段可复制粘贴的纯文本）。 */
export function makeSpreadCommand(cardJson: string): string {
  return PREFIX + toB64Url(cardJson)
}

/** 解析用户输入：支持 NCADD: 口令、裸 NC号（6-20 位字母数字）。 */
export type SpreadInput =
  | { type: 'command'; cardJson: string }
  | { type: 'nc'; nc: string }
  | null

export function parseSpreadInput(input: string): SpreadInput {
  const raw = input.trim()
  if (!raw) return null
  // ① 紧凑名片码：NCQ3 / NCQ2 / NCQ1（复制到输入框也能直接加好友）
  const compact = decodeCardCompact3(raw) || decodeCardCompact2(raw) || decodeCardCompact(raw)
  if (compact) return { type: 'command', cardJson: compact }


  // ② NCADD: 口令
  if (raw.toUpperCase().startsWith(PREFIX)) {
    const payload = raw.slice(PREFIX.length).trim()
    const json = fromB64Url(payload)
    if (json) return { type: 'command', cardJson: json }
    return null
  }

  // ③ 裸 NC号（含空格/短横线容错，Crockford base32 字符集）
  const cleaned = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V')
  if (/^[0-9A-Z]{6,20}$/.test(cleaned)) return { type: 'nc', nc: cleaned }

  return null
}

// ---------- base64url（无 +/=，聊天工具不截断） ----------
function toB64Url(s: string): string {
  const b64 = btoa(unescape(encodeURIComponent(s)))
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64Url(s: string): string | null {
  try {
    const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
    const padded = b64 + '='.repeat((4 - b64.length % 4) % 4)
    return decodeURIComponent(escape(atob(padded)))
  } catch { return null }
}

/** 名片 → URL 查询参数（base64url，无 +/=，可直接拼在 ?add= 后面）。 */
export function encodeCardParam(cardJson: string): string {
  return toB64Url(cardJson)
}

/** ---------- 紧凑名片码（二维码专用） ----------
 * 老码把整张 JSON 名片塞进 URL，base64 后仍很长，二维码模块太密，iPhone 相机经常识别不出。
 * 紧凑格式只保留验签必需字段，并把 64/128 位 hex 转回原始字节再 base64url：
 *   pubkey 64hex → 43 字符，xpub 64hex → 43 字符，sig 128hex → 86 字符。
 * 还原后仍是同一张 JSON 名片，parseCard 的签名校验完全不变。
 */
export function encodeCardCompact(cardJson: string): string {
  const card = JSON.parse(cardJson) as { p?: any; ts?: number }
  const p = card?.p
  if (!p?.pubkey || !p?.xpub || !p?.sig) throw new Error('invalid card')
  const compact = [
    hexToB64Url(p.pubkey),
    hexToB64Url(p.xpub),
    String(p.displayName || ''),
    hexToB64Url(p.sig),
    Number(p.updatedAt) || 0,
    Number(card.ts) || 0,
  ]
  return COMPACT_PREFIX + toB64Url(JSON.stringify(compact))
}

/** 紧凑码还原为原名片 JSON；不是紧凑码或损坏则返回 null。 */
export function decodeCardCompact(text: string): string | null {
  const raw = String(text || '').trim()
  if (!raw.toUpperCase().startsWith(COMPACT_PREFIX)) return null
  try {
    const json = fromB64Url(raw.slice(COMPACT_PREFIX.length))
    const arr = JSON.parse(json || '') as unknown[]
    if (!Array.isArray(arr) || arr.length < 6) return null
    const profile = {
      pubkey: b64UrlToHex(String(arr[0])),
      xpub: b64UrlToHex(String(arr[1])),
      displayName: String(arr[2] || ''),
      realName: '',
      avatar: '',
      bio: '',
      sig: b64UrlToHex(String(arr[3])),
      updatedAt: Number(arr[4]) || 0,
    }
    if (!profile.pubkey || !profile.xpub || !profile.sig) return null
    return JSON.stringify({ p: profile, ts: Number(arr[5]) || 0 })
  } catch { return null }
}

function b64UrlFromBytes(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function bytesFromB64Url(s: string): Uint8Array {
  const b64 = String(s || '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = b64 + '='.repeat((4 - b64.length % 4) % 4)
  const bin = atob(padded)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function hexToB64Url(hex: string): string {
  const clean = String(hex || '').trim()
  if (!clean || clean.length % 2 || !/^[0-9a-fA-F]+$/.test(clean)) throw new Error('invalid hex')
  const pairs = clean.match(/../g) || []
  return b64UrlFromBytes(new Uint8Array(pairs.map(x => parseInt(x, 16))))
}

function b64UrlToHex(s: string): string {
  return Array.from(bytesFromB64Url(s)).map(b => b.toString(16).padStart(2, '0')).join('')
}

/** URL ?add= 参数 → 名片 JSON；损坏返回 null（不抛错）。 */
export function decodeCardParam(param: string): string | null {
  const raw = String(param || '').trim()
  if (!raw) return null
  return fromB64Url(raw)
}

/** ---------- 二进制紧凑码 NCQ2（二维码专用，比 NCQ1 更稀） ----------
 * 帧格式：version(1) + pubkey(32B) + xpub(32B) + sig(64B) + updatedAt(8B) + nameLen(1) + name(UTF8) + ts(8B)
 * 不套 JSON、不套外层 base64，直接整帧 base64url；还原后仍是原签名名片。
 */
export function encodeCardCompact2(cardJson: string): string {
  const card = JSON.parse(cardJson) as { p?: any; ts?: number }
  const p = card?.p
  if (!p?.pubkey || !p?.xpub || !p?.sig) throw new Error('invalid card')
  const pub = hexBytes(p.pubkey, 32)
  const xpub = hexBytes(p.xpub, 32)
  const sig = hexBytes(p.sig, 64)
  const name = new TextEncoder().encode(String(p.displayName || ''))
  if (name.length > 255) throw new Error('name too long')
  const frame = new Uint8Array(1 + 32 + 32 + 64 + 8 + 1 + name.length + 8)
  let o = 0
  frame[o++] = 2
  frame.set(pub, o); o += 32
  frame.set(xpub, o); o += 32
  frame.set(sig, o); o += 64
  new DataView(frame.buffer).setBigUint64(o, BigInt(Number(p.updatedAt) || 0)); o += 8
  frame[o++] = name.length
  frame.set(name, o); o += name.length
  new DataView(frame.buffer).setBigUint64(o, BigInt(Number(card.ts) || 0))
  return COMPACT2_PREFIX + b64UrlFromBytes(frame)
}

export function decodeCardCompact2(text: string): string | null {
  const raw = String(text || '').trim()
  if (!raw.toUpperCase().startsWith(COMPACT2_PREFIX)) return null
  try {
    const bytes = bytesFromB64Url(raw.slice(COMPACT2_PREFIX.length))
    if (bytes.length < 146 || bytes[0] !== 2) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let o = 1
    const pub = bytesToHex(bytes.slice(o, o + 32)); o += 32
    const xpub = bytesToHex(bytes.slice(o, o + 32)); o += 32
    const sig = bytesToHex(bytes.slice(o, o + 64)); o += 64
    const updatedAt = Number(view.getBigUint64(o)); o += 8
    const nameLen = bytes[o++]
    if (o + nameLen + 8 > bytes.length) return null
    const displayName = new TextDecoder().decode(bytes.slice(o, o + nameLen)); o += nameLen
    const ts = Number(view.getBigUint64(o))
    return JSON.stringify({
      p: { pubkey: pub, xpub, displayName, realName: '', avatar: '', bio: '', sig, updatedAt },
      ts
    })
  } catch { return null }
}

/** ---------- 二进制紧凑码 NCQ3（比 NCQ2 更短） ----------
 * NCQ2 的 ?ts 不参与验签，NCQ3 直接去掉；updatedAt 用 48 位整数，省 2 字节。
 * 帧格式：version(1) + pubkey(32B) + xpub(32B) + sig(64B) + updatedAt(6B) + nameLen(1) + name(UTF8)
 * 还原后仍是原签名名片，parseCard 的签名校验完全不变。
 */
export function encodeCardCompact3(cardJson: string): string {
  const card = JSON.parse(cardJson) as { p?: any; ts?: number }
  const p = card?.p
  if (!p?.pubkey || !p?.xpub || !p?.sig) throw new Error('invalid card')
  const pub = hexBytes(p.pubkey, 32)
  const xpub = hexBytes(p.xpub, 32)
  const sig = hexBytes(p.sig, 64)
  const name = new TextEncoder().encode(String(p.displayName || ''))
  if (name.length > 255) throw new Error('name too long')
  const updatedAt = Number(p.updatedAt) || 0
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 0 || updatedAt > 0xFFFFFFFFFFFF) throw new Error('updatedAt out of range')
  const frame = new Uint8Array(1 + 32 + 32 + 64 + 6 + 1 + name.length)
  let o = 0
  frame[o++] = 3
  frame.set(pub, o); o += 32
  frame.set(xpub, o); o += 32
  frame.set(sig, o); o += 64
  writeUint48(frame, o, updatedAt); o += 6
  frame[o++] = name.length
  frame.set(name, o)
  return COMPACT3_PREFIX + b64UrlFromBytes(frame)
}

export function decodeCardCompact3(text: string): string | null {
  const raw = String(text || '').trim()
  if (!raw.toUpperCase().startsWith(COMPACT3_PREFIX)) return null
  try {
    const bytes = bytesFromB64Url(raw.slice(COMPACT3_PREFIX.length))
    if (bytes.length < 136 || bytes[0] !== 3) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let o = 1
    const pub = bytesToHex(bytes.slice(o, o + 32)); o += 32
    const xpub = bytesToHex(bytes.slice(o, o + 32)); o += 32
    const sig = bytesToHex(bytes.slice(o, o + 64)); o += 64
    const updatedAt = readUint48(view, o); o += 6
    const nameLen = bytes[o++]
    if (o + nameLen !== bytes.length) return null
    const displayName = new TextDecoder().decode(bytes.slice(o, o + nameLen))
    return JSON.stringify({
      p: { pubkey: pub, xpub, displayName, realName: '', avatar: '', bio: '', sig, updatedAt },
      ts: updatedAt
    })
  } catch { return null }
}

function writeUint48(frame: Uint8Array, offset: number, value: number): void {
  let v = value
  for (let i = 0; i < 6; i++) { frame[offset + i] = v & 0xFF; v = Math.floor(v / 256) }
}

function readUint48(view: DataView, offset: number): number {
  let v = 0
  for (let i = 0; i < 6; i++) v += view.getUint8(offset + i) * Math.pow(256, i)
  return v
}

function hexBytes(hex: string, len: number): Uint8Array {
  const clean = String(hex || '').trim()
  if (clean.length !== len * 2 || !/^[0-9a-fA-F]+$/.test(clean)) throw new Error('invalid hex')
  return Uint8Array.from((clean.match(/../g) || []).map(x => parseInt(x, 16)))
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')
}

/** 我的二维码用的可扫链接：品牌页 + ?add=名片。未装用户先看安装引导，已装用户直达加好友。 */
export function makeCardUrl(base: string, cardJson: string): string {
  return `${base.replace(/\/$/, '')}/?add=${encodeCardParam(cardJson)}`
}

/** 我的二维码专用：紧凑码链接，模块数更少，手机相机识别率更高。 */
export function makeCompactCardUrl(base: string, cardJson: string): string {
  return `${base.replace(/\/$/, '')}/?add=${encodeCardCompact2(cardJson)}`
}
/** 我的二维码默认短码：只带 NC号，扫描后向转话站解析签名名片；模块数最低。 */
export function makeShortQrUrl(base: string, nc: string): string {
  const clean = String(nc || '').trim().toUpperCase().replace(/[\s-]/g, '')
  if (!/^[A-Z0-9]{6,20}$/.test(clean)) throw new Error('invalid nc')
  return `${base.replace(/\/$/, '')}/?n=${encodeURIComponent(clean)}`
}

/** 从扫码文本里取 NC号短码：支持 URL ?n=、裸 NC号；其他返回空。 */
export function extractNcFromScan(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''
  try {
    if (/^https?:\/\//i.test(text)) {
      const u = new URL(text)
      const n = u.searchParams.get('n') || ''
      const clean = n.trim().toUpperCase().replace(/[\s-]/g, '')
      if (/^[A-Z0-9]{6,20}$/.test(clean)) return clean
    } else if (text.includes('?')) {
      const qs = text.slice(text.indexOf('?') + 1).split('#')[0]
      const n = new URLSearchParams(qs).get('n') || ''
      const clean = n.trim().toUpperCase().replace(/[\s-]/g, '')
      if (/^[A-Z0-9]{6,20}$/.test(clean)) return clean
    }
  } catch { /* fallthrough */ }
  const parsed = parseSpreadInput(text)
  return parsed?.type === 'nc' ? parsed.nc : ''
}

/** 我的二维码专用：NCQ3 紧凑码链接，比 NCQ2 更短、扫码更容易。 */
export function makeCompactCardUrl3(base: string, cardJson: string): string {
  return `${base.replace(/\/$/, '')}/?add=${encodeCardCompact3(cardJson)}`
}
/**
 * 从任意扫码文本里取出好友名片 JSON（不验签，只做格式分流；不抛错）。
 * 支持：裸名片 JSON、品牌页 ?add=<base64url>、旧版 ?c=<encodeURIComponent(JSON)>、NCADD: 口令。
 * 其余（设备登录码、群邀请码、普通网址/文本）一律返回 ''，交给扫码页继续扫。
 */
export function extractCardFromScan(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''
  const compact = decodeCardCompact3(text) || decodeCardCompact2(text) || decodeCardCompact(text)
  if (compact) return compact
  if (text.startsWith('{')) return text
  if (text.toUpperCase().startsWith(PREFIX)) {
    const parsed = parseSpreadInput(text)
    return parsed?.type === 'command' ? parsed.cardJson : ''
  }
  if (text.includes('?')) {
    const qs = text.slice(text.indexOf('?') + 1).split('#')[0]
    let params: URLSearchParams
    try { params = new URLSearchParams(qs) } catch { return '' }
    const add = params.get('add') || ''
    if (add) return decodeCardCompact3(add) || decodeCardCompact2(add) || decodeCardCompact(add) || decodeCardParam(add) || ''
    const c = params.get('c') || ''
    if (c) {
      if (c.startsWith('{')) return c
      try { return decodeURIComponent(c) } catch { return c }
    }
  }
  return ''
}
