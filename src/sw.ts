// NoChat Service Worker（injectManifest 模式）
//
// 职责：
// 1. precache（Vite PWA 注入清单）
// 2. Web Push（RFC 8030）：网关推送到达 → 解析零内容 payload → 显示通知
// 3. notificationclick：聚焦/打开 PWA → 路由到对应页面 → postMessage 通知页面
//
// 隐私铁律：推送 payload 只有类型和事件 id，不含任何明文——锁屏零泄露。
/// <reference lib="webworker" />
import { precacheAndRoute, createHandlerBoundToURL, cleanupOutdatedCaches } from 'workbox-precaching'
import { registerRoute, NavigationRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { CacheableResponsePlugin } from 'workbox-cacheable-response'

declare const self: ServiceWorkerGlobalScope

// ---------- 新版本立即接管（2026-12-14 实测修复） ----------
// injectManifest 模式下，vite-plugin-pwa **不会**替我们注入 skipWaiting/clientsClaim，
// 只靠 vite.config 里的 registerType:'autoUpdate' 是无效的：
// 新 SW 装好后一直停在 waiting，旧 SW 继续用旧 precache 供页面，
// 结果老用户永远看到旧版本（实测线上 /v、/meet 在老缓存里根本不存在，直接跳回 /pc）。
// 铁律：这三句不许删，删了就等于关掉自动更新。
self.skipWaiting()
cleanupOutdatedCaches()
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

// Vite PWA 注入的 precache 清单
precacheAndRoute(self.__WB_MANIFEST)

// SPA 导航：已装 PWA 冷启动必须零等待。
// 首屏壳与 index.html 已由新 SW 预缓存；直接返回缓存，后台再检查 sw.js 更新。
// 新版本激活后页面会自动静默刷新，因此缓存导航不会把用户留在旧包。
const fallbackIndex = createHandlerBoundToURL('index.html')
// 已装 PWA 冷启动：先取网络版 index.html（短超时），避免旧缓存 index 指向已下线的旧 JS；
// 离线或弱网立即回退预缓存首屏壳。绝不无限等待网络。
const NAV_NETWORK_TIMEOUT_MS = 800
const instantNavigation = async ({ request, event }: any) => {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => {
      try { controller?.abort() } catch { /* noop */ }
      resolve(null)
    }, NAV_NETWORK_TIMEOUT_MS)
  })
  const network = fetch(request, { cache: 'no-store', signal: controller?.signal as AbortSignal | undefined })
    .then(res => (res && res.ok ? res : null))
    .catch(() => null)
  try {
    const res = await Promise.race([network, timeout])
    if (res) return res
  } finally {
    if (timer) clearTimeout(timer)
  }
  return fallbackIndex({ event } as never)
}
registerRoute(new NavigationRoute(instantNavigation))

// 业务 chunk 不进预缓存，首次访问后由运行时缓存补齐；之后离线也能打开已访问页面。
registerRoute(
  ({ request, sameOrigin }) => sameOrigin && ['script', 'style', 'image', 'font'].includes(request.destination),
  new CacheFirst({
    cacheName: 'nochat-runtime',
    plugins: [new CacheableResponsePlugin({ statuses: [0, 200] })]
  })
)

// ---------- 推送 payload 结构（网关发出） ----------
interface PushPayload {
  v: 1
  type: 'dm' | 'friend-request' | 'friend-accept' | 'intro' | 'hello' | 'meet-msg' | 'call' | 'missed-call' | 'test'
  eventIds?: string[]
  ttl?: number
}

// 通知文案：按类型生成（不含消息正文）
function notifyText(p: PushPayload): { title: string; body: string } {
  switch (p.type) {
    case 'call':
      return { title: 'NoChat', body: '你有一条 NoChat 通话邀请' }
    case 'missed-call':
      return { title: 'NoChat', body: '你有一个未接来电' }
    case 'friend-request':
      return { title: 'NoChat', body: '有人想加你为好友' }
    case 'friend-accept':
      return { title: 'NoChat', body: '已添加为好友' }
    case 'intro':
      return { title: 'NoChat', body: '有人给你介绍了一位朋友' }
    case 'hello':
    case 'meet-msg':
      return { title: 'NoChat', body: '遇见里有一条新消息' }
    default:
      return { title: 'NoChat', body: '你有一条新消息' }
  }
}

