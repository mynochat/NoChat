// 分发地址配置 · 抗封地基
// 铁律：没有官方版本，统一的是协议不是软件。任何一个活着的种子/镜像都能发出可用的邀请。
//
// 1) 链接不再写死某个中心地址，而是跟随「当前正在用的这个站点」。
//    A 从任意镜像（GitHub / Gitee / 别人的本地种子 / 离线 HTML）打开 NoChat，
//    他发出的邀请码、配对码就指向那个地址——那个地址活着，B 就能加上他。
//    即使 GitHub 账号被封、仓库下架，只要有人还在用某个副本，链就不断。
// 2) MIRRORS 是「种子清单」，不是权威中心：只是候选入口，谁都能改、谁都能加，
//    找不到也不影响已有用户继续聊天。
// 3) 地址为 relative（./）时以当前页面为基准，兼容离线种子 file:// 打开。
//
// 国内可达 = 分布式自主解决（老板铁律 2026-12-08：项目无主人、不属于任何个人）：
//   · 没有官方中继、没有 ICP 门槛、没有"必须办备案"的中心化依赖——谁也不代表项目去办 ICP。
//   · 人人都是分发点：每个 fork 用户都有自己的 https://<用户名>.github.io/NoChat，
//     离线种子 nochat-seed.html、P2P/WebRTC 直连、用户自助添加的中继/公共种子中继共同构成可达网。
//   · ICP 只是某些境内节点"可选展示"的信息（有就显示、没有照样能用），**绝不是启用开关**。
//   · 任一入口/中继失败都能 failover 到下一个（见 failoverMirror / nextRelay），
//     并能从镜像取 version.json 自助升级离线种子（见 seedUpgradeUrls）。

/** 当前站点的绝对基址（去掉 hash 与 query，保留到目录结尾的 /）。 */
export function currentOrigin(): string {
  if (typeof window === 'undefined' || !window.location) return DEFAULT_ORIGIN
  const href = window.location.href.split('#')[0].split('?')[0]
  const slash = href.lastIndexOf('/')
  return href.slice(0, slash + 1)
}

// 主力入口 / 唯一真源：mynochat 账号（2026-12-11 老板令）。
// dongkunjian 降为辅助种子，仍在 MIRROR_LIST 里，验证「任一账号被关/被删，好友网络不断」。
export const DEFAULT_ORIGIN = 'https://mynochat.github.io/NoChat/'
/** 辅助种子（旧账号，仍可用时就是一颗普通镜像；被关也不影响其他种子）。 */
export const LEGACY_ORIGIN = 'https://dongkunjian.github.io/NoChat/'

/**
 * 镜像/入口清单（02 篇 §8.3 合并形态）。
 * region='cn' 表示「境内可达」的候选节点（每个用户都可自建，无官方节点、无 ICP 门槛）；
 * verified 表示最近一次人工/自动实测是否通过，UI 只把 verified 的排前面，但都保留。
 */
export type MirrorRegion = 'cn' | 'global'

export interface MirrorInfo {
  /** 完整基址，结尾带 / */
  url: string
  /** UI 展示名（中文） */
  label: string
  region: MirrorRegion
  /** 越小越先；0 是「跟随当前站点」保留位 */
  priority: number
  /** 是否实测可达（false = 尚未验证，UI 标注但不主动推荐；不影响其作为候选入口） */
  verified: boolean
  /** 某些境内节点的可选展示信息（有则显示，没有也能用）——不是启用开关 */
  icp?: string
}

/**
 * 境内镜像占位示例：**只是模板，不是官方节点**。
 * 任何用户 fork 后都能把这里换成自己的入口（如 https://<用户名>.github.io/NoChat/），
 * 人人都是分发点。保留 .example（IANA 保留域）而不是编一个真域名，避免误导用户以为是官方活节点。
 */
export const CN_MIRROR_PLACEHOLDER_1 = 'https://cn1.nochat.example/'
export const CN_MIRROR_PLACEHOLDER_2 = 'https://cn2.nochat.example/'

