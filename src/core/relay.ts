// 中继客户端：连接 Nostr 风格 WebSocket 中继，发布/订阅签名事件。
// 中继只看到密文与路由标签；本客户端负责验签、解密。中继可替换、可多开、断线重连。
//
// 抗封铁律（老板原始要求）：中继是「可替换的搬运工」，不是中心。
// - 并发连接全部启用的中继，任一活着就能收发；publish 向所有在线中继广播。
// - 每条连接独立记录健康度与退避，单条抖动不拖垮其他。
// - 没有「主中继」概念：任何一条断了，其余照常工作，这就是「人人都是服务器」。
import type { WireEvent, RelayConfig, MessageStatus } from './types'
import { EVENT_KIND, TAGS, tagFilter } from './types'
import { verifyEvent } from './events'
import { defaultRelays } from './config'

type Handler = (ev: WireEvent) => void

/**
 * 发布回执状态（03 §2.6.1 四级规则 C-10）。
 * - delivered：中继回了 `["OK",id,true]` —— 已发送（**不是**已送达对方）。
 * - failed：中继回了 `["OK",id,false,msg]`，或根本没有在线中继 —— 拒收/发不出去，必须重试/提示。
 * - unconfirmed：超时内没有 `OK`（老中继不发 OK，或链路半通）—— 未确认，不得谎报成功。
 */
export type AckStatus = 'delivered' | 'failed' | 'unconfirmed'

export interface AckResult {
  /** 事件 id */
  id: string
  status: AckStatus
  /** 给出裁决的中继（unconfirmed 时为空） */
  relayUrl?: string
  /** 中继返回的说明（OK false 时是拒收原因） */
  message?: string
}

/** OK 回执等待上限：10 s 后仍无回执即「未确认」（03 §2.6.1 ③） */
export const ACK_TIMEOUT_MS = 10000

/**
 * 建连握手超时：手机弱网/链路被黑洞时 WebSocket 会一直停在 CONNECTING，
 * 浏览器既不触发 onerror 也不触发 onclose，旧实现就永远显示「连接中」且不退避。
 * 12 s 仍未 open 即主动判失败、关 socket、进入退避重连，并降级补入公共种子。
 */
export const CONNECT_TIMEOUT_MS = 12000

/** 全断超时降级时补入的「实测可达」公共种子上限（不设官方节点） */
const FALLBACK_RELAY_COUNT = 3

/** 回执 → 消息状态。未确认保持 sending（UI 显示「发送中…」），绝不写 sent。 */
export function ackToMessageStatus(ack: AckResult): MessageStatus {
  if (ack.status === 'delivered') return 'sent'
  if (ack.status === 'failed') return 'failed'
  return 'sending'
}

/** 一条待确认的发布：记录「发给了几条中继 / 已回执几条 / 最后一个拒收原因」。 */
interface PendingAck {
  resolve: (r: AckResult) => void
  timer: ReturnType<typeof setTimeout>
  /** 实际写入的中继连接数（0 = 根本没发出去） */
  sentTo: number
  /** 已收到 OK 的中继数 */
  replied: number
  /** 最近一次拒收（OK false）的原因 */
  lastError?: { url: string; message: string }
}

/** 中继帧：NOTICE 日志（内容不可信，只用于健康度/提示，不改状态） */
export interface RelayNotice {
  url: string
  message: string
  ts: number
}

/** 中继帧：CLOSED 日志（订阅被中继关掉，必须让上层知道，不静默吞） */
export interface RelayClosed {
  url: string
  subId: string
  message: string
  ts: number
}

/** 单条中继连接的健康度（给 UI 展示「部分在线」用） */
export interface RelayHealth {
  url: string
  state: 'connected' | 'connecting' | 'offline'
  lastErrorTs: number
  reconnectCount: number
  /** 最近一次失败原因（UI 如实显示「连接超时 / 连接失败」，不糊成「连接中」） */
  reason?: string
}

/** 连接状态汇总：全在线 / 部分在线 / 连接中 / 全断 */
export type RelayStatus = 'connected' | 'partial' | 'connecting' | 'offline'

// 指数退避：5s → 10s → 20s → 40s → 60s 封顶，避免抖动时反复重连刷屏
const BACKOFF_MS = [5000, 10000, 20000, 40000, 60000]

