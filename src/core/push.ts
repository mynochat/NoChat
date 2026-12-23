// 分布式推送：每个在线用户设备都是免费服务点，推送只在用户授权的在线节点之间代发。
// 订阅端只把 Web Push 订阅信封加密送给节点；节点只转发“有新事件”的零内容提醒。
// 硬口径：没有官方/中心网关；任何消息正文、昵称、群名都不进入推送通道。
import { getKV, setKV, delKV, getIdentity, listRelays, getDeviceId, listContacts } from './db'
import { buildSignedEvent, verifyEvent, pushNodeAnnounceTags, pushHintTags, wakeGrantTags } from './events'
import { encryptFor, decryptFrom } from './crypto'
import { isDesktopShellRuntime } from './desktop-reauth'
import { diag } from './diag'
import { relay } from './relay'
import { EVENT_KIND, TAGS, firstTag, type WireEvent, type PushNode, type PushNodeAnnouncement } from './types'

export const PUSH_VAPID_PUBLIC_KEY_KV = 'push-vapid-public-key'
const PUSH_NODES_KEY = 'push-node-pubkeys'
const GATEWAY_KEY = 'push-gateway'
const SUBSCRIPTION_KEY = 'push-subscription'
const DIAGNOSTIC_KEY = 'push-diagnostics'
const NODE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const SUBSCRIPTION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DISCOVERY_TIMEOUT_MS = 2000

/** 兼容旧 UI 的空默认值；新模型没有任何官方/中心网关。 */
export const DEFAULT_GATEWAY = ''
export const DEFAULT_GATEWAYS: readonly string[] = []

export interface PushSubscriptionInfo {
  endpoint: string
  keys: { p256dh: string; auth: string }
  relays: string[]
  pubkey?: string
  deviceId?: string
  vapidPublicKey?: string
  expiresAt?: number
  nodePubkey?: string
  nodeXpub?: string
  gateways?: string[]
  createdAt?: number
}

export interface SubscribePushOptions {
  nodePubkeys?: string[]
}

export type PushTestResult = { ok: boolean; reason?: string; at: number }

export interface PushDiagnostics {
  available: boolean
  permission: NotificationPermission | 'unsupported'
  enabled: boolean
  swRegistered: boolean
  browserSubscribed: boolean
  nodes: string[]
  nodeCount: number
  primaryNode?: string
  relayCount: number
  subscriptionExpiresAt?: number
  expiresAt?: number
  lastTest?: { ok: boolean; reason?: string; at: number }
  notes: string[]
  platformNotes: string[]
  /** 兼容旧 UI 字段名；语义已改为节点公钥列表。 */
  gateways: string[]
}

function b64urlToUint8(base64: string): ArrayBuffer {
  const raw = String(base64 || '')
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error('invalid-base64url')
  const padding = '='.repeat((4 - raw.length % 4) % 4)
  const binary = atob((raw + padding).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out.buffer as ArrayBuffer
}

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value)
}

function validVapidPublicKey(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false
  try { return b64urlToUint8(value).byteLength === 65 } catch { return false }
}

function wssRelays(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const url = typeof item === 'string' ? item.trim() : ''
    if (/^wss:\/\//.test(url) && !out.includes(url)) out.push(url)
  }
  return out
}

function unique(values: string[]): string[] {
  const out: string[] = []
  for (const value of values) if (value && !out.includes(value)) out.push(value)
  return out
}

function splitNodeList(raw: unknown): string[] {
  const list = String(typeof raw === 'string' ? raw : '')
    .split(/[,;\n]/)
    .map(item => item.trim())
    .filter(isHex64)
  return unique(list)
}

/** 外部 CLI 生成 VAPID 密钥对后，把公钥写进本地 KV；私钥不进仓库、不进应用。 */
export async function setPushNodeVapidPublicKey(vapidPublicKey: string): Promise<void> {
  if (!validVapidPublicKey(vapidPublicKey)) throw new Error('invalid-vapid-public-key')
  await setKV(PUSH_VAPID_PUBLIC_KEY_KV, vapidPublicKey)
}

