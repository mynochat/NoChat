// Pinia store：UI 与核心层的桥梁。所有页面通过它读写数据，不直接碰 core。
//
// 多端（方案 §4 C1-15~C1-18）：三端平等，每端都持同一份身份。
//  - deviceList  = 本号设备清单（含已移出项，status 显示灰字「已移出」）
//  - deviceRemoved = 本机被移出（软下线）：只显示顶部提示条，不全屏锁死
//  - syncReady / lastSyncAt = 同步通道状态，UI 可据此提示「正在同步…」
import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { t as tr } from '../i18n'
import type { Message, Contact, Group, Profile, FriendRequest, DeviceInfo, WireEvent } from '../core/types'
import { EVENT_KIND, TAGS } from '../core/types'
import * as db from '../core/db'
import * as identity from '../core/identity'
import * as chat from '../core/chat'
import * as contacts from '../core/contacts'
import { relay } from '../core/relay'
import * as guardian from '../core/guardian'
import { D5Relay, handleD5RelayEvent } from '../core/d5-relay'
import { isUserRelayActive, userRelayDescriptor } from '../core/user-relay'
import { parseCard, makeMyCard } from '../core/friend'
import * as friendReq from '../core/friend-request'
import * as introSvc from '../core/intro'
import * as meetSvc from '../core/meet'
import * as relaySeed from '../core/relay-seed'
import * as pushSvc from '../core/push'
import * as device from '../core/device'
import * as ncnum from '../core/nc-number'
import * as direct from '../core/direct'
import * as terminalRelay from '../core/terminal-relay'
import * as sync from '../core/sync'
import * as handoff from '../core/handoff'
import type { HandoffClaim, HandoffMeta } from '../core/handoff'
import { saveAndPublishProfile } from '../core/identity'
import { readMyProfileSnapshot } from '../core/profile-cache'
import { playMessageSound } from '../core/sound'
import { diag } from '../core/diag'
import { publishBackup, restoreBackupFromRelay } from '../core/backup'
import { RELAY_PRESETS, defaultRelays, hasDomesticRelay, nextRelay, relayPoolGap, mirrorPoolGap } from '../core/config'
import { ensureDefaultRelaysEnabled } from '../core/relay-defaults'
import { isAutoPushEnabled, setAutoPushEnabled, markAutoDefaultsApplied } from '../core/auto-defaults'
import { bytesToPhrase } from '../core/mnemonic'
import { fromHex } from '../core/crypto'
import { loadMutualPubkeys, clearMutualPubkeys } from '../core/mutual'
import type { Intro } from '../core/intro'
import type { MeetProfile, MeetHello, MeetChat, MeetBadge, MeetSendProgress } from '../core/meet'
import {
  FONT_SCALE_KEY,
  FONT_SCALE_ORDER,
  FONT_SCALE_VALUE,
  applyFontScale as applyCoreFontScale,
  getFontScalePref,
  setFontScalePref,
  type FontScale,
} from '../core/font-size'

export type PushPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

export interface PushDiagnosticsView {
  available: boolean
  permission: PushPermissionState
  swRegistered: boolean
  browserSubscribed: boolean
  localSubscriptionValid: boolean
  relayCount: number
  nodeCount: number
  primaryNode?: string
  expiresAt?: number
  lastTest?: { ok: boolean; reason?: string; at: number }
  platformNotes: string[]
}

export interface PushResult {
  ok: boolean
  reason?: string
}

type PushCoreApi = {
  isPushEnabled(): Promise<boolean>
  pushDiagnostics(): Promise<Record<string, unknown>>
  testPushDetailed(): Promise<PushResult>
  getPushNodes(): Promise<string[]>
  setPushNodes(nodes: string[]): Promise<void>
  subscribePush(options?: { nodePubkeys?: string[] }): Promise<PushResult>
  unsubscribePush(): Promise<boolean>
}

// 逐字使用约定 API；core 尚未合入时用类型断言避免本线编译依赖 core 变更。
const pushCore = pushSvc as unknown as PushCoreApi

/** 节点公钥支持逗号、分号、换行分隔；去重去空。 */
export function parsePushNodes(raw: string | string[]): string[] {
  const parts = Array.isArray(raw) ? raw : String(raw || '').split(/[,;\n]/)
  const out: string[] = []
  for (const part of parts) {
    const node = String(part || '').trim()
    if (node && !out.includes(node)) out.push(node)
  }
  return out
}

export const PUSH_REASON_TEXT: Record<string, string> = {
  'no-push-node': '还没有可用的推送节点：至少需要一位好友，或你自己的其他设备运行推送节点。',
  'permission-denied': '浏览器通知权限被拒绝，请在浏览器设置里允许 NoChat 通知。',
  'relays-empty': '没有可用的中继，请先在「网络与转话站」里启用中继。',
  'not-subscribed': '还没有完成离线提醒订阅，请先开启离线提醒。',
  unsupported: '当前浏览器或系统不支持离线提醒。',
  'subscribe-failed': '订阅失败，请检查推送节点和中继后重试。',
  'gateway-unreachable': '暂时联系不上推送节点，请稍后重试或更换节点。',
  'gateway-401': '推送节点拒绝了本次授权，请重新订阅。',
  'gateway-404': '推送节点已下线，请更换节点。',
  'gateway-410': '推送订阅已过期，正在重新订阅。',
  'gateway-error': '推送节点返回错误，请稍后重试。',
  'test-failed': '测试推送没有送达，请检查节点与通知权限。',
}

export function pushReasonText(reason?: string): string {
  if (!reason) return '状态未知，请重新检测。'
  return PUSH_REASON_TEXT[reason] || `推送失败：${reason}`
}

function normalizePushDiagnostics(raw: Record<string, unknown>): PushDiagnosticsView {
  const r = raw || {}
  const gateways = Array.isArray(r.gateways) ? r.gateways.map(String) : []
  const notesRaw = Array.isArray(r.platformNotes) ? r.platformNotes : Array.isArray(r.notes) ? r.notes : []
  const permission = (['granted', 'denied', 'default', 'unsupported'] as const).includes(r.permission as never)
    ? r.permission as PushPermissionState
    : 'unsupported'
  const lastRaw = r.lastTest && typeof r.lastTest === 'object' ? r.lastTest as Record<string, unknown> : null
  const lastTest = lastRaw ? {
    ok: !!lastRaw.ok,
    reason: lastRaw.reason ? String(lastRaw.reason) : undefined,
    at: Number(lastRaw.at) || Date.now(),
  } : undefined
  return {
    available: !!r.available,
    permission,
    swRegistered: !!r.swRegistered,
    browserSubscribed: !!r.browserSubscribed,
    localSubscriptionValid: !!r.localSubscriptionValid,
    relayCount: Number(r.relayCount) || 0,
    nodeCount: Number(r.nodeCount) || gateways.length,
    primaryNode: r.primaryNode ? String(r.primaryNode) : (gateways[0] || ''),
    expiresAt: Number(r.expiresAt) || Number(r.subscriptionExpiresAt) || undefined,
    lastTest,
    platformNotes: notesRaw.map(String),
  }
}

// ---- 本地偏好（localStorage，读写全程容错，无存储环境静默降级） ----
/** 旧三档键：一次性迁移到 core 的 nochat-font-scale（档名 small/normal/large 在 7 档里仍合法，照搬即可）。 */
const LEGACY_FONT_SCALE_KEY = 'nochat_font_scale'

export type FontScalePref = FontScale
/** 档位 → --font-scale 缩放系数（真源 core/font-size.ts：7 档 0.80–1.45）。 */
export const FONT_SCALE_VALUES = FONT_SCALE_VALUE

function normalizeFontScale(raw: string): FontScalePref {
  return (FONT_SCALE_ORDER as readonly string[]).includes(raw) ? (raw as FontScalePref) : 'normal'
}