export class RelayClient {
  private sockets = new Map<string, WebSocket>()
  private handlers = new Set<Handler>()
  private myPub = ''
  private authors: string[] = []
  private relays: RelayConfig[] = []
  private since = 0
  private health = new Map<string, RelayHealth>()
  private backoff = new Map<string, number>()
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 握手计时器：每条连接一个，open/close/超时/切换时清理 */
  private connectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 超时降级补入的公共种子，避免每次失败重复追加 */
  private fallbackUrls = new Set<string>()
  private disposed = false
  /** 等待 OK 回执的发布：eventId → 待裁决 */
  private pendingAcks = new Map<string, PendingAck>()
  /** 最近一条 NOTICE（中继限流/收费等提示，不改状态） */
  lastNotice: RelayNotice | null = null
  /** 最近一条 CLOSED（订阅被关，不静默吞） */
  lastClosed: RelayClosed | null = null

  configure(myPub: string, relays: RelayConfig[], authors: string[] = []) {
    this.myPub = myPub
    this.authors = authors
    const next = relays.filter(r => r.enabled)
    const nextUrls = new Set(next.map(r => r.url))
    // 配置变更后清理被移除/禁用的地址，防止「换一个/重试」后还挂着旧 socket 和旧定时器
    for (const [url, timer] of this.reconnectTimers) {
      if (nextUrls.has(url)) continue
      clearTimeout(timer)
      this.reconnectTimers.delete(url)
    }
    for (const [url, timer] of this.connectTimers) {
      if (nextUrls.has(url)) continue
      clearTimeout(timer)
      this.connectTimers.delete(url)
    }
    for (const [url, ws] of Array.from(this.sockets)) {
      if (nextUrls.has(url)) continue
      this.sockets.delete(url)
      this.health.delete(url)
      this.backoff.delete(url)
      try { ws.close() } catch { /* ignore */ }
    }
    this.relays = next
    this.since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 7
    // 关键修复：UI 的「重新连接 / 换一个」只走 store.configureRelay()，
    // 旧实现 configure 只改名单不建连，按钮点了等于没点。配置完成即补建连。
    this.disposed = false
    for (const r of next) this.connectOne(r)
  }

  onEvent(h: Handler) { this.handlers.add(h); return () => this.handlers.delete(h) }

  connect() {
    this.disposed = false
    for (const r of this.relays) this.connectOne(r)
  }

  /** 立即重连（UI「重新连接」用）：清掉退避与等待中的定时器，立刻重建连接。 */
  reconnect() {
    this.disposed = false
    for (const r of this.relays) {
      const timer = this.reconnectTimers.get(r.url)
      if (timer) { clearTimeout(timer); this.reconnectTimers.delete(r.url) }
      this.backoff.set(r.url, 0)
      const ws = this.sockets.get(r.url)
      if (ws?.readyState === WebSocket.OPEN) continue
      if (ws) { this.sockets.delete(r.url); try { ws.close() } catch { /* ignore */ } }
      this.connectOne(r)
    }
  }