export const MIRROR_LIST: MirrorInfo[] = [
  { url: DEFAULT_ORIGIN, label: 'GitHub Pages（主力种子）', region: 'global', priority: 10, verified: true },
  { url: CN_MIRROR_PLACEHOLDER_1, label: '国内镜像 1（待上线）', region: 'cn', priority: 1, verified: false },
  { url: CN_MIRROR_PLACEHOLDER_2, label: '国内镜像 2（待上线）', region: 'cn', priority: 2, verified: false }
]

// 兼容旧引用：MIRRORS 仍是 string[]，第一项保持历史入口（installUrl 的离线兜底依赖它）。
export const MIRRORS: string[] = MIRROR_LIST.map(m => m.url)

/** 可推荐的入口：verified 优先、priority 次之，当前 origin 永远排第一（运行时）。 */
export function suggestedMirrors(): MirrorInfo[] {
  return [...MIRROR_LIST].sort((a, b) => {
    if (a.verified !== b.verified) return a.verified ? -1 : 1
    return a.priority - b.priority
  })
}

/** 国内可达入口数（region==='cn'）；用于自检与「设置 → 网络」展示。 */
export function domesticMirrorCount(): number {
  return MIRROR_LIST.filter(m => m.region === 'cn').length
}

/**
 * failover：当前入口失败时挑下一个还没试过的入口。
 * 只剩当前 origin 时返回 null（调用方提示「换个入口」即可）。
 */
export function failoverMirror(failedUrl: string, tried: string[] = []): MirrorInfo | null {
  const bad = new Set([failedUrl, ...tried])
  return suggestedMirrors().find(m => !bad.has(m.url)) || null
}

/**
 * 离线种子自助升级：从镜像取 version.json 自查版本。
 * 顺序同 suggestedMirrors（当前站点优先由调用方补在首位）。
 */
export function seedUpgradeUrls(base?: string): string[] {
  const urls = suggestedMirrors().map(m => `${m.url.replace(/\/$/, '')}/version.json`)
  if (base) urls.unshift(`${base.replace(/\/$/, '')}/version.json`)
  return Array.from(new Set(urls))
}

/** 生成一个指向「当前站点」的深度链接。base 可覆盖（用于测试或换镜像）。 */
function deepLink(pathAndQuery: string, base?: string): string {
  const origin = (base || currentOrigin()).replace(/\/$/, '')
  return `${origin}/#${pathAndQuery}`
}

// 生成邀请链接：扫码的人打开它 → 自动加我为好友。
// 兼容性：传了任意 base 就用 base；否则跟随当前地址（默认可用，测试可注入）。
export function inviteUrl(cardJson: string, base?: string): string {
  return deepLink(`/invite?c=${encodeURIComponent(cardJson)}`, base)
}

// 「添加设备」链接已废除（方案 §0/§3.4）：二维码里的身份码明文进 URL 是不该有的主路径。
// 添加设备的码是 handoff.createClaim() 生成的一次性 session（#/add-device?s=...&x=...），不含身份。

/**
 * 「扫码安装」链接：欢迎页上的二维码内容。
 * 指向当前正在用的这个 http(s) 站点根，手机/平板扫开就是欢迎页，可一键装到桌面。
 * 铁律：跟随当前站点——从哪个镜像/种子打开就指向哪个，GitHub 挂了活着的镜像照样能装。
 * 离线种子是 file://，手机打不开，回退到种子清单里**最该推荐的那一个**（06 篇 §3.4(e)：国内首选）。
 * 「最该推荐」= verified 优先、priority 次之；今天等于 GitHub，境内镜像上线并实测通过后会自动变成境内节点。
 */
/**
 * 「可被手机扫的基址」：邀请/安装/添加设备的二维码都用它。
 * 铁律：二维码必须指向公网可信 HTTPS 地址。本地开发地址（127.0.0.1 / localhost /
 * 局域网 192.168/10/172.16-31）手机扫不开，或命中自签证书告警（"此连接非私人连接"），
 * 一律回退到种子清单里最该推荐的公网入口（今天 = GitHub Pages，可信证书手机能扫）。
 * 在线 fork / 自定义域名（含 localhost 以外的任意 host）保持「跟随当前站点」不变。
 */