export const useAppStore = defineStore('app', () => {
  const ready = ref(false)
  const myPub = ref('')
  const recoveryConfirmed = ref(false)
  const messages = ref<Message[]>([])
  const contactList = ref<Contact[]>([])
  const groupList = ref<Group[]>([])
  const profileCache = ref<Record<string, Profile>>({})
  const activeConv = ref('')
  const unread = ref<Record<string, number>>({})
  const requests = ref<FriendRequest[]>([])
  /** 收到的好友介绍（kv 收件箱，不进消息表） */
  const intros = ref<Intro[]>([])
  /** 遇见（v1.1）：状态/名片缓存/招呼/临时对话/未读，全部只读本地 kv。 */
  const meetStatus = ref<Awaited<ReturnType<typeof meetSvc.getMeetStatus>> | null>(null)
  const meetBadge = ref<MeetBadge>({ hellos: 0, chats: 0, total: 0 })
  const meetCards = ref<MeetProfile[]>([])
  const meetHellos = ref<MeetHello[]>([])
  const meetChats = ref<MeetChat[]>([])
  const meetArea = ref('')
  const meetTempPub = ref('')
  const pushEnabled = ref(false)
  const pushAuto = ref(true)
  const pushDiag = ref<PushDiagnosticsView | null>(null)
  const pushLastTest = ref<{ ok: boolean; reason?: string; at: number } | null>(null)
  const pushNodeList = ref<string[]>([])
  const pushOwners = ref<string[]>([])
  /** 前台顶部通知横幅（3 秒消失；不遮标题栏，不含正文）。 */
  const banner = ref<{ text: string; path: string } | null>(null)
  const seenRequestsAt = ref(0)
  const seenIntrosAt = ref(0)
  const introsRead = ref<string[]>([])
  const unreadRequests = computed(() => requests.value.filter(r => r.ts > seenRequestsAt.value).length)
  const unreadIntros = computed(() => intros.value.filter(i => i.ts > seenIntrosAt.value && !introsRead.value.includes(i.id)).length)
  /** 桌面任务角标：聊天、好友申请、介绍、遇见未读统一汇聚；Web 端没有桥接时静默跳过。 */
  const desktopBadgeCount = computed(() => {
    let n = 0
    for (const v of Object.values(unread.value)) n += Number(v) || 0
    n += unreadRequests.value + unreadIntros.value
    n += Number(meetBadge.value?.total) || 0
    return n
  })
  function syncDesktopBadge() {
    if (typeof window === 'undefined') return
    const count = desktopBadgeCount.value
    const desktop = (window as unknown as { nochatDesktop?: { setBadgeCount?: (count: number) => void } }).nochatDesktop
    if (desktop?.setBadgeCount) { desktop.setBadgeCount(count); return }
    // PWA 安装到桌面后，用系统 App Badge 显示未读红点；不支持的平台静默跳过。
    const nav = navigator as unknown as {
      setAppBadge?: (n?: number) => Promise<void>
      clearAppBadge?: () => Promise<void>
    }
    try {
      if (count > 0 && nav.setAppBadge) void nav.setAppBadge(count)
      else if (count === 0 && nav.clearAppBadge) void nav.clearAppBadge()
    } catch { /* 平台不支持角标时静默 */ }
  }
  watch(desktopBadgeCount, syncDesktopBadge, { immediate: true })
  // 未读红点跨重启保留：手机 PWA 关掉再开，未读角标不能归零。
  const UNREAD_STORE_KEY = 'nochat-unread-v1'
  watch(unread, (v) => { void db.setKV(UNREAD_STORE_KEY, { ...v }).catch(() => {}) }, { deep: true })
  /** 本号设备清单（三端平等；含已移出项） */
  const deviceList = ref<DeviceInfo[]>([])
  /** 本机 deviceId（"我的设备"列表里标"本机"用） */
  const deviceMe = ref('')
  /** 本机已被移出（软下线）：只显示顶部提示条 */
  const deviceRemoved = ref(false)
  /** 同步通道就绪（首发 snapshot 之后 true） */
  const syncReady = ref(false)
  /** 最近一次应用同步包的时间戳（0=从未） */
  const lastSyncAt = ref(0)
  const faceEnabled = ref(false)
  const faceAvailable = ref(false)
  const myNC = ref('')
  /** 退出登录的原因：自己点的 / 被移出的（UI 文案不同） */
  const logoutReason = ref<'self' | 'removed'>('self')
  /** 本机数据已被用户手动清空（唯一删数据入口跑过一次）。 */
  const cleared = ref(false)
  /** 字体大小偏好：只存档位，实际缩放由 documentElement 上的 --font-scale 承担（真源 core/font-size.ts）。 */
  const fontScale = ref<FontScalePref>(getFontScalePref())

  /** 旧三档键一次性迁移到 core 键；读写全程容错，无存储环境静默跳过。 */
  function migrateLegacyFontScale() {
    try {
      if (typeof localStorage === 'undefined') return
      if (localStorage.getItem(FONT_SCALE_KEY) === null) {
        const legacy = localStorage.getItem(LEGACY_FONT_SCALE_KEY)
        if (legacy) localStorage.setItem(FONT_SCALE_KEY, legacy)
      }
      localStorage.removeItem(LEGACY_FONT_SCALE_KEY)
    } catch { /* 无存储环境忽略 */ }
  }

  /** 把当前档位应用到根节点；委托 core（无 document 环境它自己静默跳过）。 */
  function applyFontScale() {
    applyCoreFontScale()
  }
  function setFontScale(v: FontScalePref) {
    fontScale.value = normalizeFontScale(v)
    setFontScalePref(fontScale.value) // core：落盘 nochat-font-scale 并立即写 --font-scale
  }

  const identityError = ref('')
  /** SEC-23：D5 读即中转本地缓存；只接收带 audience 的 SHARD 事件，不碰聊天表。 */
  const d5Relay = new D5Relay()
  const userRelay = ref(userRelayDescriptor())

  async function init() {
    identityError.value = ''
    migrateLegacyFontScale()
    fontScale.value = getFontScalePref() // 迁移后重新对齐真值（ref 建立时可能尚未迁移）
    applyFontScale()
    try { await db.runMigrations() } catch { /* 迁移失败不拦截启动，UI 有字段兜底 */ }
    // 默认转话站一次性启用不阻塞首屏；完成后再自动重连一次。
    try {
      void ensureDefaultRelaysEnabled()
        .then(() => { configureRelay(); return markAutoDefaultsApplied() })
        .catch(() => { /* 默认开启失败不影响使用 */ })
    } catch { /* noop */ }
    try { pushAuto.value = await isAutoPushEnabled() } catch { /* 默认开启 */ }
    try { await chat.restoreSendQueue() } catch { /* 出站队列恢复失败不拦截启动 */ }
    try { await sync.restoreSyncQueue() } catch { /* 同步队列恢复失败不拦截启动 */ }
    try { await db.purgeLegacyControlKeys() } catch { /* 旧控制密钥清理失败不影响使用 */ }
    // SEC-22：启动时清理过期 guardian 清单/持有分片（只动 guardian kv，不碰聊天记录）。
    try { await guardian.cleanupGuardianData() } catch { /* TTL 清理失败不拦截启动 */ }
    let id
    try {
      id = await db.getIdentity()
    } catch (e) {
      // 种子完整性校验失败：身份被篡改，绝不能用假身份继续。给出中文指引，让用户恢复。
      identityError.value = '本机的身份信息好像不对劲，可能被改动过。请用身份码找回，或在另一台设备上把这台设备添加进来。'
      try { const saved = await db.getKV<Record<string, number>>(UNREAD_STORE_KEY); if (saved && typeof saved === 'object') unread.value = { ...saved } } catch { /* ignore */ }
    ready.value = true
      return
    }
    if (id) {
      // 2026-12-15 曲线升级：老身份（Ed25519 公钥）按同一份 12 词种子重算 secp256k1 公钥，
      // 否则发出去的事件会被公网中继以 bad pubkey 拒收。NC号 随公钥变化。
      try {
        const m = await identity.migrateIdentityCurve()
        if (m.changed && m.newPub) id = { ...id, edPubHex: m.newPub }
      } catch { /* 迁移失败不拦启动：发布会被中继拒收，UI 如实显示发送失败 */ }
      myPub.value = id.edPubHex
      recoveryConfirmed.value = id.recoveryConfirmed
      // NC号 v2：号码是身份公钥的密码学指纹，无本地状态，随时确定性重建。
      ncnum.makeNCNumber(myPub.value).then(n => { myNC.value = n })
    }
    try { await refresh() } catch { /* 首轮刷新失败不阻断中继配置与登录后同步 */ }
    if (id) {
      try { configureRelay() } catch { /* 中继配置失败由 afterLoginSync 重试 */ }
      announceNCWhenConnected()
      // P2：首启动态拉取签名种子（未配置种子公钥时静默跳过）；新增中继后重配置
      void relaySeed.bootstrapRelaySeed().then(r => { if (r.ok && r.added > 0) configureRelay() }).catch(() => {})
    }
    if (id) {
      const me = await device.initMyDevice()
      deviceMe.value = me.id
      // 登录即成为互助转话站节点：D5 分片缓存/应答在 startListening 中常驻，P2P 种子能力随设备公告广播。
      if (await isUserRelayActive()) userRelay.value = userRelayDescriptor()
      deviceRemoved.value = await device.amIRemoved()
      lastSyncAt.value = await db.getLastSyncAt()
      try { await refresh() } catch { /* ignore */ }
    }
    ready.value = true
  }

  function configureRelay() {
    const authors = Array.from(new Set([
      myPub.value,
      ...contactList.value.map(c => c.pubkey),
      ...groupList.value.flatMap(g => (g.members || []).map(m => m.pubkey)),
    ].filter(Boolean)))
    const extraRecipients = [...new Set([meetTempPub.value, ...pushOwners.value].filter(Boolean))]
    const groupIds = groupList.value.map(g => g.id).filter(Boolean)
    db.listRelays().then(rs => {
      relay.configure(
        myPub.value, rs, authors,
        meetArea.value ? [meetArea.value] : [],
        extraRecipients,
        groupIds
      )
      try { terminalRelay.start() } catch { /* 转话站启动失败不影响中继 */ }
      // 主动补拉联系人/群成员最新资料（头像/昵称/xpub），不只等下一次订阅回放
      relay.requestProfiles(authors)
    })
  }

  /** 遇见区域/临时身份变化后，重订阅让 #a 与临时 p 生效。 */
  function reconfigureMeetRelay() {
    try { relay.disconnect() } catch { /* 未连接忽略 */ }
    configureRelay()
  }

  // 国内可达（02 篇 §8.4 / 05 篇 §7.9）：「设置 → 转话站」页要展示的默认池与体检结果。
  // 视图不许 import core，所以这几项由 store 出。
  /** 默认转话站池（境内优先，已启用项 ≥3）。 */
  function relayPool() { return defaultRelays() }
  /** 默认池里是否已有可用的境内/近场路由；分布式可达，与 ICP 无关。 */
  function domesticRelayReady() { return hasDomesticRelay() }
  /** 当前节点挂了换下一个（不重复、不返回自己）。 */
  function failoverRelay(currentUrl: string, tried: string[] = []) { return nextRelay(currentUrl, tried) }
  /** 全部预置条目（含未上线的境内占位，UI 灰显用）。 */
  function relayPresets() { return RELAY_PRESETS }
  /** 发版体检：默认池还差什么（空数组 = 达标）。分布式口径只查路由冗余，不设 ICP 门槛。 */
  function relayGaps() { return relayPoolGap() }
  /** 镜像侧体检：≥3 入口、≥2 境内可达。 */
  function mirrorGaps() { return mirrorPoolGap() }

  /** 每个读取项独立超时：任意子模块卡住都不得拖死登录后同步/刷新。 */
  async function safeGet<T>(name: string, p: Promise<T>, fallback: T, ms = 2500): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const timeout = new Promise<T>(resolve => { timer = setTimeout(() => { diag('REFRESH_TIMEOUT', name); resolve(fallback) }, ms) })
      return await Promise.race([p, timeout])
    } catch { return fallback } finally { if (timer) clearTimeout(timer) }
  }
  async function doRefresh() {
    const mid = await safeGet('meetIdentity', meetSvc.getMeetIdentity(), null as { edPubHex?: string } | null)
    const [contactsLoaded, groupsLoaded, requestsLoaded, introsLoaded, devicesLoaded, , areaLoaded, st, hellosLoaded, chatsLoaded, pushOn, seenReqAt, seenIntAt, readIds] = await Promise.all([
      safeGet('contacts', db.listContacts(), contactList.value || []),
      safeGet('groups', db.listGroups(), groupList.value || []),
      safeGet('requests', db.listRequests(), requests.value || []),
      safeGet('intros', introSvc.listIntros(), intros.value || []),
      safeGet('devices', device.pairedDevices(), deviceList.value || []),
      safeGet('meetPrune', meetSvc.pruneExpired(), null),
      safeGet('meetArea', meetSvc.getMeetArea(), meetArea.value || ''),
      safeGet('meetStatus', meetSvc.getMeetStatus(), null as { badge?: { hellos: number; chats: number; total: number } } | null),
      safeGet('meetHellos', meetSvc.listMeetHellos(), meetHellos.value || []),
      safeGet('meetChats', meetSvc.listMeetChats(), meetChats.value || []),
      safeGet('pushEnabled', pushSvc.isPushEnabled(), false),
      safeGet('seenRequestsAt', db.getKV<number>('seen-requests-at'), 0),
      safeGet('seenIntrosAt', db.getKV<number>('seen-intros-at'), 0),
      safeGet('introsRead', db.getKV<string[]>('intros-read'), []),
    ])
    const profilePubs = Array.from(new Set([
      myPub.value,
      ...contactsLoaded.map(c => c.pubkey),
      ...groupsLoaded.flatMap(g => (g.members || []).map(m => m.pubkey)),
    ].filter(Boolean)))
    const profilePairs = await safeGet<Array<readonly [string, Profile | undefined]>>('profiles',
      Promise.all(profilePubs.map(async pub => [pub, await db.getProfile(pub).catch(() => undefined)] as const)), [])
    const pm: Record<string, Profile> = {}
    for (const [pub, prof] of profilePairs) if (pub && prof) pm[pub] = prof
    profileCache.value = pm
    contactList.value = contactsLoaded.map(c => {
      const prof = pm[c.pubkey]
      if (!prof) return c
      if (!c.profile || (prof.updatedAt || 0) > (c.profile.updatedAt || 0)) return { ...c, profile: prof }
      return c
    })
    groupList.value = groupsLoaded.map(g => {
      if (g.name && g.name !== '群聊') return g
      const names = (g.members || []).slice(0, 3).map(m => {
        if (m.pubkey === myPub.value) return '我'
        const p = pm[m.pubkey]
        return p?.displayName || contactsLoaded.find(c => c.pubkey === m.pubkey)?.remark || ''
      }).filter(Boolean)
      return names.length ? { ...g, name: names.join('、').slice(0, 30) } : g
    })
    requests.value = requestsLoaded
    intros.value = introsLoaded
    deviceList.value = devicesLoaded
    meetArea.value = areaLoaded || ''
    meetTempPub.value = mid?.edPubHex || ''
    if (st) { meetStatus.value = st as typeof meetStatus.value; meetBadge.value = st.badge || meetBadge.value }
    meetHellos.value = hellosLoaded
    meetChats.value = chatsLoaded
    meetCards.value = meetArea.value ? await safeGet('meetCards', meetSvc.listAreaCards(meetArea.value), meetCards.value || []) : []
    pushEnabled.value = pushOn
    pushOwners.value = await safeGet('pushOwners', pushSvc.grantedOwners(), [] as string[])
    seenRequestsAt.value = seenReqAt || 0
    seenIntrosAt.value = seenIntAt || 0
    introsRead.value = readIds || []
    diag('REFRESH_OK', `contacts=${contactsLoaded.length} groups=${groupsLoaded.length} profiles=${Object.keys(pm).length} devices=${devicesLoaded.length}`)
  }

  let refreshInFlight: Promise<void> | null = null
  let refreshQueued = false
  /** 合并刷新：任何时刻只允许一个 refresh 访问 IndexedDB，后续请求合并成一次尾刷新。 */
  async function refresh(): Promise<void> {
    if (refreshInFlight) { refreshQueued = true; return refreshInFlight }
    refreshInFlight = (async () => {
      try {
        do {
          refreshQueued = false
          await doRefresh()
        } while (refreshQueued)
      } finally { refreshInFlight = null }
    })()
    return refreshInFlight
  }

  function profileOf(pub: string): Profile | undefined {
    if (!pub) return undefined
    return profileCache.value[pub] || contactList.value.find(c => c.pubkey === pub)?.profile
  }

  /** 通话/发消息前确保拿到对方最新资料（含 xpub）；没有就从转话站定向补拉。 */
  async function ensureProfile(pub: string): Promise<Profile | undefined> {
    if (!pub) return undefined
    let prof = await db.getProfile(pub).catch(() => undefined) || contactList.value.find(c => c.pubkey === pub)?.profile
    if (prof?.xpub) return prof
    relay.requestProfiles([pub])
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 150))
      prof = await db.getProfile(pub).catch(() => undefined)
      if (prof?.xpub) break
    }
    await refresh()
    return prof || profileOf(pub)
  }

  async function loadMessages(convId: string) {
    activeConv.value = convId
    messages.value = await chat.listMessages(convId)
    unread.value[convId] = 0
  }

  /** 同步包应用后的收尾：刷新列表、记录时间、通知 UI（window 事件，UI 可选用）。 */
  async function afterSyncApplied(op: string) {
    lastSyncAt.value = Date.now()
    // 消息副本已经单独 push 到 messages.value，不再为每条消息全量 refresh 二十来张表（同步延迟主因）
    if (op === 'msg' || op === 'note') {
      try { window.dispatchEvent(new CustomEvent('nochat:sync-applied', { detail: { op, at: lastSyncAt.value } })) } catch { /* noop */ }
      return
    }
    await refresh()
    // 通讯录/群/设备变更后重配中继订阅：authors 里才会包含新联系人，
    // 对方之后的 PROFILE（头像/昵称）更新才收得到。
    try { configureRelay() } catch { /* 配置失败下次刷新再接 */ }
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nochat:sync-applied', { detail: { op, at: lastSyncAt.value } }))
      }
    } catch { /* 无 window 环境忽略 */ }
  }

  // 中继事件统一入口，由 App.vue 注册一次
  let listeningStarted = false
  function startListening() {
    // 幂等：多处登录/恢复入口都会调用（扫码登录、身份码输入、恢复、新建身份、启动），
    // 重复注册会把同一条事件处理多遍（重复通知/重复入库）。
    if (listeningStarted) return
    listeningStarted = true
    const onRelayEvent = async (ev: WireEvent) => {
      // 终端转话站：任何收到/发出的事件都进本机缓存，并转发给已连上的其他终端（只搬密文）。
      void terminalRelay.observeIncoming(ev)
      if (ev.kind === EVENT_KIND.TERMINAL_RELAY_ANNOUNCE) { await terminalRelay.handleAnnounce(ev); return }
      if (ev.kind === EVENT_KIND.TERMINAL_RELAY_SIGNAL) { await terminalRelay.handleSignal(ev); return }
      // 分布式推送节点：接收好友设备的授权与零内容提示；桌面端本机在线时代发 Web Push。
      if (ev.kind === EVENT_KIND.WAKE_GRANT) {
        const ok = await pushSvc.handleWakeGrantEvent(ev)
        if (ok) { diag('PUSH_GRANT_OK'); await refresh(); configureRelay() }
        return
      }
      if (ev.kind === EVENT_KIND.PUSH_HINT) { await pushSvc.handlePushHintEvent(ev); return }
      // SEC-22/23：分片事件统一入口。带 audience 的走 D5 读即中转（SHARD_REQ 应答 /
      // SHARD·SHARD_RES 缓存）；不带 audience 的走 guardian 互备（请求应答 / 分片入库）。
      // 二者都不进聊天管道，失败只影响单片，不影响正常消息。
      if (ev.kind === EVENT_KIND.SHARD_REQ || ev.kind === EVENT_KIND.SHARD || ev.kind === EVENT_KIND.SHARD_RES) {
        const forAudience = ev.tags.some(t => t[0] === TAGS.audience)
        try {
          if (forAudience) await handleD5RelayEvent(d5Relay, ev)
          else await guardian.handleGuardianRelayEvent(ev)
        } catch { /* 单片事件失败不影响聊天主流程 */ }
        return
      }
      // 好友请求/通过：先拦下来走握手流程，不进消息管道
      if (ev.kind === EVENT_KIND.FRIEND_REQUEST) {
        const ok = await friendReq.receiveFriendRequest(ev)
        if (ok) { await refresh(); const name = requests.value[0]?.card?.displayName || ''; await notifyNewMessage(name ? tr('notify.friendRequest', { name }) : tr('notify.friendRequestAnon'), '/requests') }
        return
      }
      // 遇见：区域名片 / 下架 / 招呼 / 回应 / 临时消息，全部不走 chat.receiveEvent。
      if (ev.kind === EVENT_KIND.AREA_CARD) { await meetSvc.cacheAreaCard(ev); await refresh(); return }
      if (ev.kind === EVENT_KIND.AREA_REVOKE) { await meetSvc.removeAreaCard(ev); await refresh(); return }
      if (ev.kind === EVENT_KIND.HELLO) {
        const h = await meetSvc.receiveHello(ev)
        if (h) { await refresh(); await notifyNewMessage(tr('notify.hello'), '/meet/hellos') }
        return
      }
      if (ev.kind === EVENT_KIND.HELLO_REPLY) {
        const r = await meetSvc.receiveHelloReply(ev)
        if (r) {
          await refresh()
          if (r.kind === 'friend') await notifyNewMessage(tr('notify.friendRequestAnon'), '/requests')
        }
        return
      }
      // MEET-35 分片：清单先入缓冲，分片收齐后才产生一条图片消息。
      if (ev.kind === EVENT_KIND.MEET_MEDIA_MANIFEST) { await meetSvc.receiveMeetMediaManifest(ev); return }
      if (ev.kind === EVENT_KIND.MEET_MEDIA_CHUNK) {
        const m = await meetSvc.receiveMeetMediaChunk(ev)
        if (m) { await refresh(); await notifyNewMessage(tr('notify.meetMessage'), '/meet/chat/' + ev.pub) }
        return
      }
      // 临时对话消息：p 指向本机临时身份时才归遇见处理。
      if (meetTempPub.value && ev.tags.some(t => t[0] === TAGS.recipient && t[1] === meetTempPub.value)) {
        const m = await meetSvc.receiveMeetMessage(ev)
        if (m) { await refresh(); await notifyNewMessage(tr('notify.meetMessage'), '/meet/chat/' + ev.pub) }
        return
      }
      // 好友介绍：只进 kv 收件箱，不进消息管道。
      if (ev.kind === EVENT_KIND.INTRO) {
        const ok = await introSvc.receiveIntro(ev)
        if (ok) { await refresh(); const by = intros.value[0]?.by?.displayName || ''; await notifyNewMessage(by ? tr('notify.intro', { name: by }) : tr('notify.introAnon'), intros.value[0] ? '/intro/' + intros.value[0].id : '/requests') }
        return
      }
      if (ev.kind === EVENT_KIND.FRIEND_ACCEPT) {
        const mine = await friendReq.consumeSentRequest(ev.pub)
        const ok = await friendReq.receiveFriendAccept(ev)
        if (ok) {
          await refresh(); configureRelay(); publishBackup()
          if (mine) await notifyNewMessage(tr('notify.accepted'), '/messages')
        }
        return
      }
      // 设备事件：上线广播（互相补快照）/ 被移出（软下线）/ 已废除的 GRANT·ROTATE（忽略）
      if (ev.kind === EVENT_KIND.DEVICE_ANNOUNCE || ev.kind === EVENT_KIND.DEVICE_REVOKE ||
          ev.kind === EVENT_KIND.DEVICE_GRANT || ev.kind === EVENT_KIND.DEVICE_ROTATE) {
        const r = await device.handleDeviceEvent(ev)
        const announceFresh = ev.kind !== EVENT_KIND.DEVICE_ANNOUNCE || !ev.created_at || Math.abs(Date.now() / 1000 - Number(ev.created_at)) < 120
        if (ev.kind === EVENT_KIND.DEVICE_ANNOUNCE && announceFresh) diag('SYNC_PEER_ANNOUNCE', String(ev.tags.find(t => t[0] === 'd')?.[1] || '').slice(0, 8))
        if (r === 'device' && announceFresh) {
          await refresh()
          // 本机（新设备/迁移后）通讯录还空、且距上次广播 >30s：对方上线了，重新广播一次让它回 snapshot
          if (!contactList.value.length && Date.now() - lastReAnnounceAt > 30000) {
            lastReAnnounceAt = Date.now()
            loginSyncAnnounced = false
            try { await device.announceDevice() } catch { /* 下次重连再试 */ }
          }
        }
        if (r === 'removed') {
          // 软下线：停订阅、停同步，UI 只显示顶部提示条（方案 §6.2）
          deviceRemoved.value = true
          try { relay.closeSubscription('nochat-sub') } catch { /* 未连接忽略 */ }
          await refresh()
        }
        return
      }
      // 同一 WiFi 直连信令
      if (ev.kind === EVENT_KIND.DIRECT_SIGNAL) {
        await direct.handleDirectSignal(ev)
        return
      }
      // 多端同步包：消息副本走 chat.receiveEvent；通讯录/群/设置/设备清单/快照走 sync.receiveSyncPacket
      if (ev.kind === EVENT_KIND.SELF_SYNC) {
        if (ev.pub !== myPub.value) return
        const packet = await sync.openSelfSync(ev)
        if (packet && packet.op !== 'msg' && packet.op !== 'note' && packet.op !== 'snapshot') {
          diag('SYNC_RECV', String(packet.op), String(ev.pub || '').slice(0, 8), String(packet.rev || ''), 'dev=' + String((packet as { device?: string }).device || '').slice(0, 8))
        }
        if (packet) {
          if (packet.op === 'msg' || packet.op === 'note') {
            const msg = await chat.receiveEvent(ev)
            if (msg) {
              if (msg.convId === activeConv.value) messages.value.push(msg)
              else unread.value[msg.convId] = (unread.value[msg.convId] || 0) + 1
              await afterSyncApplied(packet.op)
            }
            return
          }
          const changed = await sync.receiveSyncPacket(packet)
          syncReady.value = true
          lastSyncAt.value = Date.now()
          if (changed) await afterSyncApplied(packet.op)
          return
        }
      }
      const msg = await chat.receiveEvent(ev)
      if (msg) {
        if (msg.convId === activeConv.value) messages.value.push(msg)
        else unread.value[msg.convId] = (unread.value[msg.convId] || 0) + 1
        playMessageSound()
        await notifyNewMessage('你有新消息', `/chat/${encodeURIComponent(msg.convId)}`)
      }
      else if (ev.kind === EVENT_KIND.DM) {
        // 群钥匙 DM 不产生聊天消息，但会新建/更新群；必须刷新群列表，否则 PC 端看不到新群。
        await refresh()
        configureRelay()
      }
      else if (ev.kind === EVENT_KIND.PROFILE) {
        // 好友/群成员头像昵称更新：刷新 profileCache 与 contactList，并确保新成员进入资料订阅名单。
        await refresh()
        configureRelay()
      }
    }
    relay.onEvent(onRelayEvent)
    terminalRelay.setEventHandler(ev => { relay.injectEvent(ev) })
    terminalRelay.start()
    relay.connect()
    // 连上中继后：补发离线队列 + 发一次全量快照（新设备/离线端借此一次补齐）
    let pumpRetry: ReturnType<typeof setTimeout> | null = null
    let lastBackfillAt = 0
    const pump = async () => {
      if (!relay.hasConnection()) {
        // 0.8.23：登录瞬间中继可能还没连上，原来直接 return 要等 60 秒轮询才补拉——
        // 这正是“新装 PC 扫码登录后同步要等很久”的元凶。没连上就 800ms 后再试。
        if (!pumpRetry) pumpRetry = setTimeout(() => { pumpRetry = null; void pump() }, 800)
        return
      }
      try {
        // 中继刚连上：如果登录首同步还没完成，立即补一轮（广播+备份），避免手机当时不在线就永远缺通讯录
        if (!loginSyncDone && myPub.value) { loginSyncAnnounced = false; void afterLoginSync() }
        // 本机通讯录仍空且距上次广播 >20s：主动重播一次，手机上线后必回快照（0.8.36）
        if (myPub.value && !contactList.value.length && Date.now() - lastReAnnounceAt > 20000) {
          lastReAnnounceAt = Date.now()
          loginSyncAnnounced = false
          void device.announceDevice().then(() => diag('SYNC_REANNOUNCE_SENT')).catch(() => {})
        }
        // 上线补拉最近 7 天发给本号的事件：首次/重连/每 5 分钟一次，避免每 15 秒重复灌历史快照。
        if (!lastBackfillAt || Date.now() - lastBackfillAt > 5 * 60 * 1000) {
          lastBackfillAt = Date.now()
          relay.requestBackfill(Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60)
        }
        void pushSvc.ensureDesktopPushNode().catch(() => {})
        void terminalRelay.ensureAnnounced().catch(() => {})
        void identity.republishProfileIfNeeded().catch(() => {})
        await sync.syncOnOnline()
        await refresh()
        syncReady.value = true
      } catch { /* 同步失败不影响聊天 */ }
    }
    // 任一中继连上就立刻补拉，不等 800ms 重试 / 60s 轮询
    try { relay.onOpen(() => { void pump() }) } catch { /* noop */ }
    void pump()
    setInterval(pump, 15000)
    // 前台 5 秒轻量补拉：WebSocket 实时事件之外的兜底，不刷全量 DB。
    setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      if (!relay.hasConnection()) return
      try { relay.requestRecentBackfill(Math.floor(Date.now() / 1000) - 300) } catch { /* ignore */ }
    }, 5000)
  }

  async function send(convId: string, body: { type: 'text'|'voice'|'image'|'emoji'|'file'; text?: string; media?: any; location?: { lat: number; lng: number; name: string } }) {
    if (convId === chat.SELF_CONV) {
      const msg = await chat.sendSelfNote(body)
      messages.value.push(msg)
      return msg
    }
    // 中继刚启动可能还没连上，短暂等待，避免首条消息丢失
    for (let i = 0; i < 10 && !relay.hasConnection(); i++) await new Promise(r => setTimeout(r, 200))
    const g = groupList.value.find(x => x.id === convId)
    if (!g) {
      let contactNow = await db.getContact(convId)
      if (!contactNow?.profile?.xpub) {
        relay.requestProfiles([convId])
        for (let i = 0; i < 20; i++) {
          await new Promise(r => setTimeout(r, 150))
          contactNow = await db.getContact(convId)
          if (contactNow?.profile?.xpub) break
        }
        await refresh()
      }
    }
    const msg = g ? await chat.sendGroup(convId, body) : await chat.sendDM(convId, body)
    if (convId === activeConv.value) messages.value.push(msg)
    return msg
  }

  async function myCard(displayName: string) { return makeMyCard(displayName) }

  // 「拨号」：扫码/贴链接后发好友请求，不直接进通讯录，等对方通过。
  async function sendFriendRequest(cardJson: string, greeting = ''): Promise<Profile> {
    const p = await parseCard(cardJson)
    await friendReq.sendFriendRequest(p, greeting)
    return p
  }
  // 「接听」：通过请求，双方互进通讯录。
  async function acceptRequest(pub: string) {
    const ok = await friendReq.acceptRequest(pub)
    if (ok) { await refresh(); configureRelay(); publishBackup() }
    return ok
  }
  async function ignoreRequest(pub: string) { await friendReq.ignoreRequest(pub); await refresh() }

  // ---------- 未读与已读（v1.1 1.5.3） ----------
  async function markRequestsSeen() {
    seenRequestsAt.value = Date.now()
    await db.setKV('seen-requests-at', seenRequestsAt.value)
  }
  async function markIntrosSeen() {
    seenIntrosAt.value = Date.now()
    await db.setKV('seen-intros-at', seenIntrosAt.value)
  }
  async function markIntroRead(id: string) {
    if (!id || introsRead.value.includes(id)) return
    introsRead.value = [...introsRead.value, id]
    await db.setKV('intros-read', introsRead.value)
  }

  // ---------- 遇见（阶段 3 / v1.1） ----------
  function clearBanner() { banner.value = null }
  async function meetRefresh() { await refresh() }
  async function meetPublish(input: { alias: string; avatar?: string; bio?: string; tags?: string[]; area: string }) {
    const ok = await meetSvc.publishAreaCard(input)
    if (ok) { await refresh(); reconfigureMeetRelay() }
    return ok
  }
  async function meetRevoke() {
    const ok = await meetSvc.revokeAreaCard()
    await refresh()
    return ok
  }
  async function meetClose() {
    const ok = await meetSvc.closeMeetMode()
    await refresh()
    return ok
  }
  async function meetListCards(area: string) { return meetSvc.listAreaCards(area) }
  async function meetProfile(tempPub: string) { return meetSvc.getMeetProfile(tempPub) }
  async function meetHelloState(tempPub: string) { return meetSvc.getHelloState(tempPub) }
  async function meetSendHello(tempPub: string, text: string) {
    const ok = await meetSvc.sendHello(tempPub, text)
    if (ok) await refresh()
    return ok
  }
  async function meetMarkHelloSent(tempPub: string) { await meetSvc.markHelloSent(tempPub); await refresh() }
  async function meetSendMessage(
    tempPub: string,
    text = '',
    opts: { type?: 'text' | 'emoji' | 'image'; media?: { mime: string; dataUrl: string }; onProgress?: (p: MeetSendProgress) => void } = {}
  ) {
    const msg = await meetSvc.sendMeetMessage(tempPub, text, opts)
    await refresh()
    return msg
  }
  async function meetGetChat(tempPub: string) { return meetSvc.getMeetChat(tempPub) }
  async function meetMarkChatSeen(tempPub: string) { await meetSvc.markChatSeen(tempPub); await refresh() }
  async function meetMarkHellosSeen() { await meetSvc.markHellosSeen(); await refresh() }
  async function meetIgnoreHello(id: string) { await meetSvc.ignoreHello(id); await refresh() }
  async function meetMute(tempPub: string) { await meetSvc.muteMeetPerson(tempPub); await refresh() }
  async function meetForget(tempPub: string) { await meetSvc.forgetMeetPerson(tempPub); await refresh() }
  async function meetEndChat(tempPub: string) { await meetSvc.endMeetChat(tempPub); await refresh() }
  async function meetAddFriend(tempPub: string, greeting = '') { return meetSvc.sendMeetFriendRequest(tempPub, greeting) }
  async function meetSetArea(area: string) { await meetSvc.setMeetArea(area); await refresh() }
  async function meetPrune() { return meetSvc.pruneExpired() }

  // ---------- 离线提醒：分布式用户推送节点（零内容） ----------
  async function isPushEnabled(): Promise<boolean> {
    return pushCore.isPushEnabled().catch(() => false)
  }

  async function pushDiagnostics(): Promise<PushDiagnosticsView> {
    const raw = await pushCore.pushDiagnostics().catch((): Record<string, unknown> => ({}))
    const diag = normalizePushDiagnostics(raw)
    pushDiag.value = diag
    return diag
  }

  async function testPushDetailed(): Promise<PushResult> {
    const r = await pushCore.testPushDetailed().catch((): PushResult => ({ ok: false, reason: 'gateway-error' }))
    const entry = { ok: !!r.ok, reason: r.reason, at: Date.now() }
    pushLastTest.value = entry
    if (pushDiag.value) pushDiag.value = { ...pushDiag.value, lastTest: entry }
    return r
  }

  async function pushTest(): Promise<boolean> {
    return (await testPushDetailed()).ok
  }

  async function getPushNodes(): Promise<string[]> {
    const nodes = parsePushNodes(await pushCore.getPushNodes().catch(() => []))
    pushNodeList.value = nodes
    return nodes
  }

  async function setPushNodes(nodes: string[]): Promise<void> {
    const list = parsePushNodes(nodes)
    await pushCore.setPushNodes(list)
    pushNodeList.value = list
    // 保存后必须重新订阅，否则新节点不会进入当前浏览器订阅。
    await subscribePush({ nodePubkeys: list })
    await pushDiagnostics()
  }

  async function setPushAuto(on: boolean): Promise<void> {
    pushAuto.value = !!on
    await setAutoPushEnabled(pushAuto.value).catch(() => null)
    if (on) await subscribePush()
    else await unsubscribePush()
  }

  async function subscribePush(options?: { nodePubkeys?: string[] }): Promise<PushResult> {
    const payload = options ? { nodePubkeys: parsePushNodes(options.nodePubkeys || []) } : undefined
    const r = await pushCore.subscribePush(payload).catch((): PushResult => ({ ok: false, reason: 'subscribe-failed' }))
    pushEnabled.value = !!r.ok
    if (r.ok) pushAuto.value = true
    await pushDiagnostics().catch(() => null)
    return r
  }

  async function unsubscribePush(): Promise<boolean> {
    const ok = await pushCore.unsubscribePush().catch(() => false)
    pushEnabled.value = false
    await pushDiagnostics().catch(() => null)
    return ok
  }

  async function pushSubscribe(options?: { nodePubkeys?: string[] }): Promise<PushResult> {
    return subscribePush(options)
  }

  async function pushUnsubscribe(): Promise<boolean> {
    return unsubscribePush()
  }

  async function meetPrivacySeen() { return meetSvc.hasSeenMeetPrivacy() }
  async function markMeetPrivacySeen() { await meetSvc.markMeetPrivacySeen() }
  async function meetTipSeen() { return meetSvc.hasSeenMeetTip() }
  async function markMeetTipSeen() { await meetSvc.markMeetTipSeen() }

  // ---------- 好友介绍（阶段 2） ----------
  async function introduce(target: Profile, toPub: string, note: string): Promise<boolean> {
    return introSvc.sendIntro(target, toPub, note)
  }
  async function introHelloSent(pub: string) { return introSvc.hasIntroHelloSent(pub) }
  async function markIntroHelloSent(pub: string) { await introSvc.markIntroHelloSent(pub) }
  async function removeIntro(id: string) { await introSvc.removeIntro(id); await refresh() }
  async function clearIntros() { await introSvc.clearIntros(); await refresh() }

  // ---------- 登录后首同步（全局幂等，扫码登录/迁移/恢复/输入身份码都走这里） ----------
  let loginSyncRunning: Promise<void> | null = null
  let loginSyncDone = false
  let loginSyncAnnounced = false
  let lastReAnnounceAt = 0
  async function waitRelayUp(ms: number): Promise<boolean> {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (relay.hasConnection()) return true
      await new Promise(r => setTimeout(r, 200))
    }
    return relay.hasConnection()
  }
  /**
   * 登录后把「头像昵称(PROFILE) + 通讯录/群(BACKUP) + 对方在线快照(snapshot)」拉齐。
   * 1) 等中继连上(最多 8s)；2) 上线广播 DEVICE_ANNOUNCE（对方在线会立刻回 snapshot）；
   * 3) 事件驱动拉 BACKUP；4) refresh + configureRelay（新联系人纳入 authors）。
   * 幂等；中继重连后由 pump 再次触发（loginSyncDone 前）。
   */
  async function afterLoginSync(): Promise<void> {
    if (!myPub.value || deviceRemoved.value) return
    try { startListening() } catch { /* noop */ }
    if (loginSyncDone) return
    if (loginSyncRunning) return loginSyncRunning
    loginSyncRunning = (async () => {
      let anyRelayUp = false
      try {
        // 登录后快照握手：手机当时未连中继/刚升级缓存时，一次广播可能落空。
        // 20 秒内重复广播 + 拉备份，拿到通讯录/群/头像昵称任一项立刻收尾；
        // 后续 pump 仍会在本机为空时继续重播，保证手机上线后一定能补齐。
        const deadline = Date.now() + 20000
        let backupTried = false
        do {
          const up = await waitRelayUp(3000)
          diag('SYNC_RELAY_UP', up ? 'ok' : 'wait', `attempt=${loginSyncAnnounced ? 'repeat' : 'first'}`)
          if (!up) continue
          anyRelayUp = true
          loginSyncAnnounced = true
          try {
            await device.announceDevice()
            diag('SYNC_ANNOUNCE_SENT', String(myPub.value || '').slice(0, 8))
          } catch (e) {
            loginSyncAnnounced = false
            diag('SYNC_ANNOUNCE_ERR', e instanceof Error ? e.message : String(e))
          }
          if (!backupTried) {
            backupTried = true
            try {
              const b = await Promise.race([
                restoreBackup(),
                new Promise<null>(resolve => setTimeout(() => { diag('SYNC_BACKUP_TIMEOUT'); resolve(null) }, 12000)),
              ])
              diag('SYNC_BACKUP', b ? `contacts=${b.contacts} groups=${b.groups}` : 'none')
            } catch (e) { diag('SYNC_BACKUP_ERR', e instanceof Error ? e.message : String(e)) }
          }
          await refresh()
          const prof = await readMyProfileSnapshot().catch(() => null)
          diag('SYNC_STATE', `contacts=${contactList.value.length} groups=${groupList.value.length} profile=${prof?.displayName || prof?.avatar ? 'yes' : 'no'}`)
          try { configureRelay() } catch { /* ignore */ }
          syncReady.value = true
          if (contactList.value.length || groupList.value.length || prof?.displayName || prof?.avatar) {
            try { void publishBackup() } catch { /* ignore */ }
            break
          }
          await new Promise(r => setTimeout(r, 1200))
        } while (Date.now() < deadline)
        try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('nochat:sync-applied', { detail: { op: 'login', at: Date.now() } })) } catch { /* ignore */ }
        if (anyRelayUp) loginSyncDone = true
      } finally { loginSyncRunning = null }
    })()
    return loginSyncRunning
  }

  // ---------- 设备（三端平等，方案 §3.4） ----------
  async function announceDevice() { await device.announceDevice() }
  /** 移出某台设备（任何一端都能做）。成功返回 true。 */
  async function removeDevice(id: string) {
    const ok = await device.revokeDevice(id)
    await refresh()
    return ok
  }
  /** 兼容旧名：移出设备。 */
  async function revokeDevice(id: string) { return removeDevice(id) }
  /** 给设备改名（同步给其他端）。 */
  async function renameDevice(id: string, name: string) {
    await device.renameDevice(id, name)
    await refresh()
  }
  /** 新设备：生成一次性「添加设备」二维码（TTL 180s，不含任何身份信息）。 */
  async function addDeviceClaim(): Promise<HandoffClaim> { return handoff.createClaim() }
  /** 老设备：批准交接（任何一端都能批准）。 */
  async function approveAddDevice(sessionId: string, newXPubB64url: string, phrase: string): Promise<boolean> {
    const ok = await handoff.approveHandoff(sessionId, newXPubB64url, phrase)
    if (ok) await refresh()
    return ok
  }
  /** 新设备：等待老设备批准；cb(phrase, fromPub, meta)。返回 cancel()。 */
  function waitAddDevice(claim: HandoffClaim, cb: (phrase: string, fromPub: string, meta: HandoffMeta) => void): () => void {
    return handoff.waitForHandoff(claim.sessionId, claim.xSeedHex, cb)
  }

  // NC号 v2：号码由密码学自算（身份公钥指纹），发布声明让别人按号找到我；通过与否我说了算。
  async function setNCNumber() {
    const n = await ncnum.publishNCNumber()
    myNC.value = n
    return n
  }
  /** 首次联网自动公布声明：NC号没有中心目录，声明不常驻中继别人就查不到（后进站补投递）。 */
  let ncAnnounced = false
  function announceNCWhenConnected() {
    if (ncAnnounced || !myPub.value) return
    ncAnnounced = true
    ncnum.publishNCNumber().then(n => { myNC.value = n }).catch(() => { ncAnnounced = false })
  }
  // 中继握手成功就补发声明：断线重连/换站后 NC号 声明不丢（加好友跑得通的前提）。
  relay.onOpen(() => announceNCWhenConnected())
  async function resolveNCNumber(input: string) { return ncnum.resolveNCNumber(input) }
  async function addByNCNumber(input: string, greeting = '') {
    const r = await ncnum.resolveNCNumber(input)
    if (!r) throw new Error('没找到这个 NC号')
    await friendReq.sendFriendRequest(r.card, greeting)
    return r.card
  }

  // 同一 WiFi 直连（LocalSend 式）：文件走点对点，不经中继、不限大小。
  async function directSendFile(file: Blob & { name?: string }, toDeviceId: string) { return direct.directSend(file, toDeviceId) }
  function onDirectFile(h: (blob: Blob, meta: direct.DirectFile) => void) { direct.onDirectFile(h) }
  function onDirectState(h: (s: string) => void) { direct.onDirectState(h as any) }
  function resetDirect() { direct.reset() }
  const directAvailable = direct.directAvailable()

  async function updateProfile(p: { displayName: string; realName: string; avatar: string; bio: string }) {
    const prof = await saveAndPublishProfile(p)
    sync.syncProfilePut(prof)
    return prof
  }

  // ---------------------------------------------------------------------------
  // 退出登录 / 清数据 —— 老板 2026-12-12 定案：锁屏机制整体废除。
  //
  //   退出登录 = 回到身份/入口流程（手机 /identity，PC/平板 /add-device），
  //   身份、通讯录、聊天记录一条都不删；唯一会删数据的入口是 clearData()，
  //   只由 /settings/clear-data 调用。
  // ---------------------------------------------------------------------------

  /** 退出登录：停同步、清内存明文，回到身份入口流程。绝不碰 IndexedDB。 */
  function logout(reason: 'self' | 'removed' = 'self') {
    logoutReason.value = reason
    try { terminalRelay.stop() } catch { /* ignore */ }
    try { relay.disconnect() } catch { /* 未连接时忽略 */ }
    // 内存里的明文全部丢掉（回到入口后由 init()/refresh() 从本地库重新读回）
    messages.value = []
    contactList.value = []
    groupList.value = []
    requests.value = []
    deviceList.value = []
    activeConv.value = ''
    unread.value = {}
    syncReady.value = false
  }

  /** 取本机 12 词身份码（只在已验证的页面临时显示，离开即丢）。 */
  async function revealPhrase(): Promise<string> {
    const id = await db.getIdentity()
    if (!id) throw new Error('本机还没有身份')
    return bytesToPhrase(fromHex(id.seedHex))
  }

  /**
   * 唯一会删数据的动作（A-3）：清本机全部数据并回到首次启动状态。
   * 调用方（ClearDataView）必须先让用户抄下 12 词身份码 + 二次确认。
   */
  async function clearData() {
    try { await terminalRelay.reset(true) } catch { /* 转话站缓存清理失败不阻断退出 */ }
    try { relay.disconnect() } catch { /* 未连接时忽略 */ }
    await db.clearAll()
    sync._resetSyncQueue()
    sync.resetDeviceIdCache()
    myPub.value = ''
    recoveryConfirmed.value = false
    messages.value = []
    contactList.value = []
    groupList.value = []
    activeConv.value = ''
    unread.value = {}
    requests.value = []
    deviceList.value = []
    deviceMe.value = ''
    deviceRemoved.value = false
    syncReady.value = false
    lastSyncAt.value = 0
    myNC.value = ''
    ncAnnounced = false
    cleared.value = true
    try {
      sessionStorage.removeItem('nochat_face_bypass')
      sessionStorage.removeItem('nochat_pending_phrase')
      sessionStorage.removeItem('nochat_pair_notice')
    } catch { /* 无 sessionStorage 环境忽略 */ }
    ready.value = false
  }

  /** 退出账号：清空本机当前账号数据并回到扫码登录，供换号使用。 */
  async function logoutAccount(): Promise<void> {
    await clearData()
  }

  async function createGroup() { const id = await chat.createGroup(); await refresh(); publishBackup(); return id }
  async function invite(groupId: string, pubkey: string) { await chat.inviteToGroup(groupId, pubkey); await refresh(); publishBackup() }
  async function kick(groupId: string, pubkey: string) { const ok = await chat.kickFromGroup(groupId, pubkey); await refresh(); publishBackup(); return ok }
  async function renameGroup(groupId: string, name: string) { await chat.renameGroup(groupId, name); await refresh(); publishBackup() }
  async function setGroupAnnouncement(groupId: string, text: string) { await chat.setGroupAnnouncement(groupId, text); await refresh(); publishBackup() }
  async function leaveGroup(groupId: string) { await chat.leaveGroup(groupId); await refresh(); publishBackup() }
  async function rotateGroupKey(groupId: string) { const ok = await chat.rotateGroupKey(groupId); return ok }
  async function setRemark(pubkey: string, remark: string) { await contacts.setRemark(pubkey, remark); await refresh(); publishBackup() }

  /**
   * 共同好友：读 mutual:<pubkey> 的 pubkey 列表，映射当前通讯录。
   * 已删除的人不在通讯录里，天然被过滤；按 displayName 排序，同名时以 pubkey 兜底保证稳定。
   */
  async function mutualOf(pubkey: string): Promise<Contact[]> {
    if (!pubkey) return []
    const pubs = await loadMutualPubkeys(pubkey)
    const byPub = new Map(contactList.value.map(c => [c.pubkey, c]))
    const seen = new Set<string>()
    const list: Contact[] = []
    for (const p of pubs) {
      if (!p || p === pubkey || seen.has(p)) continue
      const c = byPub.get(p)
      if (!c) continue // 已删除/不在当前通讯录
      seen.add(p)
      list.push(c)
    }
    const nameOf = (c: Contact) => c.profile?.displayName || c.remark || c.pubkey
    return list.sort((a, b) => {
      const byName = nameOf(a).localeCompare(nameOf(b), 'zh-CN')
      return byName || a.pubkey.localeCompare(b.pubkey)
    })
  }

  async function removeFriend(pubkey: string) {
    await clearMutualPubkeys(pubkey)
    await contacts.removeContact(pubkey)
    await refresh(); publishBackup()
  }

  /** 回到前台/网络恢复时立即补拉离线消息，避免等到下一个 5 分钟窗口。 */
  async function catchUpNow(): Promise<void> {
    if (!myPub.value || deviceRemoved.value || !relay.hasConnection()) return
    relay.requestBackfill(Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60)
    await refresh()
  }

  // 恢复流程里调用：从中继取回自备份的通讯录/群。
  async function restoreBackup() {
    const res = await restoreBackupFromRelay()
    if (res) await refresh()
    return res
  }

  async function requestNotifyPermission(): Promise<boolean> {
    if (typeof Notification === 'undefined') return false
    if (Notification.permission === 'granted') return true
    if (Notification.permission === 'denied') return false
    try { return (await Notification.requestPermission()) === 'granted' } catch { return false }
  }

  async function notifyNewMessage(body = '你有新消息', path = '/messages') {
    // 前台：只显示顶部横幅（不弹系统通知）；正在对应页面时由 App.vue 静默吞掉。
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      banner.value = { text: body, path }
      return
    }
    // 桌面安装版（Electron）：窗口隐藏到托盘后由原生系统通知接管，点击可唤起窗口并跳到对应页面。
    const desktop = typeof window !== 'undefined'
      ? (window as unknown as { nochatDesktop?: { notify?: (payload: { body: string; path: string }) => void } }).nochatDesktop
      : undefined
    if (desktop?.notify) {
      try { desktop.notify({ body, path }); return } catch { /* 失败时回退浏览器通知 */ }
    }
    // 后台：系统通知；只带一句提示，不带招呼/消息正文，避免锁屏泄露。
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
      if ('serviceWorker' in navigator) {
        const reg = await pushSvc.swRegistrationReady(1200)
        if (reg) {
          await reg.showNotification('NoChat', {
            body, tag: 'nochat-msg', icon: './nc-round-192.png', badge: './nc-round-192.png',
            data: { url: location.href.split('#')[0] + '#' + path, path }
          } as NotificationOptions)
          return
        }
      }
      new Notification('NoChat', { body })
    } catch { /* ignore */ }
  }

  return {
    ready, myPub, recoveryConfirmed, messages, contactList, groupList, profileCache, profileOf, ensureProfile, activeConv, unread, requests,
    deviceList, deviceMe, deviceRemoved, syncReady, lastSyncAt, logoutReason,
    cleared,
    // 兼容期别名：devices 与 deviceList 指向同一个 ref，旧 .vue 不会崩
    devices: deviceList,
    myNC, identityError,
    fontScale, setFontScale, applyFontScale,
    desktopBadgeCount,
    init, refresh, loadMessages, startListening, send, myCard,
    sendFriendRequest, acceptRequest, ignoreRequest,
    announceDevice, afterLoginSync, removeDevice, revokeDevice, renameDevice,
    addDeviceClaim, approveAddDevice, waitAddDevice,
    setNCNumber, resolveNCNumber, addByNCNumber, announceNCWhenConnected,
    intros, introduce, removeIntro, clearIntros, introHelloSent, markIntroHelloSent,
    unreadRequests, unreadIntros, introsRead, markRequestsSeen, markIntrosSeen, markIntroRead,
    meetStatus, meetBadge, meetCards, meetHellos, meetChats, meetArea, meetTempPub, banner, clearBanner,
    meetRefresh, meetPublish, meetRevoke, meetClose, meetListCards, meetProfile, meetHelloState,
    meetSendHello, meetMarkHelloSent, meetSendMessage, meetGetChat, meetMarkChatSeen, meetMarkHellosSeen,
    meetIgnoreHello, meetMute, meetForget, meetEndChat, meetAddFriend, meetSetArea, meetPrune,
    meetPrivacySeen, markMeetPrivacySeen, meetTipSeen, markMeetTipSeen,
    pushEnabled, pushAuto, pushDiag, pushLastTest, pushNodeList,
    pushDiagnostics, testPushDetailed, pushTest, pushReasonText, parsePushNodes,
    isPushEnabled, getPushNodes, setPushNodes, subscribePush, unsubscribePush,
    pushSubscribe, pushUnsubscribe, setPushAuto,
    mutualOf,
    directSendFile, onDirectFile, onDirectState, resetDirect, directAvailable,
    updateProfile, logout, logoutAccount, createGroup, invite, kick, setRemark, removeFriend,
    revealPhrase, clearData,
    renameGroup, setGroupAnnouncement, leaveGroup, rotateGroupKey,
    requestNotifyPermission, restoreBackup, catchUpNow,
    configureRelay,
    userRelay,
    relayPool, domesticRelayReady, failoverRelay, relayPresets, relayGaps, mirrorGaps,
    SELF_CONV: chat.SELF_CONV
  }
})