  private connectOne(r: RelayConfig) {
    if (this.disposed || this.sockets.has(r.url)) return
    // 登记健康度（首次为连接中）
    let h = this.health.get(r.url)
    if (!h) {
      h = { url: r.url, state: 'connecting', lastErrorTs: 0, reconnectCount: 0, reason: '' }
      this.health.set(r.url, h)
    } else {
      h.state = 'connecting'
      h.reason = ''
    }
    const healthRef = h
    const clearConnectTimer = () => {
      const t = this.connectTimers.get(r.url)
      if (t) { clearTimeout(t); this.connectTimers.delete(r.url) }
    }
    try {
      const ws = new WebSocket(r.url)
      let handshakeDone = false
      /** 只处理一次握手结果；open 后的 close 仍走 onclose，不再被当作握手超时。 */
      const finishHandshake = () => {
        if (handshakeDone) return false
        handshakeDone = true
        clearConnectTimer()
        return true
      }
      ws.onopen = () => {
        finishHandshake()
        if (this.sockets.get(r.url) !== ws) return // 旧 socket 迟到的回调，不能覆盖新连接
        healthRef.state = 'connected'
        healthRef.lastErrorTs = 0
        healthRef.reason = ''
        this.backoff.set(r.url, 0) // 连上后重置退避
        const filters: any[] = [
          { [tagFilter(TAGS.recipient)]: [this.myPub], since: this.since },
          { kinds: [EVENT_KIND.GROUP], since: this.since }
        ]
        if (this.authors.length) filters.push({ authors: this.authors, kinds: [EVENT_KIND.PROFILE], since: this.since })
        ws.send(JSON.stringify(['REQ', 'nochat-sub', ...filters]))
      }
      ws.onmessage = (m) => {
        try {
          const arr = JSON.parse(m.data)
          if (!Array.isArray(arr)) return
          switch (arr[0]) {
            case 'EVENT':
              if (arr[2]) this.accept(arr[2] as WireEvent)
              break
            case 'OK':
              // 03 §2.6.1：OK 是唯一的「中继收下了没有」信号，必须解析，不许忽略。
              this.handleOk(r.url, arr[1], arr[2], arr[3])
              break
            case 'NOTICE':
              // 中继公告（限流/需付费等）：内容进日志，不改状态
              this.lastNotice = { url: r.url, message: String(arr[1] ?? ''), ts: Date.now() }
              break
            case 'CLOSED':
              // 订阅被中继关闭：记录下来给上层，不静默吞
              this.lastClosed = { url: r.url, subId: String(arr[1] ?? ''), message: String(arr[2] ?? ''), ts: Date.now() }
              break
            case 'EOSE':
            default:
              // EOSE＝历史事件发完了；握手类其余帧一律忽略
              break
          }
        } catch { /* ignore malformed */ }
      }
      ws.onclose = () => {
        finishHandshake()
        if (this.sockets.get(r.url) !== ws) return // 已被超时/切换/reconnect 接替，忽略旧 socket
        this.sockets.delete(r.url)
        healthRef.state = 'offline'
        healthRef.lastErrorTs = Date.now()
        healthRef.reason = healthRef.reason || '连接失败'
        this.scheduleReconnect(r)
      }
      ws.onerror = () => {
        healthRef.lastErrorTs = Date.now()
        healthRef.reason = '连接失败'
        // 单中继失败不影响其他；onclose 或握手超时会负责重连
      }
      this.sockets.set(r.url, ws)
      // 弱网/被拦时 TCP 黑洞不会触发 onerror/onclose：主动超时判失败，不再永远「连接中」
      this.connectTimers.set(r.url, setTimeout(() => {
        if (!finishHandshake()) return
        if (ws.readyState !== WebSocket.CONNECTING) return
        healthRef.state = 'offline'
        healthRef.lastErrorTs = Date.now()
        healthRef.reason = '连接超时'
        this.sockets.delete(r.url)
        try { ws.close() } catch { /* ignore */ }
        this.scheduleReconnect(r)
        this.fallbackToPublicRelays()
      }, CONNECT_TIMEOUT_MS))
    } catch {
      healthRef.state = 'offline'
      healthRef.lastErrorTs = Date.now()
      healthRef.reason = '连接失败'
      this.scheduleReconnect(r)
    }
  }

  /** 统一退避重连入口：连不上时 5s→10s→20s→40s→60s 逐步拉长。 */
  private scheduleReconnect(r: RelayConfig) {
    if (this.disposed || !this.relays.some(x => x.url === r.url && x.enabled)) return
    if (this.reconnectTimers.has(r.url)) return
    const step = Math.min(this.backoff.get(r.url) || 0, BACKOFF_MS.length - 1)
    const delay = BACKOFF_MS[step]
    this.backoff.set(r.url, step + 1)
    const h = this.health.get(r.url)
    if (h) h.reconnectCount++
    const timer = setTimeout(() => { this.reconnectTimers.delete(r.url); this.connectOne(r) }, delay)
    this.reconnectTimers.set(r.url, timer)
  }

  /**
   * 降级：全断且握手超时时，补入少量「实测可达」的公共种子（config 里 verified 的）。
   * 不是官方节点、不是中心，只是一条兜底的搬运路线；用户自定义中继始终优先。
   */
  private fallbackToPublicRelays() {
    if (this.disposed || this.hasConnection()) return
    const candidates = defaultRelays()
      .filter(p => p.verified && !p.url.includes('.example'))
      .slice(0, FALLBACK_RELAY_COUNT)
    for (const p of candidates) {
      if (this.fallbackUrls.has(p.url) || this.relays.some(r => r.url === p.url)) continue
      this.fallbackUrls.add(p.url)
      this.relays.push({ url: p.url, enabled: true })
      this.connectOne({ url: p.url, enabled: true })
    }
  }