export async function getPushNodeVapidPublicKey(): Promise<string | undefined> {
  const key = await getKV<string>(PUSH_VAPID_PUBLIC_KEY_KV)
  return validVapidPublicKey(key) ? key : undefined
}

/** 发布本机作为分布式推送节点的公开公告。 */
export async function announcePushNode(name?: string): Promise<WireEvent> {
  const identity = await getIdentity()
  if (!identity) throw new Error('no-identity')
  const deviceId = await getDeviceId()
  if (!deviceId) throw new Error('no-device')
  const vapidPublicKey = await getPushNodeVapidPublicKey()
  if (!vapidPublicKey) throw new Error('no-vapid-public-key')
  const relays = wssRelays((await listRelays()).filter(r => r.enabled).map(r => r.url))
  if (!relays.length) throw new Error('relays-empty')

  const announcedName = String(name || '').trim() || deviceId
  const content: PushNodeAnnouncement = {
    v: 1,
    pubkey: identity.edPubHex,
    xpub: identity.xPubHex,
    vapidPublicKey,
    name: announcedName,
    ts: Date.now(),
    relays
  }
  const event = await buildSignedEvent(
    identity.edSeedHex,
    identity.edPubHex,
    EVENT_KIND.PUSH_NODE_ANNOUNCE,
    pushNodeAnnounceTags(identity.edPubHex, deviceId, announcedName),
    JSON.stringify(content)
  )
  const ok = await relay.publishReliably(event, 3, 1200)
  if (!ok) throw new Error('publish-failed')
  return event
}

async function parseNodeEvent(event: WireEvent): Promise<PushNode | null> {
  if (event.kind !== EVENT_KIND.PUSH_NODE_ANNOUNCE) return null
  if (!(await verifyEvent(event))) return null
  if (firstTag(event.tags, TAGS.version) !== '1') return null
  const announcedPub = firstTag(event.tags, TAGS.recipient)
  const deviceId = firstTag(event.tags, TAGS.device)
  if (!isHex64(announcedPub) || announcedPub !== event.pub || !deviceId) return null

  let parsed: unknown
  try { parsed = JSON.parse(event.content) } catch { return null }
  if (!parsed || typeof parsed !== 'object') return null
  const data = parsed as Partial<PushNodeAnnouncement>
  if (data.v !== 1 || !isHex64(data.pubkey) || data.pubkey !== event.pub || announcedPub !== data.pubkey) return null
  if (!isHex64(data.xpub) || !validVapidPublicKey(data.vapidPublicKey)) return null
  const relays = wssRelays(data.relays)
  if (!relays.length) return null
  const ts = Number(data.ts)
  const now = Date.now()
  if (!Number.isFinite(ts) || ts < now - NODE_TTL_MS || ts > now + 5 * 60 * 1000) return null

  return {
    v: 1,
    pubkey: data.pubkey,
    xpub: data.xpub,
    vapidPublicKey: data.vapidPublicKey,
    name: typeof data.name === 'string' ? data.name : deviceId,
    ts,
    relays,
    deviceId,
    eventId: event.id
  }
}

/** 从已签名公告中发现节点；只认 7 天内、签名正确、公钥对齐的公告。 */
export async function discoverPushNodes(timeoutMs = DISCOVERY_TIMEOUT_MS): Promise<PushNode[]> {
  const since = Math.floor((Date.now() - NODE_TTL_MS) / 1000)
  const raw: WireEvent[] = []
  const subId = `nochat-push-nodes-${Date.now()}`
  let off: (() => void) | undefined
  try {
    off = relay.queryOnce(
      [{ kinds: [EVENT_KIND.PUSH_NODE_ANNOUNCE], since }],
      subId,
      event => { raw.push(event) },
      timeoutMs
    )
    await new Promise<void>(resolve => setTimeout(resolve, timeoutMs + 20))
  } catch {
    return []
  } finally {
    try { off?.() } catch { /* noop */ }
  }

  const byKey = new Map<string, PushNode>()
  for (const event of raw) {
    const node = await parseNodeEvent(event)
    if (!node) continue
    const key = `${node.pubkey}:${node.deviceId || ''}`
    const prev = byKey.get(key)
    if (!prev || node.ts > prev.ts) byKey.set(key, node)
  }
  return [...byKey.values()].sort((a, b) => b.ts - a.ts)
}

