/**
 * 扫码落地前置判断（纯函数，便于确定性单测）。
 *
 * 覆盖场景（老板 2026-12-22 定稿）：
 *   手机/系统相机/浏览器扫码器直接扫 PC 登录码或好友码 → 链接会落在普通浏览器标签页：
 *     · 本机有身份 → 不重定向，走各落地页自己的正常流程；
 *     · 无身份 + 未安装 NoChat → 统一送 /install（安装引导），并保留扫码参数，
 *       安装/登录后回来能继续原来的动作（登录批准 / 加好友）；
 *     · 无身份 + 已安装（PWA 独立窗口但没登录）→ 不送安装页，走落地页自己的
 *       「请在 NoChat 里打开 / 创建身份」引导。
 *
 * 铁律：
 *   - 只对「扫码落地路由」生效：/add-device（带 s&x 登录码）、/invite（?c= 名片）、
 *     /hello/:pubkey（打招呼）、/（?add= / ?n= 名片或 NC 短码）。
 *   - 绝不影响 /identity、/recovery、/install 自身，也不影响 /messages 等正常主壳。
 *   - query 原样保留（含 add/n/c/s/x），便于身份创建完成后续上加好友/批准。
 */
export interface ScanLandingInput {
  path: string
  query: Record<string, unknown>
  hasIdentity: boolean
  installed: boolean
}

export interface ScanLandingResult {
  /** 需要跳转的目标（path?query）；null 表示留在原路由 */
  redirect: string | null
  /** 命中的码类型：login（PC 登录码）/ friend（好友码）/ null */
  kind: 'login' | 'friend' | null
}

const HEX32 = /^[0-9a-f]{32}$/i
const XPUB = /^[A-Za-z0-9_-]{20,}$/

function hasLoginPayload(query: Record<string, unknown>): boolean {
  const s = String(query.s || '').trim()
  const x = String(query.x || '').trim()
  return HEX32.test(s) && XPUB.test(x)
}

function hasFriendPayload(query: Record<string, unknown>): boolean {
  const add = String(query.add || '').trim()
  const c = String(query.c || '').trim()
  const n = String(query.n || '').trim()
  return !!(add || c || n)
}

function serializeQuery(query: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue
    const s = Array.isArray(v) ? String(v[0]) : String(v)
    if (!s) continue
    params.set(k, s)
  }
  return params.toString()
}

export function scanLandingRedirect(input: ScanLandingInput): ScanLandingResult {
  const { path, query, hasIdentity, installed } = input
  const isLoginClaim = hasLoginPayload(query)
  const helloRoute = path.startsWith('/hello/') && path.length > '/hello/'.length
  const isFriendPayload = helloRoute || (!isLoginClaim && hasFriendPayload(query))

  if (!isLoginClaim && !isFriendPayload) return { redirect: null, kind: null }

  // 登录码只在 /add-device 落地；好友码允许 /invite、/hello/*、品牌页 /
  if (isLoginClaim && path !== '/add-device') return { redirect: null, kind: null }
  const friendRoute = isFriendPayload && (path === '/' || path === '/invite' || path.startsWith('/hello/'))
  if (!isLoginClaim && !friendRoute) return { redirect: null, kind: null }

  // 有身份：不重定向，落地页自己处理（批准登录 / 发好友请求）
  if (hasIdentity) return { redirect: null, kind: isLoginClaim ? 'login' : 'friend' }

  // 登录码：绝不跳安装页——系统相机扫开时留在 /add-device 显示「请在 NoChat 内扫一扫」或输入身份码登录
  if (isLoginClaim) return { redirect: null, kind: 'login' }
  // 好友码无身份且未安装 → 安装引导页（保留参数）；已装但没登录 → 留在原页走创建/输入身份引导
  if (installed) return { redirect: null, kind: 'friend' }
  const target = '/install?mode=desktop&guide=1&from=friend'
  const qs = serializeQuery(query)
  return { redirect: qs ? `${target}&${qs}` : target, kind: 'friend' }
}
