// Web Push 客户端：订阅/退订可替换推送网关。
// 隐私铁律：网关只知道 pubkey、设备标识与事件类型/ID，永远拿不到消息正文、昵称、群名。
import { getKV, setKV, getIdentity, listRelays, getDeviceId } from './db'
import { buildSignedEvent } from './events'
import { EVENT_KIND, TAGS } from './types'

export interface PushGatewayInfo {
  vapid_public_key: string
  version: string
}

export interface PushSubscriptionInfo {
  endpoint: string
  keys: { p256dh: string; auth: string }
  relays: string[]
  pubkey?: string
  deviceId?: string
  vapidPublicKey?: string
  expiresAt?: number
  gateways?: string[]
  createdAt?: number
}

const GATEWAY_KEY = 'push-gateway'
const SUBSCRIPTION_KEY = 'push-subscription'
const DIAGNOSTIC_KEY = 'push-diagnostics'
const SUBSCRIPTION_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** 兼容导出：默认不再指向任何不存在的公共域名。 */
export const DEFAULT_GATEWAY = ''
export const DEFAULT_GATEWAYS: readonly string[] = []

function normalizeGateway(raw: string): string {
  const url = String(raw || '').trim().replace(/\/+$/, '')
  if (!url) return ''
  if (url.startsWith('https://')) return url
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) return url
  return ''
}

function parseGateways(raw: string | undefined): string[] {
  const out: string[] = []
  for (const part of String(raw || '').split(/[,;\n]/)) {
    const url = normalizeGateway(part)
    if (url && !out.includes(url)) out.push(url)
  }
  return out
}

/** 同源发现：部署者把网关列表放在 /.well-known/nochat-push。 */
export async function discoverGateways(): Promise<string[]> {
  try {
    if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return []
    const res = await fetch(`${location.origin}/.well-known/nochat-push`, { cache: 'no-store' })
    if (!res.ok) return []
    const data = await res.json() as { gateways?: unknown[]; url?: string }
    const candidates = [...(Array.isArray(data.gateways) ? data.gateways : []), data.url]
    return parseGateways(candidates.map(String).join('\n'))
  } catch {
    return []
  }
}

export async function getPushGateways(): Promise<string[]> {
  const configured = parseGateways(await getKV<string>(GATEWAY_KEY))
  if (configured.length) return configured
  return discoverGateways()
}

export async function getPushGateway(): Promise<string> {
  return (await getPushGateways())[0] || ''
}

export async function setPushGateway(url: string): Promise<void> {
  const list = parseGateways(url)
  await setKV(GATEWAY_KEY, list.join(','))
}

export async function isPushEnabled(): Promise<boolean> {
  const saved = await getKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY)
  if (!saved?.endpoint || (saved.expiresAt && saved.expiresAt <= Date.now())) return false
  if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') return false
  try {
    const reg = await navigator.serviceWorker.ready
    const current = await reg.pushManager.getSubscription()
    return !!current && current.endpoint === saved.endpoint
  } catch {
    return false
  }
}

export async function fetchGatewayInfo(url?: string): Promise<PushGatewayInfo | null> {
  const gw = normalizeGateway(url || await getPushGateway())
  if (!gw) return null
  try {
    const res = await fetch(`${gw}/info`)
    if (!res.ok) return null
    const data = await res.json() as { vapid_public_key?: unknown; version?: unknown }
    if (!data?.vapid_public_key) return null
    return { vapid_public_key: String(data.vapid_public_key), version: String(data.version || '1') }
  } catch { return null }
}

function b64urlToUint8(base64: string): ArrayBuffer {
  const padding = '='.repeat((4 - base64.length % 4) % 4)
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(b64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out.buffer as ArrayBuffer
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

export function pushAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator
    && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined'
}

export interface PushDiagnostics {
  available: boolean
  permission: NotificationPermission | 'unsupported'
  enabled: boolean
  gateways: string[]
  relayCount: number
  subscriptionExpiresAt?: number
  lastTest?: { ok: boolean; reason?: string; at: number }
  notes: string[]
}

export async function pushDiagnostics(): Promise<PushDiagnostics> {
  const saved = await getKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY)
  const lastTest = await getKV<{ ok: boolean; reason?: string; at: number }>(DIAGNOSTIC_KEY)
  const gateways = await getPushGateways()
  const relays = (await listRelays()).filter(r => r.enabled && /^wss:\/\//.test(r.url))
  const notes: string[] = []
  if (!pushAvailable()) notes.push('这个环境不支持 Web Push')
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') notes.push('尚未授权通知')
  if (!gateways.length) notes.push('未配置推送网关，且同源没有发现网关')
  if (!relays.length) notes.push('没有可用的加密转话站，网关无法监听事件')
  if (!saved && gateways.length) notes.push('尚未订阅推送')
  return {
    available: pushAvailable(),
    permission: notificationPermission(),
    enabled: await isPushEnabled(),
    gateways,
    relayCount: relays.length,
    subscriptionExpiresAt: saved?.expiresAt,
    lastTest,
    notes
  }
}

async function authHeaderFor(url: string, method: string, id: { edSeedHex: string; edPubHex: string }, deviceId: string): Promise<string> {
  const exp = String(Date.now() + 5 * 60 * 1000)
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, 27235,
    [[TAGS.event, url], ['method', method], ['exp', exp], ['device', deviceId]], '')
  return 'Nostr ' + btoa(JSON.stringify(ev))
}