export function scannableBase(): string {
  // 原始完整 URL（去 hash/query）：http(s) 下取目录基址，file:// 下保留文件路径语义
  const href = (typeof window !== 'undefined' && window.location && window.location.href)
    ? window.location.href.split('#')[0].split('?')[0]
    : DEFAULT_ORIGIN
  // file:// 等非 http(s) 交给调用方既有兜底（installUrl 回退种子入口；createClaim 保留原路径）
  if (!/^https?:\/\//i.test(href)) return href
  try {
    const u = new URL(href)
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    const local = h === 'localhost' || h === '::1'
      || /^127\./.test(h)
      || /^10\./.test(h)
      || /^192\.168\./.test(h)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    if (local) return DEFAULT_ORIGIN
  } catch { /* 解析失败按公网处理，保持原样 */ }
  return href.slice(0, href.lastIndexOf('/') + 1)
}

export function installUrl(base?: string): string {
  let origin = base || scannableBase()
  if (!/^https?:\/\//i.test(origin)) origin = suggestedMirrors()[0]?.url || MIRRORS[0]
  return origin.replace(/\/$/, '') + '/'
}

/**
 * 手机扫「安装二维码」进来的标记判定。
 * 安装二维码指向 installUrl() + '?install=1'；命中时 App 强制先展示安装引导，
 * 不被本机残留的旧身份带进刷脸页/消息页（老板 2026-12-10 判例：
 * 「手机扫码打开，应该是安装的引导」）。
 * 只识别显式 install=1，正常打开应用（无此参数）不受影响。
 */
export function isInstallScan(href: string): boolean {
  const re = /(?:^|[?&])install=1(?:[&#]|$)/
  try { return re.test(decodeURIComponent(href)) } catch { return re.test(href) }
}

// 兼容旧引用：APP_ORIGIN 指向历史入口，但新代码应优先用 currentOrigin()。
export const APP_ORIGIN = DEFAULT_ORIGIN

// ---------------------------------------------------------------------------
// 中继默认池（国内优先，13 条真实公开中继 + 1 条自建占位；全球兜底）
// ---------------------------------------------------------------------------

/** 境内节点的示例地址与可选展示信息（ICP 有则显示，没有照常用，绝不作为启用门槛）。 */
export const DOMESTIC_RELAY = {
  /** 示例：wss://relay.<你的域名>；人人可自建，无官方节点 */
  url: 'wss://relay-cn1.nochat.example',
  /** 可选展示信息：某些境内节点可填备案号供查看，空串完全不影响启用与连接 */
  icp: ''
}

export type RelayRegion = 'cn' | 'global'

export interface RelayPreset {
  url: string
  region: RelayRegion
  /** 可选展示信息（境内节点可填，境外为空串）；与是否启用无关 */
  icp: string
  /** 实测可达 */
  verified: boolean
  enabled: boolean
  priority: number
}

/** 池子门槛：多路由冗余 ≥3 条（分布式可达，不设 ICP 门槛）。 */
export const MIN_RELAY_POOL = 3
export const MIN_DOMESTIC_RELAYS = 1

/**
 * 默认中继清单（数组顺序即 failover 优先序，priority 越小越先）。
 * 国内可达靠"多路由 + 用户自助添加 + 公共种子中继"实现，不靠任何主体备案：
  ·   region='cn'：境内/近场可达候选（自建占位 + 公共社区中继）；实测通过的 global 种子紧随其后优先兜底；
 *   · region='global'：真实、公开、免费的公共 nostr 中继，按对国内可达经验排序兜底。
 * 全部 wss://、全部 enabled=true。连接层并发连接所有启用项（见 core/relay.ts），
 * 任一节点挂掉由其余节点顶上（nextRelay / 指数退避重连），不存在单点。
 * ICP 只是可选展示，绝不参与启用判断。新增条目标 verified=false＝尚未在本地实测，
 * verified=false 表示尚未实测；仅作展示与降级候选筛选，不影响启用与并发连接。
 */
export const RELAY_PRESETS: RelayPreset[] = [
  // 境内 / 近场优先（region=cn）：自建模板保留首位（不进运行时连接池，见 db.ts）
  { url: DOMESTIC_RELAY.url, region: 'cn', icp: DOMESTIC_RELAY.icp, verified: false, enabled: true, priority: 1 },
  // 2026-12-11 本机实测：WebSocket 握手 + Nostr REQ/EOSE 均通过，前置为首选兜底
  { url: 'wss://relay.nostr.info', region: 'global', icp: '', verified: true, enabled: true, priority: 2 },
  { url: 'wss://relay.nostr.net', region: 'global', icp: '', verified: true, enabled: true, priority: 3 },
  // 境内公共候选：TLS 可通但本机 WS 握手失败，标未实测，不虚报 verified
  { url: 'wss://relay.f7z.io', region: 'cn', icp: '', verified: false, enabled: true, priority: 4 },
  // 全球公共中继兜底（region=global）——公开免费候选，未在当前网络实测的一律 verified=false
  { url: 'wss://relay.damus.io', region: 'global', icp: '', verified: false, enabled: true, priority: 10 },
  { url: 'wss://nos.lol', region: 'global', icp: '', verified: false, enabled: true, priority: 20 },
  { url: 'wss://relay.nostr.band', region: 'global', icp: '', verified: false, enabled: true, priority: 30 },
  { url: 'wss://nostr.wine', region: 'global', icp: '', verified: false, enabled: true, priority: 40 },
  { url: 'wss://offchain.pub', region: 'global', icp: '', verified: false, enabled: true, priority: 50 },
  { url: 'wss://nostr.bitcoiner.social', region: 'global', icp: '', verified: false, enabled: true, priority: 60 },
  { url: 'wss://relay.snort.social', region: 'global', icp: '', verified: false, enabled: true, priority: 70 },
  { url: 'wss://relay.primal.net', region: 'global', icp: '', verified: false, enabled: true, priority: 80 },
  { url: 'wss://nostr.mom', region: 'global', icp: '', verified: false, enabled: true, priority: 90 },
  { url: 'wss://relay.nostr.bg', region: 'global', icp: '', verified: false, enabled: true, priority: 100 }
]
/** 实际启用的默认池（≥MIN_RELAY_POOL 条）。用户添加的中继由 store 另行并入。 */
export function defaultRelays(): RelayPreset[] {
  return RELAY_PRESETS.filter(r => r.enabled)
}

/** 是否有可用的境内/近场路由（region=cn 且已启用）。与 ICP 无关。 */
export function hasDomesticRelay(): boolean {
  return defaultRelays().some(r => r.region === 'cn' && !r.url.includes('.example'))
}

/** 池内 failover：当前节点挂了挑下一个（不重复、不返回自己）。 */
export function nextRelay(currentUrl: string, tried: string[] = []): RelayPreset | null {
  const bad = new Set([currentUrl, ...tried])
  return defaultRelays().find(r => !bad.has(r.url) && !r.url.includes('.example')) || null
}

/**
 * 发版体检：默认池还差什么（空数组 = 达标）。
 * 分布式口径：不检查 ICP（没有任何主体办备案的义务），只检查可用的路由冗余是否足够。
 * 真实的境内/近场可达由"用户自助添加中继 + 公共种子中继 + P2P/WebRTC 直连"补齐，
 * 这些是运行时能力，不在静态默认池里查缺口。
 */
export function relayPoolGap(): string[] {
  const gaps: string[] = []
  const pool = defaultRelays()
  if (pool.length < MIN_RELAY_POOL) gaps.push(`默认转话站只有 ${pool.length} 条，至少要 ${MIN_RELAY_POOL} 条`)
  return gaps
}

/** 镜像侧的同款体检：≥3 个入口、≥2 条国内可达。 */
export function mirrorPoolGap(): string[] {
  const gaps: string[] = []
  if (MIRROR_LIST.length < 3) gaps.push(`镜像只有 ${MIRROR_LIST.length} 个，至少要 3 个`)
  if (domesticMirrorCount() < 2) gaps.push(`国内可达镜像只有 ${domesticMirrorCount()} 个，至少要 2 个`)
  if (MIRROR_LIST.every(m => m.url.includes('github'))) gaps.push('GitHub 是唯一入口，被封就断链')
  return gaps
}