/** 用户配置兼容入口；旧“网关 URL”字段现在统一表示节点公钥列表。 */
export async function getPushNodes(): Promise<string[]> {
  const configured = splitNodeList(await getKV<string>(PUSH_NODES_KEY))
  if (configured.length) return configured
  return splitNodeList(await getKV<string>(GATEWAY_KEY))
}

export async function setPushNodes(nodes: string[] | PushNode[]): Promise<void> {
  const list: string[] = []
  for (const node of nodes) {
    const pubkey = typeof node === 'string' ? node : node.pubkey
    if (isHex64(pubkey)) list.push(pubkey)
  }
  const value = unique(list).join(',')
  await setKV(PUSH_NODES_KEY, value)
  await setKV(GATEWAY_KEY, value)
}

export async function getPushGateway(): Promise<string> {
  return (await getPushNodes())[0] || ''
}

export async function setPushGateway(node: string): Promise<void> {
  await setPushNodes(splitNodeList(node))
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

export function pushAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined'
}

async function selectPushNode(explicitNodePubkeys?: string[]): Promise<PushNode | null> {
  const identity = await getIdentity()
  if (!identity) return null
  const deviceId = await getDeviceId()
  if (!deviceId) return null

  const allowed = new Set<string>([identity.edPubHex])
  for (const contact of await listContacts()) allowed.add(contact.pubkey)
  const explicit = explicitNodePubkeys ? new Set(explicitNodePubkeys.filter(isHex64)) : undefined

  const candidates = (await discoverPushNodes()).filter(node => {
    if (!allowed.has(node.pubkey)) return false
    if (node.pubkey === identity.edPubHex && node.deviceId === deviceId) return false
    if (explicit && !explicit.has(node.pubkey)) return false
    return true
  })
  candidates.sort((a, b) => b.ts - a.ts || a.pubkey.localeCompare(b.pubkey))
  return candidates[0] || null
}

/**
 * 取已激活的 Service Worker 注册，**带超时**。
 * 坑（0.8.23 实测）：在 Electron 安装版 / SW 未注册成功 / 隐私模式的窗口里，
 * navigator.serviceWorker.ready 会永远 pending（不是 reject）。
 * store.init() → refresh() → isPushEnabled() → 这里，没有超时就会把“扫码登录恢复”
 * 卡死在“已完成，正在同步…”。超时后回退 getRegistration()，拿不到就当没有 SW。
 */
export async function swRegistrationReady(timeoutMs = 1500): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  const sw = navigator.serviceWorker
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), Math.max(50, timeoutMs)) })
    const reg = await Promise.race([
      Promise.resolve(sw.ready).then(r => r || null).catch(() => null),
      timeout,
    ])
    if (reg) return reg
    try { return (await sw.getRegistration?.()) || null } catch { return null }
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function currentBrowserSubscription(): Promise<PushSubscription | null> {
  try {
    const registration = await swRegistrationReady()
    if (!registration?.pushManager) return null
    return await registration.pushManager.getSubscription()
  } catch { return null }
}

async function browserEndpoint(): Promise<string | undefined> {
  const current = await currentBrowserSubscription()
  return current?.endpoint
}

export async function isPushEnabled(): Promise<boolean> {
  if (!pushAvailable()) return false
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
  const saved = await getKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY)
  if (!saved?.endpoint || !saved.nodePubkey || !saved.expiresAt || saved.expiresAt <= Date.now()) return false
  const endpoint = await browserEndpoint()
  return !!endpoint && endpoint === saved.endpoint
}