  /** 中继切换入口：把 oldUrl 换成 newUrl（供 UI「转话站设置」调用）。 */
  switchRelay(oldUrl: string, newUrl: string) {
    const idx = this.relays.findIndex(r => r.url === oldUrl)
    if (idx >= 0) this.relays[idx] = { ...this.relays[idx], url: newUrl }
    else this.relays.push({ url: newUrl, enabled: true })
    this.health.delete(oldUrl)
    this.backoff.delete(oldUrl)
    this.fallbackUrls.delete(oldUrl)
    const rt = this.reconnectTimers.get(oldUrl)
    if (rt) { clearTimeout(rt); this.reconnectTimers.delete(oldUrl) }
    const ct = this.connectTimers.get(oldUrl)
    if (ct) { clearTimeout(ct); this.connectTimers.delete(oldUrl) }
    const ws = this.sockets.get(oldUrl)
    if (ws) { this.sockets.delete(oldUrl); try { ws.close() } catch { /* ignore */ } }
    if (this.sockets.has(newUrl)) return
    this.connectOne({ url: newUrl, enabled: true })
  }

  /** 每条中继的健康度快照（复制，避免外部改内部状态）。 */
  getHealth(): RelayHealth[] {
    return Array.from(this.health.values()).map(h => ({
      url: h.url, state: this.wsState(h.url, h.state), lastErrorTs: h.lastErrorTs,
      reconnectCount: h.reconnectCount, reason: h.reason
    }))
  }

  private wsState(url: string, fallback: RelayHealth['state']): RelayHealth['state'] {
    const ws = this.sockets.get(url)
    if (!ws) return 'offline'
    if (ws.readyState === WebSocket.OPEN) return 'connected'
    if (ws.readyState === WebSocket.CONNECTING) return fallback === 'offline' ? 'connecting' : fallback
    return fallback
  }

  // 按标签打开一个持续订阅（如新设备等待身份交接：#claim=sessionId）。
  // 与 queryOnce 不同：不自动超时关闭，调用方用 closeSubscription 主动关。
  openTaggedSubscription(tag: string, value: string, subId: string, sinceSec: number) {
    const req = JSON.stringify(['REQ', subId, { [`#${tag}`]: [value], since: sinceSec }])
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(req)
  }