async function registerWithGateway(gw: string, raw: { endpoint: string; keys: { p256dh: string; auth: string } }, id: { edSeedHex: string; edPubHex: string }, deviceId: string, relays: string[]): Promise<number | null> {
  try {
    const url = `${gw}/subscription/${id.edPubHex}`
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Authorization': await authHeaderFor(url, 'PUT', id, deviceId) },
      body: JSON.stringify({
        endpoint: raw.endpoint,
        keys: raw.keys,
        pubkey: id.edPubHex,
        deviceId,
        relays,
        expiresAt: Date.now() + SUBSCRIPTION_TTL_MS
      })
    })
    return res.status
  } catch {
    return null
  }
}

/** 构造零内容推送提示事件，供发送方在投递消息时随事件一起广播。 */
export async function buildPushHint(toPub: string, eventId: string, type: string, ttlSec = 30): Promise<{ id: string; pub: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string }> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const deviceId = String(await getDeviceId() || '')
  return buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.PUSH_HINT, [
    [TAGS.recipient, toPub], [TAGS.event, eventId], ['t', type], ['x', String(ttlSec)],
    ['d', deviceId], [TAGS.version, '1']
  ], '')
}

export async function subscribePush(): Promise<{ ok: boolean; reason?: string }> {
  if (!pushAvailable()) return { ok: false, reason: 'unsupported' }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return { ok: false, reason: 'permission-denied' }

  const id = await getIdentity()
  if (!id) return { ok: false, reason: 'no-identity' }
  const deviceId = await getDeviceId()
  if (!deviceId) return { ok: false, reason: 'no-device' }
  const relays = (await listRelays()).filter(r => r.enabled && /^wss:\/\//.test(r.url)).map(r => r.url)
  if (!relays.length) return { ok: false, reason: 'relays-empty' }

  const gateways = await getPushGateways()
  if (!gateways.length) return { ok: false, reason: 'gateway-unreachable' }
  let info: PushGatewayInfo | null = null
  let gateway = ''
  for (const candidate of gateways) {
    const got = await fetchGatewayInfo(candidate)
    if (got) { info = got; gateway = candidate; break }
  }
  if (!info) return { ok: false, reason: 'gateway-unreachable' }

  const reg = await navigator.serviceWorker.ready
  const existing = await reg.pushManager.getSubscription()
  if (existing) await existing.unsubscribe()
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToUint8(info.vapid_public_key) })
  const raw = sub.toJSON()
  if (!raw.endpoint || !raw.keys?.p256dh || !raw.keys?.auth) return { ok: false, reason: 'subscription-invalid' }

  let status = await registerWithGateway(gateway, raw as { endpoint: string; keys: { p256dh: string; auth: string } }, id, deviceId, relays)
  if (status === 401 || status === 404 || status === 410) {
    await sub.unsubscribe()
    const retry = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToUint8(info.vapid_public_key) })
    const retryRaw = retry.toJSON()
    status = await registerWithGateway(gateway, retryRaw as { endpoint: string; keys: { p256dh: string; auth: string } }, id, deviceId, relays)
  }
  if (status !== 200 && status !== 201 && status !== 204) return { ok: false, reason: status === null ? 'gateway-unreachable' : `gateway-${status}` }

  await setKV(SUBSCRIPTION_KEY, {
    endpoint: raw.endpoint,
    keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth },
    relays,
    pubkey: id.edPubHex,
    deviceId,
    vapidPublicKey: info.vapid_public_key,
    expiresAt: Date.now() + SUBSCRIPTION_TTL_MS,
    gateways: [gateway],
    createdAt: Date.now()
  } satisfies PushSubscriptionInfo)
  return { ok: true }
}

export async function unsubscribePush(): Promise<boolean> {
  const saved = await getKV<PushSubscriptionInfo>(SUBSCRIPTION_KEY)
  const id = await getIdentity()
  const deviceId = await getDeviceId()
  if (id && saved) {
    for (const gw of saved.gateways || []) {
      try {
        const url = `${gw}/subscription/${id.edPubHex}`
        await fetch(url, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', 'Authorization': await authHeaderFor(url, 'DELETE', id, String(deviceId || '')) },
          body: JSON.stringify({ endpoint: saved.endpoint })
        })
      } catch { /* 网关不可达也要继续本地退订 */ }
    }
  }
  try {
    const reg = await navigator.serviceWorker.ready
    const sub = await reg.pushManager.getSubscription()
    if (sub) await sub.unsubscribe()
  } catch { /* noop */ }
  await setKV(SUBSCRIPTION_KEY, undefined as unknown as PushSubscriptionInfo)
  return true
}

export async function testPushDetailed(): Promise<{ ok: boolean; reason?: string }> {
  const id = await getIdentity()
  if (!id) return { ok: false, reason: 'no-identity' }
  if (!await isPushEnabled()) return { ok: false, reason: 'not-subscribed' }
  const gw = await getPushGateway()
  if (!gw) return { ok: false, reason: 'gateway-unreachable' }
  try {
    const url = `${gw}/test`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': await authHeaderFor(url, 'POST', id, String(await getDeviceId() || '')) },
      body: JSON.stringify({ pubkey: id.edPubHex, type: 'dm', ttl: 30 })
    })
    const result = { ok: res.ok, reason: res.ok ? undefined : `gateway-${res.status}`, at: Date.now() }
    await setKV(DIAGNOSTIC_KEY, result)
    return result
  } catch {
    const result = { ok: false, reason: 'gateway-unreachable', at: Date.now() }
    await setKV(DIAGNOSTIC_KEY, result)
    return result
  }
}

/** 兼容现有 UI 的布尔返回；失败原因用 testPushDetailed()/pushDiagnostics() 获取。 */
export async function testPush(): Promise<boolean> {
  return (await testPushDetailed()).ok
}