/** 构造零内容推送提示事件，供发送方在投递消息时随事件一起广播。 */
export async function buildPushHint(toPub: string, eventId: string, type: string, ttlSec = 30): Promise<WireEvent> {
  const identity = await getIdentity()
  if (!identity) throw new Error('no identity')
  const deviceId = String(await getDeviceId() || '')
  return buildSignedEvent(
    identity.edSeedHex,
    identity.edPubHex,
    EVENT_KIND.PUSH_HINT,
    pushHintTags(toPub, eventId, type, ttlSec, deviceId),
    ''
  )
}

/** 零内容提示事件可靠投递：优先等中继 OK，失败用同一事件 ID 重投，避免“提示发了但没推到”。 */
export async function publishPushHintEvent(hint: WireEvent): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    try {
      const ackFn = (relay as unknown as { publishWithAck?: (e: WireEvent, ms?: number) => Promise<{ status?: string }> }).publishWithAck
      if (typeof ackFn === 'function') {
        const ack = await ackFn.call(relay, hint, 900)
        if (ack && (ack.status === 'delivered' || ack.status === 'unconfirmed')) return true
      }
      if (relay.publish(hint)) return true
    } catch { /* 下一轮重试 */ }
    await new Promise(resolve => setTimeout(resolve, 150 + i * 150))
  }
  return false
}

/** 订阅某个授权节点的 Web Push 代发能力；没有公告节点时明确失败。 */
export async function subscribePush(options: SubscribePushOptions = {}): Promise<{ ok: boolean; reason?: string }> {
  if (!pushAvailable()) return { ok: false, reason: 'unsupported' }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { ok: false, reason: 'permission-denied' }

  const identity = await getIdentity()
  if (!identity) return { ok: false, reason: 'no-identity' }
  const deviceId = await getDeviceId()
  if (!deviceId) return { ok: false, reason: 'no-device' }
  const relays = wssRelays((await listRelays()).filter(r => r.enabled).map(r => r.url))
  if (!relays.length) return { ok: false, reason: 'relays-empty' }

  const node = await selectPushNode(options.nodePubkeys)
  if (!node) return { ok: false, reason: 'no-push-node' }

  const registration = await swRegistrationReady(3000)
  if (!registration) return { ok: false, reason: 'sw-unavailable' }
  try {
    const current = await registration.pushManager.getSubscription()
    if (current) await current.unsubscribe()
  } catch { /* 旧订阅失效也继续重建 */ }

  let subscription: PushSubscription
  try {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64urlToUint8(node.vapidPublicKey)
    })
  } catch { return { ok: false, reason: 'subscribe-failed' } }

  const raw = subscription.toJSON()
  if (!raw.endpoint || !raw.keys?.p256dh || !raw.keys?.auth) {
    try { await subscription.unsubscribe() } catch { /* noop */ }
    return { ok: false, reason: 'subscription-invalid' }
  }

  const createdAt = Date.now()
  const expiresAt = createdAt + SUBSCRIPTION_TTL_MS
  const envelope = {
    endpoint: raw.endpoint,
    keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth },
    ownerPub: identity.edPubHex,
    deviceId,
    expiresAt,
    vapidPublicKey: node.vapidPublicKey,
    relays,
    createdAt
  }
  const content = await encryptFor(node.xpub, JSON.stringify(envelope))
  const grant = await buildSignedEvent(
    identity.edSeedHex,
    identity.edPubHex,
    EVENT_KIND.WAKE_GRANT,
    wakeGrantTags(node.pubkey, identity.edPubHex, deviceId, Math.floor(expiresAt / 1000)),
    content
  )
  if (!(await relay.publishReliably(grant, 3, 1200))) {
    try { await subscription.unsubscribe() } catch { /* noop */ }
    return { ok: false, reason: 'grant-publish-failed' }
  }

  await setKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY, {
    endpoint: raw.endpoint,
    keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth },
    relays,
    pubkey: identity.edPubHex,
    deviceId,
    vapidPublicKey: node.vapidPublicKey,
    expiresAt,
    nodePubkey: node.pubkey,
    nodeXpub: node.xpub,
    gateways: [node.pubkey],
    createdAt
  })
  return { ok: true }
}