// 通知点击后的路由
function notifyRoute(p: PushPayload): string {
  switch (p.type) {
    case 'friend-request': return '#/requests'
    case 'friend-accept': return '#/messages'
    case 'intro': return '#/requests?tab=intros'
    case 'hello': return '#/meet/hellos'
    case 'meet-msg': return '#/meet/hellos'
    case 'call': return '#/messages' // 来电由 postMessage 处理，不直接跳通话页
    default: return '#/messages'
  }
}

// ---------- push 事件 ----------
self.addEventListener('push', (event: PushEvent) => {
  let payload: PushPayload | null = null
  try {
    payload = event.data ? event.data.json() : null
  } catch {
    payload = { v: 1, type: 'dm' }
  }
  if (!payload || payload.v !== 1) return

  const { title, body } = notifyText(payload)
  const options: NotificationOptions = {
    body,
    // 2026-12-15 logo 瘦身：通知图标/角标改用 192 PNG（47KB），不再为一条通知拉 179KB/167KB 大图
    icon: './nc-round-192.png',
    badge: './nc-round-192.png',
    tag: 'nochat-' + payload.type + '-' + (payload.eventIds || []).join(','), // 同一事件只弹一条
    requireInteraction: payload.type === 'call' && (payload.ttl ?? 30) <= 30, // 来电高优先级且 30 秒后自动作废
    data: { type: payload.type, eventIds: payload.eventIds || [], route: notifyRoute(payload) }
  }

  // 安卓 Chrome：通知栏直接放「接听/挂断」按钮
  if (payload.type === 'call' && 'actions' in Notification.prototype) {
    ;(options as any).actions = [
      { action: 'accept', title: '接听' },
      { action: 'reject', title: '挂断' }
    ]
  }

  event.waitUntil(
    self.registration.showNotification(title, options).then(() => {
      // 来电：同时存进 SW 端暂存箱（IndexedDB），页面打开时读取
      if (payload!.type === 'call' && payload!.eventIds?.length) {
        return savePendingCall(payload!)
      }
    })
  )
})

// ---------- notificationclick ----------
self.addEventListener('notificationclick', (event: NotificationEvent) => {
  const data = event.notification.data || {}
  event.notification.close()

  if (event.action === 'reject') {
    // 用户在通知栏直接挂断
    event.waitUntil(closePendingCall())
    return
  }

  // accept 或点击通知本体：打开/聚焦 PWA
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      let client: Client | null = all[0] || null
      if (client && 'focus' in client) {
        await (client as WindowClient).focus()
      } else {
        client = await self.clients.openWindow('./')
      }
      if (client) {
        client.postMessage({
          type: 'nochat:push',
          pushType: data.type || 'dm',
          eventIds: data.eventIds || [],
          action: event.action === 'accept' ? 'accept' : 'click'
        })
      }
    })()
  )
})

// ---------- 来电暂存箱（SW 端 IndexedDB，独立于 App 的库） ----------
const DB_NAME = 'nochat-sw'
const STORE = 'pending-calls'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function savePendingCall(p: PushPayload): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put({
      type: 'call',
      eventIds: p.eventIds || [],
      ttl: p.ttl || 30,
      ts: Date.now()
    }, 'pending-call')
  } catch { /* 存不了就跳过 */ }
}

async function closePendingCall(): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete('pending-call')
  } catch { /* noop */ }
}

// ---------- 消息通道：页面查询来电暂存 ----------
self.addEventListener('message', (event: ExtendableMessageEvent) => {
  // 静默更新：页面检测到 waiting worker 后请求接管；SW 顶层已 skipWaiting，这里兜底。
  if (event.data?.type === 'nochat:skip-waiting') {
    event.waitUntil(self.skipWaiting())
    return
  }
  if (event.data === 'nochat:sw-check-pending-call') {
    event.waitUntil(
      (async () => {
        try {
          const db = await openDb()
          const tx = db.transaction(STORE, 'readonly')
          const req = tx.objectStore(STORE).get('pending-call')
          req.onsuccess = () => {
            const val = req.result
            if (val && Date.now() - val.ts < 30 * 1000) {
              ;(event.source as Client)?.postMessage({ type: 'nochat:pending-call', call: val })
            } else if (val) {
              // 过期了，清掉
              const tx2 = db.transaction(STORE, 'readwrite')
              tx2.objectStore(STORE).delete('pending-call')
            }
          }
        } catch { /* noop */ }
      })()
    )
  }
})



