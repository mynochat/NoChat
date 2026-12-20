// 传播三件套（P0-1）：NC口令 + 纯数据二维码 + 统一解析。
//
// 目标：把加好友信息变成一段可以在任何聊天工具里复制粘贴的纯文本，
// 微信/WhatsApp 不会拦文字，微信扫一扫对非 URL 二维码也只显示文本。
//
// 格式：NCADD:{base64url(JSON(ContactCard))}
//   ContactCard 含签名名片（昵称/头像/公钥/加密公钥），对方粘贴回来即解析加好友。
//   裸 NC号 是退化形式，两者共用解析入口。

const PREFIX = 'NCADD:'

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

  // ① NCADD: 口令
  if (raw.toUpperCase().startsWith(PREFIX)) {
    const payload = raw.slice(PREFIX.length).trim()
    const json = fromB64Url(payload)
    if (json) return { type: 'command', cardJson: json }
    return null
  }

  // ② 裸 NC号（含空格/短横线容错，Crockford base32 字符集）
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

/** URL ?add= 参数 → 名片 JSON；损坏返回 null（不抛错）。 */
export function decodeCardParam(param: string): string | null {
  const raw = String(param || '').trim()
  if (!raw) return null
  return fromB64Url(raw)
}

/** 我的二维码用的可扫链接：品牌页 + ?add=名片。未装用户先看安装引导，已装用户直达加好友。 */
export function makeCardUrl(base: string, cardJson: string): string {
  return `${base.replace(/\/$/, '')}/?add=${encodeCardParam(cardJson)}`
}
/**
 * 从任意扫码文本里取出好友名片 JSON（不验签，只做格式分流；不抛错）。
 * 支持：裸名片 JSON、品牌页 ?add=<base64url>、旧版 ?c=<encodeURIComponent(JSON)>、NCADD: 口令。
 * 其余（设备登录码、群邀请码、普通网址/文本）一律返回 ''，交给扫码页继续扫。
 */
export function extractCardFromScan(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''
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
    if (add) return decodeCardParam(add) || ''
    const c = params.get('c') || ''
    if (c) {
      if (c.startsWith('{')) return c
      try { return decodeURIComponent(c) } catch { return c }
    }
  }
  return ''
}