/** 退订：发布 x=0 的过期授权，让节点停止代发，然后清理本地和浏览器订阅。 */
export async function unsubscribePush(): Promise<boolean> {
  const saved = await getKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY)
  const identity = await getIdentity()
  const deviceId = await getDeviceId()
  if (identity && saved?.nodePubkey) {
    try {
      const envelope = {
        endpoint: saved.endpoint,
        keys: saved.keys,
        ownerPub: identity.edPubHex,
        deviceId: deviceId || saved.deviceId || '',
        expiresAt: 0,
        vapidPublicKey: saved.vapidPublicKey || '',
        relays: saved.relays,
        createdAt: Date.now()
      }
      const content = saved.nodeXpub ? await encryptFor(saved.nodeXpub, JSON.stringify(envelope)) : ''
      const grant = await buildSignedEvent(
        identity.edSeedHex,
        identity.edPubHex,
        EVENT_KIND.WAKE_GRANT,
        wakeGrantTags(saved.nodePubkey, identity.edPubHex, envelope.deviceId, 0),
        content
      )
      relay.publish(grant)
    } catch { /* 离线也要完成本地退订 */ }
  }
  try {
    const current = await currentBrowserSubscription()
    if (current) await current.unsubscribe()
  } catch { /* noop */ }
  await delKV(SUBSCRIPTION_KEY)
  return true
}

/**
 * 测试推送只发布一条发给自己的零内容 PUSH_HINT。
 * ok=true 只表示提示事件已投递到中继，不代表浏览器已经收到系统通知。
 */
export async function testPushDetailed(): Promise<{ ok: boolean; reason?: string; at: number }> {
  const identity = await getIdentity()
  if (!identity) {
    const result: PushTestResult = { ok: false, reason: 'no-identity', at: Date.now() }
    await setKV(DIAGNOSTIC_KEY, result)
    return result
  }
  const hint = await buildPushHint(identity.edPubHex, `push-test-${Date.now()}`, 'dm', 30)
  let ok = false
  try { ok = relay.publish(hint) } catch { ok = false }
  const result: PushTestResult = { ok, reason: ok ? 'hint-published' : 'publish-failed', at: Date.now() }
  await setKV(DIAGNOSTIC_KEY, result)
  return result
}

/** 兼容现有 UI 的布尔返回；真实语义用 testPushDetailed()/pushDiagnostics() 获取。 */
export async function testPush(): Promise<boolean> {
  return (await testPushDetailed()).ok
}

async function swRegistered(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker?.getRegistrations) return false
    const registrations = await navigator.serviceWorker.getRegistrations()
    return registrations.length > 0
  } catch { return false }
}

export async function pushDiagnostics(): Promise<PushDiagnostics> {
  const saved = await getKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY)
  const lastTest = await getKV<PushTestResult>(DIAGNOSTIC_KEY)
  const nodes = await getPushNodes()
  const relays = (await listRelays()).filter(r => r.enabled && /^wss:\/\//.test(r.url))
  const endpoint = await browserEndpoint()
  const registered = await swRegistered()
  const permission = notificationPermission()
  const platformNotes = [
    'iOS 16.4+ 且添加到主屏才支持 Web Push；iOS Safari 标签页通常只有打开应用时提醒。',
    '国内标准安卓浏览器普遍不支持 Web Push；桌面 Chrome/Edge 与 Android Chrome 可用。'
  ]
  const notes = [...platformNotes]
  if (!pushAvailable()) notes.push('这个环境不支持 Web Push')
  if (permission === 'default') notes.push('尚未授权通知')
  if (!relays.length) notes.push('没有可用的加密转话站，节点无法监听唤醒提示')
  if (!nodes.length) notes.push('未配置推送节点；本机也没有发现授权节点公告')
  if (saved?.expiresAt && saved.expiresAt <= Date.now()) notes.push('节点授权已过期，需要重新订阅')
  if (lastTest?.reason === 'hint-published') notes.push('测试推送只表示 PUSH_HINT 已发布，不代表已收到系统通知')

  return {
    available: pushAvailable(),
    permission,
    enabled: await isPushEnabled(),
    swRegistered: registered,
    browserSubscribed: !!endpoint,
    nodes,
    nodeCount: nodes.length,
    primaryNode: saved?.nodePubkey || nodes[0],
    relayCount: relays.length,
    subscriptionExpiresAt: saved?.expiresAt,
    expiresAt: saved?.expiresAt,
    lastTest,
    notes,
    platformNotes,
    gateways: nodes
  }
}