  closeSubscription(subId: string) {
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(['CLOSE', subId]))
    }
  }

  hasConnection(): boolean {
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) return true
    return false
  }

  // 给 UI 用的连接状态：全在线 / 部分在线 / 连接中 / 全部不可达
  getStatus(): RelayStatus {
    const enabled = this.relays.filter(r => r.enabled).length
    let online = 0, connecting = 0
    for (const r of this.relays) {
      const ws = this.sockets.get(r.url)
      if (ws?.readyState === WebSocket.OPEN) online++
      else if (ws?.readyState === WebSocket.CONNECTING) connecting++
    }
    if (online >= enabled && enabled > 0) return 'connected'
    if (online > 0) return 'partial'
    if (connecting > 0) return 'connecting'
    return 'offline'
  }

  /** 在线数 / 启用总数，给 UI 显示「2/4 条中继在线」。 */
  getStatusCounts(): { online: number; total: number } {
    let online = 0
    for (const r of this.relays) if (this.sockets.get(r.url)?.readyState === WebSocket.OPEN) online++
    return { online, total: this.relays.filter(r => r.enabled).length }
  }

  // 等待任一中继连上，返回是否成功（默认最多 8 秒，给国内慢网络更宽裕的时间）
  async waitForConnection(timeoutMs = 8000): Promise<boolean> {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      if (this.hasConnection()) return true
      await new Promise(r => setTimeout(r, 200))
    }
    return false
  }

  // 请求历史备份：用一个很早的 since 重新发 REQ，只取发给我的事件（含 BACKUP）。
  requestBackfill(since: number) {
    const filters: any[] = [
      { [tagFilter(TAGS.recipient)]: [this.myPub], since },
      { kinds: [EVENT_KIND.GROUP], since }
    ]
    if (this.authors.length) filters.push({ authors: this.authors, kinds: [EVENT_KIND.PROFILE], since })
    const req = JSON.stringify(['REQ', 'nochat-backfill', ...filters])
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) ws.send(req)
    }
  }

  // 按标签一次性查询（如按 NC号找声明）。订阅一小段时间拿回结果后关闭该订阅。
  queryOnce(filters: any[], subId: string, onEvent: (ev: WireEvent) => void, ttlMs = 8000): () => void {
    const req = JSON.stringify(['REQ', subId, ...filters])
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(req)
    const off = this.onEvent(ev => onEvent(ev))
    const timer = setTimeout(() => {
      for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(['CLOSE', subId]))
      off()
    }, ttlMs)
    return () => { clearTimeout(timer); off(); for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(['CLOSE', subId])) }
  }

  private async accept(ev: WireEvent) {
    if (!(await verifyEvent(ev))) return
    this.handlers.forEach(h => h(ev))
  }

  /**
   * 解析 `["OK", <eventId>, <bool>, <msg>]`（03 §2.6.1）。
   * 只有「所有发出去的中继都回执了」才裁决，避免第一条 OK 就把其它中继的拒收盖掉：
   * - 全部 true  → delivered
   * - 任一 false → failed（拒收原因带出去，不静默）
   * - 部分回执   → 继续等（超时兜底到 unconfirmed）
   */
  private handleOk(relayUrl: string, id: unknown, ok: unknown, message: unknown) {
    if (typeof id !== 'string') return
    const pending = this.pendingAcks.get(id)
    if (!pending) return // 不是我发的（或已超时裁决过）：忽略，不报错
    const accepted = ok === true
    pending.replied++
    if (!accepted) {
      pending.lastError = { url: relayUrl, message: String(message ?? '') }
      this.settleAck(id, pending, {
        id, status: 'failed', relayUrl, message: pending.lastError.message
      })
      return
    }
    if (pending.replied >= pending.sentTo) {
      this.settleAck(id, pending, { id, status: 'delivered', relayUrl, message: String(message ?? '') })
    }
  }

  /** 裁决并清理一条待确认（幂等：重复调用只生效第一次）。 */
  private settleAck(id: string, pending: PendingAck, result: AckResult) {
    if (!this.pendingAcks.delete(id)) return
    clearTimeout(pending.timer)
    pending.resolve(result)
  }

  /**
   * 发布并等待中继回执（03 §2.6.1）。**已发送 ≠ 已送达**：
   * - 没有任何在线中继 → 立即 failed（根本发不出去，别让 UI 干等 10 s）
   * - 中继回 OK false    → failed
   * - 中继回 OK true     → delivered（只代表某个中继收下了）
   * - 超时没有 OK        → unconfirmed（老中继/半通链路，状态留 sending）
   *
   * 永不 reject：调用方拿 AckResult 自行决定重试，避免未捕获的 rejection。
   */
  publishWithAck(ev: WireEvent, timeoutMs = ACK_TIMEOUT_MS): Promise<AckResult> {
    const msg = JSON.stringify(['EVENT', ev])
    let sentTo = 0
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) { ws.send(msg); sentTo++ }
    }
    if (sentTo === 0) {
      return Promise.resolve({ id: ev.id, status: 'failed', message: 'no relay online' })
    }
    return new Promise<AckResult>(resolve => {
      const timer = setTimeout(() => {
        const pending = this.pendingAcks.get(ev.id)
        if (!pending) return
        this.settleAck(ev.id, pending, {
          id: ev.id, status: 'unconfirmed',
          message: `no OK within ${timeoutMs}ms (${pending.replied}/${pending.sentTo} relays replied)`
        })
      }, timeoutMs)
      this.pendingAcks.set(ev.id, { resolve, timer, sentTo, replied: 0 })
    })
  }

  /** 正在等待回执的发布数（测试/诊断用） */
  pendingAckCount(): number {
    return this.pendingAcks.size
  }

  publish(ev: WireEvent): boolean {
    const msg = JSON.stringify(['EVENT', ev])
    let sent = false
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) { ws.send(msg); sent = true }
    }
    return sent
  }

  disconnect() {
    this.disposed = true
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer)
    this.reconnectTimers.clear()
    for (const timer of this.connectTimers.values()) clearTimeout(timer)
    this.connectTimers.clear()
    // 未决回执一律裁决为 unconfirmed：退出时不能留悬挂的 Promise
    for (const [id, pending] of this.pendingAcks) {
      this.settleAck(id, pending, { id, status: 'unconfirmed', message: 'disconnected' })
    }
    this.pendingAcks.clear()
    for (const h of this.health.values()) { h.state = 'offline'; h.reason = '已断开' }
    for (const ws of this.sockets.values()) ws.close()
    this.sockets.clear()
  }
}

export const relay = new RelayClient()