/** 桌面端内置推送节点：本机在线时可为好友/同号设备代发零内容 Web Push。 */
const PUSH_GRANTS_KEY = 'push-node-grants'
const PUSH_ANNOUNCED_KEY = 'push-node-announced-v2'

export interface PushNodeGrant {
  ownerPub: string
  deviceId: string
  endpoint: string
  keys: { p256dh: string; auth: string }
  expiresAt: number
  createdAt: number
  sourceEventId?: string
}

function grantKey(g: PushNodeGrant): string { return [g.ownerPub, g.deviceId, g.endpoint].join('|') }

async function readPushGrants(): Promise<Record<string, PushNodeGrant>> {
  const raw = await getKV<Record<string, PushNodeGrant>>(PUSH_GRANTS_KEY)
  return raw && typeof raw === 'object' ? raw : {}
}

export async function grantedOwners(now = Date.now()): Promise<string[]> {
  const grants = await readPushGrants()
  return [...new Set(Object.values(grants).filter(g => g && g.expiresAt > now).map(g => g.ownerPub))]
}

export async function handleWakeGrantEvent(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.WAKE_GRANT) return false
  if (!(await verifyEvent(ev))) return false
  const id = await getIdentity()
  if (!id) return false
  const nodePub = firstTag(ev.tags, TAGS.recipient)
  if (nodePub !== id.edPubHex) return false
  const ownerPub = firstTag(ev.tags, TAGS.owner)
  if (!ownerPub || ownerPub !== ev.pub) return false
  const expSec = Number(firstTag(ev.tags, TAGS.expire))
  if (!Number.isInteger(expSec) || expSec * 1000 <= Date.now()) return false
  let payload: any
  try { payload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content)) } catch { return false }
  if (!payload || payload.v !== 1 || payload.ownerPub !== ev.pub) return false
  if (payload.nodePub && payload.nodePub !== nodePub) return false
  if (typeof payload.endpoint !== 'string' || !/^https:\/\//.test(payload.endpoint)) return false
  if (!payload.keys || typeof payload.keys.p256dh !== 'string' || typeof payload.keys.auth !== 'string') return false
  const expiresAt = Math.min(expSec * 1000, Number(payload.expiresAt) || 0)
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false
  const grant: PushNodeGrant = {
    ownerPub: ev.pub,
    deviceId: String(payload.deviceId || ''),
    endpoint: payload.endpoint,
    keys: { p256dh: payload.keys.p256dh, auth: payload.keys.auth },
    expiresAt,
    createdAt: Number(payload.createdAt) || Date.now(),
    sourceEventId: ev.id,
  }
  const grants = await readPushGrants()
  grants[grantKey(grant)] = grant
  await setKV(PUSH_GRANTS_KEY, grants)
  diag('PUSH_GRANT_ACCEPTED', grant.ownerPub.slice(0, 8))
  return true
}

const seenPushHintIds = new Set<string>()
const PUSH_HINT_SEEN_KEY = 'push-hint-seen-v1'
/** 离线端重启/重连时中继会回放 7 天内的提示：超时的提示绝不能补发系统通知。 */
export const PUSH_HINT_MAX_AGE_MS = 180_000
export const PUSH_HINT_CALL_MAX_AGE_MS = 60_000

async function markPushHintSeen(id: string): Promise<boolean> {
  if (!id) return true
  if (seenPushHintIds.has(id)) return false
  try {
    const stored = (await getKV<string[]>(PUSH_HINT_SEEN_KEY)) || []
    if (Array.isArray(stored) && stored.includes(id)) return false
    await setKV(PUSH_HINT_SEEN_KEY, [id, ...(Array.isArray(stored) ? stored : [])].slice(0, 300))
  } catch { /* KV 写失败时退回内存去重 */ }
  seenPushHintIds.add(id)
  if (seenPushHintIds.size > 512) { const first = seenPushHintIds.values().next().value; if (first) seenPushHintIds.delete(first) }
  return true
}

export async function handlePushHintEvent(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.PUSH_HINT) return false
  if (ev.id && seenPushHintIds.has(ev.id)) return false
  if (!(await verifyEvent(ev))) return false
  const to = firstTag(ev.tags, TAGS.recipient)
  if (!to) return false
  const type = firstTag(ev.tags, TAGS.topic) || 'dm'
  const ttl = Math.max(1, Math.min(3600, Number(firstTag(ev.tags, TAGS.expire)) || 30))
  const eventIds = ev.tags.filter(t => t[0] === TAGS.event && typeof t[1] === 'string').map(t => t[1])
  // 回放保护：旧提示只用于历史补拉（消息正文走正常事件），不触发系统通知。
  const ageMs = Date.now() - Number(ev.created_at || 0) * 1000
  const maxAge = type === 'call' ? PUSH_HINT_CALL_MAX_AGE_MS : PUSH_HINT_MAX_AGE_MS
  if (!Number.isFinite(ageMs) || ageMs > maxAge || ageMs < -120_000) return false
  if (ev.id && !(await markPushHintSeen(ev.id))) return false
  const grants = await readPushGrants()
  const active = Object.values(grants).filter(g => g.ownerPub === to && g.expiresAt > Date.now())
  if (!active.length) return false
  const bridge = (typeof window !== 'undefined'
    ? window as unknown as { nochatDesktop?: { sendWebPush?: (payload: unknown) => Promise<{ ok?: boolean; statusCode?: number }> } }
    : undefined)
  const send = bridge?.nochatDesktop?.sendWebPush
  if (typeof send !== 'function') return false
  const payload = { v: 1, type, eventIds, ttl }
  let delivered = false
  let changed = false
  for (const grant of active) {
    try {
      const res = await send.call(bridge?.nochatDesktop, { grant, payload })
      if (res && (res.statusCode === 404 || res.statusCode === 410)) { delete grants[grantKey(grant)]; changed = true }
      else if (res?.ok) delivered = true
      diag('PUSH_HINT_SEND', type, String(res?.ok ? 'ok' : (res?.statusCode || 'fail')))
    } catch { /* 单个订阅失败不影响其他设备 */ }
  }
  if (changed) await setKV(PUSH_GRANTS_KEY, grants)
  return delivered
}

export async function ensureDesktopPushNode(): Promise<boolean> {
  if (!isDesktopShellRuntime()) return false
  const bridge = (window as unknown as { nochatDesktop?: { getPushVapidPublicKey?: () => Promise<string | { ok?: boolean; publicKey?: string }> } }).nochatDesktop
  if (typeof bridge?.getPushVapidPublicKey !== 'function') return false
  let pub = ''
  try {
    const r = await bridge.getPushVapidPublicKey()
    pub = typeof r === 'string' ? r : (r?.publicKey || '')
  } catch { return false }
  if (!validVapidPublicKey(pub)) return false
  await setPushNodeVapidPublicKey(pub)
  const last = await getKV<number>(PUSH_ANNOUNCED_KEY)
  if (last && Date.now() - last < 6 * 60 * 60 * 1000) return true
  try {
    await announcePushNode('本机推送节点')
    await setKV(PUSH_ANNOUNCED_KEY, Date.now())
    diag('PUSH_NODE_ANNOUNCE_OK')
    return true
  } catch (e) { diag('PUSH_NODE_ANNOUNCE_FAIL', e instanceof Error ? e.message : String(e)); return false }
}
