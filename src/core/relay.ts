// 中继客户端：连接 Nostr 风格 WebSocket 中继，发布/订阅签名事件。
// 中继只看到密文与路由标签；本客户端负责验签、解密。中继可替换、可多开、断线重连。
//
// 抗封铁律（老板原始要求）：中继是「可替换的搬运工」，不是中心。
// - 并发连接全部启用的中继，任一活着就能收发；publish 向所有健康在线中继并发广播。
// - 每条连接独立记录健康度、RTT 与退避，单条抖动/拒收不拖垮其他。
// - 没有「主中继」概念：任何一条断了，其余照常工作，这就是「人人都是服务器」。
import type { WireEvent, RelayConfig, MessageStatus } from './types'
import { EVENT_KIND, TAGS, tagFilter } from './types'
import { verifyEvent } from './events'
import { defaultRelays } from './config'

type Handler = (ev: WireEvent) => void

// ---- NIP-01 线格式适配（2026-12-15 架构修复）----
// 公网 Nostr 中继只认标准事件：字段必须叫 pubkey，签名是 secp256k1 BIP340（见 crypto.ts 的签名改造）。
// 客户端内部与本地库沿用短名 pub（03 协议既定命名），只在 WebSocket 收发这一层做映射。
// 事件 id 算法两边一致：[0, pubkey, created_at, kind, tags, content] 的 sha256 —— 映射不改变校验结果。
export function toWireEvent(ev: WireEvent): Record<string, unknown> {
  return {
    id: ev.id, pubkey: ev.pub, created_at: ev.created_at, kind: ev.kind,
    tags: ev.tags, content: ev.content, sig: ev.sig
  }
}

/** 把中继送来的事件归一成内部形状：兼容 NIP-01（pubkey）与老格式/自建转话站（pub）。 */
export function fromWireEvent(raw: Record<string, unknown>): WireEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const pub: unknown = raw.pub ?? raw.pubkey
  if (typeof pub !== 'string' || !pub) return null
  const ev = { ...raw, pub } as unknown as WireEvent
  if (typeof ev.id !== 'string' || typeof ev.sig !== 'string' || !Array.isArray(ev.tags)) return null
  return ev
}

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

/** 主动延迟探测间隔：每 30 s 用轻量 REQ/CLOSE 量一次 RTT，不碰事件格式与签名。 */
export const PROBE_INTERVAL_MS = 30000
/** 单次探测等 EOSE 的上限：3 s 内没回应即视为半通/黑洞，计入失败。 */
export const PROBE_TIMEOUT_MS = 3000
/** 连续失败达到该次数即熔断，暂停向该中继发布/探测一个退避周期。 */
export const CIRCUIT_FAIL_THRESHOLD = 3
/** 发布熔断退避：10 s → 30 s → 60 s 封顶，与连接层 5/10/20 s 退避独立。 */
export const CIRCUIT_BACKOFF_MS = [10000, 30000, 60000]
/** 尚无实测 RTT 时的保守估值（ms）：已测得更快的中继自然排到前面。 */
const UNKNOWN_LATENCY_MS = 120
/** RTT 滑动窗口大小，避免一次抖动永久改变排序。 */
const MAX_LATENCY_SAMPLES = 8
/** 探测订阅前缀，避免与业务 subId 冲突。 */
const PROBE_SUB_PREFIX = 'nochat-probe-'

/** 回执 → 消息状态。未确认保持 sending（UI 显示「发送中…」），绝不写 sent。 */
export function ackToMessageStatus(ack: AckResult): MessageStatus {
  if (ack.status === 'delivered') return 'sent'
  if (ack.status === 'failed') return 'failed'
  return 'sending'
}

/** 一条待确认的发布：首个 OK true 即裁决，拒收只记录不阻塞其它中继。 */
interface PendingAck {
  resolve: (r: AckResult) => void
  timer: ReturnType<typeof setTimeout>
  /** 实际写入的中继连接数（send 抛错会减少；0 = 根本没发出去） */
  sentTo: number
  /** 已收到 OK true 的中继数（首个有效 OK 就裁决，通常最多 1） */
  replied: number
  /** 已拒收的中继去重集合，防止同一条连接重复 OK false 把计数刷满 */
  rejectedUrls: Set<string>
  /** 最近一次拒收（OK false）的原因 */
  lastError?: { url: string; message: string }
  /** 发布时刻，用于把真实 ACK RTT 喂给健康评分 */
  sentAt: number
  /** 本次实际并发发布到的中继地址，超时时统一记失败 */
  targets: string[]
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

/** 发布熔断状态：closed 正常 / open 暂停发布 / half-open 试探恢复。 */
export type RelayCircuitState = 'closed' | 'open' | 'half-open'

/** 单条中继连接的健康度（给 UI 展示「部分在线」用；新增字段均为只读快照）。 */
export interface RelayHealth {
  url: string
  state: 'connected' | 'connecting' | 'offline'
  lastErrorTs: number
  reconnectCount: number
  /** 最近一次失败原因（UI 如实显示「连接超时 / 连接失败」，不糊成「连接中」） */
  reason?: string
  /** 健康评分 0–100，越高越优先；基于 RTT、成功/失败与熔断状态滚动更新。 */
  score?: number
  /** 最近 RTT 均值（ms），来自主动 EOSE 探测或真实 ACK；未测到为 undefined。 */
  latencyMs?: number
  /** 发布熔断状态快照。 */
  circuit?: RelayCircuitState
  /** open 状态预计结束时间（Date.now() 毫秒）；其它状态为 0。 */
  circuitOpenUntil?: number
  /** 是否处于隔离冷却（open/half-open）；隔离期间不参与任何业务发布。 */
  quarantined?: boolean
  /** 隔离解除时间（Date.now() 毫秒）；closed 为 0，half-open 等待探测。 */
  quarantineUntil?: number
  /** 当前连续失败次数（供诊断；隔离后清零给恢复探测定判）。 */
  failureCount?: number
}

/** 中继运行时统计：不对外暴露引用，只通过 getHealth() 输出快照。 */
interface RelayStats {
  score: number
  latencies: number[]
  failures: number
  successes: number
  circuit: RelayCircuitState
  circuitStep: number
  openUntil: number
  probeSubId?: string
  probeAt: number
  probeTimer?: ReturnType<typeof setTimeout>
}

/** 连接状态汇总：全在线 / 部分在线 / 连接中 / 全断 */
export type RelayStatus = 'connected' | 'partial' | 'connecting' | 'offline'

// 指数退避：5s → 10s → 20s → 40s → 60s 封顶，避免抖动时反复重连刷屏
const BACKOFF_MS = [5000, 10000, 20000, 40000, 60000]

// V080-call-02 根因层：中继重放/多中继会把同一已验证事件重复投递；全局按 ev.id 有界去重（LRU 2048）。
const acceptedEventIds = new Set<string>()

export class RelayClient {
  private sockets = new Map<string, WebSocket>()
  private handlers = new Set<Handler>()
  /** queryOnce 专用原始通道：不受全局 ev.id 去重影响（重复历史查询仍需回调）。 */
  private rawHandlers = new Set<Handler>()
  private myPub = ''
  private authors: string[] = []
  /** 遇见：订阅的区域列表（kind 1061 的 a 标签） */
  private areas: string[] = []
  /** 遇见：本人的临时身份 pubkey（临时对话事件 #p 指向它） */
  private tempPub = ''
  private extraRecipients: string[] = []
  /** 我加入的群 id：只按 #g 精确订阅自己所在的群，不再拉全网群消息洪流。 */
  private groupIds: string[] = []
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
  /** 每条中继的评分/RTT/熔断运行时数据，与连接层退避彼此独立。 */
  private stats = new Map<string, RelayStats>()
  /** 全局探测定时器：只在有配置时启动，disconnect 时清理。 */
  private probeLoopTimer: ReturnType<typeof setInterval> | null = null
  /** 探测订阅序号，保证 subId 唯一。 */
  private probeSeq = 0
  /** 最近一条 NOTICE（中继限流/收费等提示，不改状态） */
  lastNotice: RelayNotice | null = null
  /** 最近一条 CLOSED（订阅被关，不静默吞） */
  lastClosed: RelayClosed | null = null
  /** 连接成功回调集合（onOpen 钩子） */
  private openHandlers = new Set<(url: string) => void>()
  /** V080-relay-01：最近一次下发的 nochat-sub 过滤器签名（签名不变不重发）。 */
  private subscriptionSig = ''

  /**
   * 连接成功钩子：任一中继 WebSocket 握手成功（readyState=OPEN）即触发，参数为中继 URL。
   * 供上层做「连上后补发订阅 / 打点 / UI 提示」等接线用；不改变现有协议行为。
   * 返回解绑函数；回调抛异常只吞掉，不影响连接层。
   */
  onOpen(cb: (url: string) => void): () => void {
    this.openHandlers.add(cb)
    return () => this.openHandlers.delete(cb)
  }

  private notifyOpen(url: string) {
    for (const cb of this.openHandlers) { try { cb(url) } catch { /* 回调异常不影响连接层 */ } }
  }

  /** 取（或初始化）一条中继的运行时统计；内部方法专用。 */
  private ensureStats(url: string): RelayStats {
    let st = this.stats.get(url)
    if (!st) {
      st = {
        score: 100, latencies: [], failures: 0, successes: 0,
        circuit: 'closed', circuitStep: 0, openUntil: 0, probeAt: 0
      }
      this.stats.set(url, st)
    }
    return st
  }

  /** RTT 滑动均值；没测到时给保守估值，让实测更快的中继优先。 */
  private latencyOf(st: RelayStats): number {
    if (!st.latencies.length) return UNKNOWN_LATENCY_MS
    let sum = 0
    for (const ms of st.latencies) sum += ms
    return sum / st.latencies.length
  }

  /**
   * 连接握手成功：只有从未隔离的才算恢复；已隔离者握手成功不解隔离，
   * 必须等冷却到期后的主动探测 EOSE 成功才放回业务发布（RELAY-14）。
   */
  private recordConnectSuccess(url: string) {
    const st = this.ensureStats(url)
    if (st.circuit !== 'closed') return
    this.recordSuccess(url)
  }

  /** 成功一次：清失败计数、闭合熔断、提升评分，并把 RTT 纳入滑动窗口。 */
  private recordSuccess(url: string, rttMs?: number) {
    const st = this.ensureStats(url)
    st.failures = 0
    st.circuit = 'closed'
    st.circuitStep = 0
    st.openUntil = 0
    st.successes++
    st.score = Math.min(100, st.score + 5)
    if (typeof rttMs === 'number' && Number.isFinite(rttMs)) {
      st.latencies.push(Math.max(0, rttMs))
      if (st.latencies.length > MAX_LATENCY_SAMPLES) st.latencies.shift()
    }
  }

  /** 失败一次：扣分；连续失败到阈值即熔断退避，避免坏中继反复拖慢发布。 */
  private recordFailure(url: string) {
    const st = this.ensureStats(url)
    st.failures++
    st.score = Math.max(0, st.score - 25)
    // 半开阶段只允许探测，不允许业务发布；一次探测失败就立刻重新隔离，
    // 不能等再累加 3 次，否则坏转话站会在半开状态被反复“试探发布”。
    if (st.circuit === 'half-open') {
      this.openCircuit(st)
      st.failures = 0
      return
    }
    if (st.failures >= CIRCUIT_FAIL_THRESHOLD) {
      this.openCircuit(st)
      st.failures = 0 // 交给半开探测重新判定，避免一直累加到永久熔断
    }
  }

  /** 进入隔离：熔断退避 10s→30s→60s，期间选路完全跳过。 */
  private openCircuit(st: RelayStats) {
    st.circuit = 'open'
    const delay = CIRCUIT_BACKOFF_MS[Math.min(st.circuitStep, CIRCUIT_BACKOFF_MS.length - 1)]
    st.circuitStep = Math.min(st.circuitStep + 1, CIRCUIT_BACKOFF_MS.length - 1)
    st.openUntil = Date.now() + delay
  }

  /** open 到期自动转 half-open，允许一次探测/发布来试探恢复。 */
  private refreshCircuit(url: string): RelayStats {
    const st = this.ensureStats(url)
    if (st.circuit === 'open' && Date.now() >= st.openUntil) {
      st.circuit = 'half-open'
      st.openUntil = 0
    }
    return st
  }

  /** 清掉一条中继的探测帧与超时计时器。 */
  private clearProbe(url: string, st?: RelayStats) {
    const stat = st || this.stats.get(url)
    if (!stat) return
    if (stat.probeTimer) { clearTimeout(stat.probeTimer); stat.probeTimer = undefined }
    stat.probeSubId = undefined
    stat.probeAt = 0
  }

  /** 启动/停止轻量探测循环；不建新连接，只在已 OPEN 的 socket 上发 REQ。 */
  private startProbeLoop() {
    if (this.disposed || this.probeLoopTimer) return
    this.probeLoopTimer = setInterval(() => this.probeAll(), PROBE_INTERVAL_MS)
  }

  private stopProbeLoop() {
    if (!this.probeLoopTimer) return
    clearInterval(this.probeLoopTimer as any)
    this.probeLoopTimer = null
  }

  /** 对所有健康在线中继并发发一次探测；熔断中的到点会先转 half-open。 */
  private probeAll() {
    if (this.disposed) return
    for (const [url, ws] of this.sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue
      const st = this.refreshCircuit(url)
      if (st.circuit === 'open') continue
      if (st.probeSubId) continue // 上一条探测还没回，不叠加
      const subId = `${PROBE_SUB_PREFIX}${++this.probeSeq}`
      st.probeSubId = subId
      st.probeAt = Date.now()
      try {
        // 只请求 0 条事件，等 EOSE 作为 RTT 信号；不改 Nostr 事件格式/签名/加密。
        ws.send(JSON.stringify(['REQ', subId, { limit: 0, since: Math.floor(Date.now() / 1000) }]))
      } catch {
        this.clearProbe(url, st)
        this.recordFailure(url)
        continue
      }
      st.probeTimer = setTimeout(() => {
        if (st.probeSubId !== subId) return
        // 即使 socket 已被替换，也要释放 subId，否则新连接永远探测不了。
        if (this.sockets.get(url) !== ws) { this.clearProbe(url, st); return }
        this.clearProbe(url, st)
        this.recordFailure(url)
      }, PROBE_TIMEOUT_MS)
    }
  }

  /** EOSE 对应探测订阅：算 RTT、成功恢复、闭合探测 REQ。 */
  private handleProbeEose(url: string, subId: unknown) {
    if (typeof subId !== 'string') return
    const st = this.stats.get(url)
    if (!st || st.probeSubId !== subId) return
    const rtt = Math.max(0, Date.now() - st.probeAt)
    this.clearProbe(url, st)
    this.recordSuccess(url, rtt)
    const ws = this.sockets.get(url)
    if (ws?.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(['CLOSE', subId])) } catch { /* ignore */ }
    }
  }

  /**
   * 发布目标：只选 closed（未隔离）且在线者，按「RTT + 健康罚分」升序并发发送。
   * open/half-open 一律不参与业务发布：隔离必须有明确冷却，恢复必须等主动探测
   * 成功（half-open → closed）后再放回；全部隔离时宁可立即失败，也不反复重试坏站。
   */
  private selectTargets(): { url: string; ws: WebSocket }[] {
    const pool = Array.from(this.sockets)
      .filter(([, ws]) => ws.readyState === WebSocket.OPEN)
      .map(([url, ws]) => ({ url, ws, st: this.refreshCircuit(url) }))
      .filter(x => x.st.circuit === 'closed')
    pool.sort((a, b) => {
      const costA = this.latencyOf(a.st) + (100 - a.st.score) * 0.5
      const costB = this.latencyOf(b.st) + (100 - b.st.score) * 0.5
      if (costA !== costB) return costA - costB
      return b.st.score - a.st.score
    })
    return pool.map(({ url, ws }) => ({ url, ws }))
  }

  configure(myPub: string, relays: RelayConfig[], authors: string[] = [], areas: string[] = [], extraRecipients: string[] = [], groupIds: string[] = []) {
    this.myPub = myPub
    this.authors = authors
    this.areas = areas.filter(Boolean)
    this.extraRecipients = extraRecipients.filter(x => x && x !== myPub)
    this.groupIds = groupIds.filter(Boolean)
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
      this.clearProbe(url)
      this.stats.delete(url)
      try { ws.close() } catch { /* ignore */ }
    }
    this.relays = next
    // since 只在首次确定，后续 configure 不再重算（否则跨秒即触发全中继重放/重发 REQ）。
    if (!this.since) this.since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 7
    this.bindWakeListeners()
    this.refreshSubscriptionsIfChanged()
    // 关键修复：UI 的「重新连接 / 换一个」只走 store.configureRelay()，
    // 旧实现 configure 只改名单不建连，按钮点了等于没点。配置完成即补建连。
    this.disposed = false
    for (const r of next) this.connectOne(r)
    this.startProbeLoop()
  }

  /** 事件发布旁路：终端转话站把本机发布的签名密文事件同步转发给已连上的其他终端（零解密）。 */
  private publishHooks = new Set<(ev: WireEvent) => void>()
  onPublish(cb: (ev: WireEvent) => void) { this.publishHooks.add(cb); return () => { this.publishHooks.delete(cb) } }
  private notifyPublishers(ev: WireEvent) { for (const cb of this.publishHooks) { try { cb(ev) } catch { /* 旁路异常不影响发布 */ } } }
  onEvent(h: Handler) { this.handlers.add(h); return () => this.handlers.delete(h) }

  /** P2P 终端转话站收到并验签的事件：记入同一去重表后分发给所有已注册处理器（呼叫/备份/应用都能收到）。 */
  injectEvent(ev: WireEvent): void {
    if (ev?.id) {
      acceptedEventIds.add(ev.id)
      if (acceptedEventIds.size > 2048) { const first = acceptedEventIds.values().next().value; if (first) acceptedEventIds.delete(first) }
    }
    for (const h of this.handlers) {
      try {
        const r = h(ev) as unknown as { catch?: (fn: () => void) => void } | void
        if (r && typeof r.catch === "function") r.catch(() => {})
      } catch { /* 单个处理器异常不影响其他 */ }
    }
  }

  connect() {
    this.disposed = false
    for (const r of this.relays) this.connectOne(r)
    this.startProbeLoop()
  }

  /** 立即重连（UI「重新连接」用）：清掉退避与等待中的定时器，立刻重建连接。 */
  reconnect() {
    this.disposed = false
    this.bindWakeListeners()
    // P3：显式重连时刷新 7 天窗口（since 不进签名，不触发订阅变更判断）。
    this.since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 7
    for (const r of this.relays) {
      const timer = this.reconnectTimers.get(r.url)
      if (timer) { clearTimeout(timer); this.reconnectTimers.delete(r.url) }
      this.backoff.set(r.url, 0)
      const ws = this.sockets.get(r.url)
      if (ws?.readyState === WebSocket.OPEN) {
        // 已开着的 socket 也必须重发订阅：手机切后台再回前台时，中继可能已丢掉旧订阅，
        // 只保留 socket 会停在「在线但收不到任何消息」的假在线状态。
        try {
          ws.send(JSON.stringify(['CLOSE', 'nochat-sub']))
          const filters = this.buildSubFilters()
          ws.send(JSON.stringify(['REQ', 'nochat-sub', ...filters]))
          this.subscriptionSig = this.subSignature(filters)
        } catch { /* 单条发送失败不影响其它连接 */ }
        continue
      }
      if (ws) { this.sockets.delete(r.url); try { ws.close() } catch { /* ignore */ } }
      this.connectOne(r)
    }
  }

  /** 前后台切换 / 网络恢复时唤醒：重发订阅并补连断线中继（不重建仍健康的 socket）。 */
  wake() {
    if (this.disposed) return
    this.reconnect()
  }

  private listenersBound = false
  private onVisibilityWake = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') this.wake()
  }
  private onOnlineWake = () => { this.wake() }
  /** 只绑定一次：页面回到前台或网络恢复时主动重订阅，避免「看起来在线实际收不到」。 */
  private bindWakeListeners() {
    if (this.listenersBound || typeof document === 'undefined') return
    this.listenersBound = true
    try {
      document.addEventListener('visibilitychange', this.onVisibilityWake)
      if (typeof window !== 'undefined') window.addEventListener('online', this.onOnlineWake)
    } catch { /* 非浏览器环境忽略 */ }
  }

  /** V080-relay-01：统一构建 nochat-sub 过滤器；configure 与 onopen 共享同一口径。 */
  private buildSubFilters(): any[] {
    // 空 pubkey 绝不能进 #p 过滤器：新设备登录页本机还没有身份，发 {"#p":[""]}
    // 会被中继判为无效过滤条件，导致登录码订阅永远收不到交接事件。
    const recipients = [this.myPub, ...this.extraRecipients].filter(Boolean)
    const filters: any[] = []
    if (recipients.length) filters.push({ [tagFilter(TAGS.recipient)]: recipients, since: this.since })
    // 群消息按 #g 精确订阅自己所在的群；群控制事件都带接收者 p 标签，已由上面的 #p 订阅覆盖。
    // 旧实现按 kinds 拉全网所有群消息，洪流会拖慢首屏并触发中继限流。
    if (this.groupIds.length) filters.push({ [tagFilter(TAGS.group)]: this.groupIds, kinds: [EVENT_KIND.GROUP], since: this.since })
    if (this.authors.length) {
      filters.push({ authors: this.authors, kinds: [EVENT_KIND.PROFILE], since: 0 })
      // 终端转话站：只看最近 10 分钟内的在线公告，避免重放旧公告反复拨号。
      filters.push({ authors: this.authors, kinds: [EVENT_KIND.TERMINAL_RELAY_ANNOUNCE], since: Math.floor(Date.now() / 1000) - 600 })
    }
    if (this.areas.length) filters.push({
      kinds: [EVENT_KIND.AREA_CARD, EVENT_KIND.AREA_REVOKE],
      [tagFilter(TAGS.audience)]: this.areas, since: this.since
    })
    return filters
  }

  /** 订阅签名剔除 since：时间窗不是语义变化，跨秒不得触发重发 REQ。 */
  private subSignature(filters: any[]): string {
    return JSON.stringify(filters.map(f => ({ ...f, since: 0 })))
  }

  /** 过滤器变化时对已开 socket 重发订阅（同 subId，不新建 socket、不重复 REQ 未变签名）。 */
  private refreshSubscriptionsIfChanged() {
    const filters = this.buildSubFilters()
    const sig = this.subSignature(filters)
    if (sig === this.subscriptionSig) return
    let sent = false
    for (const ws of this.sockets.values()) {
      if (ws.readyState !== WebSocket.OPEN) continue
      try {
        ws.send(JSON.stringify(['CLOSE', 'nochat-sub']))
        ws.send(JSON.stringify(['REQ', 'nochat-sub', ...filters]))
        sent = true
      } catch { /* 单条发送失败不影响其它 */ }
    }
    if (sent) this.subscriptionSig = sig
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
      let opened = false
      let socketFailureRecorded = false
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
        opened = true
        this.recordConnectSuccess(r.url) // 未隔离直接恢复；已隔离等探测 EOSE 再放回
        this.notifyOpen(r.url)
        const filters = this.buildSubFilters()
        this.subscriptionSig = this.subSignature(filters)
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
              // 历史事件发完 / 探测订阅就绪：只认本客户端发出的 probe subId。
              this.handleProbeEose(r.url, arr[1])
              break
            default:
              // 握手类其余帧一律忽略
              break
          }
        } catch { /* ignore malformed */ }
      }
      ws.onclose = () => {
        finishHandshake()
        if (this.sockets.get(r.url) !== ws) return // 已被超时/切换/reconnect 接替，忽略旧 socket
        this.sockets.delete(r.url)
        this.clearProbe(r.url)
        if (!opened && !socketFailureRecorded) { socketFailureRecorded = true; this.recordFailure(r.url) }
        healthRef.state = 'offline'
        healthRef.lastErrorTs = Date.now()
        healthRef.reason = healthRef.reason || '连接失败'
        this.scheduleReconnect(r)
      }
      ws.onerror = () => {
        healthRef.lastErrorTs = Date.now()
        healthRef.reason = '连接失败'
        if (!socketFailureRecorded) { socketFailureRecorded = true; this.recordFailure(r.url) }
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
        this.clearProbe(r.url)
        if (!socketFailureRecorded) { socketFailureRecorded = true; this.recordFailure(r.url) }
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
    this.clearProbe(oldUrl)
    this.stats.delete(oldUrl)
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
    return Array.from(this.health.values()).map(h => {
      const st = this.refreshCircuit(h.url)
      return {
        url: h.url, state: this.wsState(h.url, h.state), lastErrorTs: h.lastErrorTs,
        reconnectCount: h.reconnectCount, reason: h.reason,
        score: st.score,
        latencyMs: st.latencies.length ? this.latencyOf(st) : undefined,
        circuit: st.circuit,
        circuitOpenUntil: st.openUntil,
        quarantined: st.circuit !== 'closed',
        quarantineUntil: st.circuit === 'closed' ? 0 : st.openUntil,
        failureCount: st.failures
      }
    })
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
  /** 按事件类型订阅（NIP-01 必索引 kinds）：交接等事件在 #p 不被中继索引时的兜底通道。 */
  openKindSubscription(kinds: number[], subId: string, sinceSec: number) {
    const req = JSON.stringify(['REQ', subId, { kinds, since: sinceSec }])
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(req)
  }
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
  requestBackfill(since: number, opts?: { kinds?: number[]; limit?: number }) {
    const recipients = [this.myPub].filter(Boolean)
    const filters: any[] = []
    if (opts?.kinds) {
      // 定向补拉（如只取 BACKUP）：必须带 limit，避免把历史 SELF_SYNC 快照全量灌回来
      const f: any = { kinds: opts.kinds, since }
      if (recipients.length) f[tagFilter(TAGS.recipient)] = recipients
      if (opts.limit) f.limit = opts.limit
      filters.push(f)
    } else {
      if (recipients.length) filters.push({ [tagFilter(TAGS.recipient)]: recipients, since, limit: 250 })
      if (this.groupIds.length) filters.push({ [tagFilter(TAGS.group)]: this.groupIds, kinds: [EVENT_KIND.GROUP], since, limit: 150 })
      if (this.authors.length) filters.push({ authors: this.authors, kinds: [EVENT_KIND.PROFILE], since: 0, limit: 300 })
    }
    const req = JSON.stringify(['REQ', 'nochat-backfill', ...filters])
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) ws.send(req)
    }
  }

  /** 前台轻量补拉：只取最近窗口发给本号/授权节点的消息、通话信令与群消息，5 秒级兜底。 */
  requestRecentBackfill(since: number) {
    const recipients = [this.myPub, ...this.extraRecipients].filter(Boolean)
    const filters: any[] = []
    if (recipients.length) filters.push({ [tagFilter(TAGS.recipient)]: recipients, since, limit: 200 })
    if (this.groupIds.length) filters.push({ [tagFilter(TAGS.group)]: this.groupIds, kinds: [EVENT_KIND.GROUP], since, limit: 100 })
    const req = JSON.stringify(['REQ', 'nochat-recent', ...filters])
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) { try { ws.send(req) } catch { /* ignore */ } }
    }
  }

  /** 定向拉取一组 pubkey 的最新资料（头像/昵称/xpub），用于联系人/群成员/通话前补齐。 */
  requestProfiles(authors: string[]) {
    const list = Array.from(new Set(authors.filter(Boolean)))
    if (!list.length) return
    const req = JSON.stringify(['REQ', 'nochat-profiles', { authors: list, kinds: [EVENT_KIND.PROFILE], since: 0, limit: 300 }])
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) { try { ws.send(req) } catch { /* ignore */ } }
    }
  }

  // 按标签一次性查询（如按 NC号找声明）。订阅一小段时间拿回结果后关闭该订阅。
  queryOnce(filters: any[], subId: string, onEvent: (ev: WireEvent) => void, ttlMs = 8000): () => void {
    const req = JSON.stringify(['REQ', subId, ...filters])
    for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(req)
    this.rawHandlers.add(onEvent)
    const off = () => { this.rawHandlers.delete(onEvent) }
    const timer = setTimeout(() => {
      for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(['CLOSE', subId]))
      off()
    }, ttlMs)
    return () => { clearTimeout(timer); off(); for (const ws of this.sockets.values()) if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(['CLOSE', subId])) }
  }

  private async accept(ev: WireEvent) {
    // 线上是 NIP-01 形状（`pubkey`），客户端内部统一用 `pub`（历史命名）。这里做一次归一。
    const norm = fromWireEvent(ev as unknown as Record<string, unknown>)
    if (!norm) return
    if (!(await verifyEvent(norm))) return
    let duplicate = false
    if (norm.id) {
      if (acceptedEventIds.has(norm.id)) duplicate = true
      else {
        acceptedEventIds.add(norm.id)
        if (acceptedEventIds.size > 2048) { const first = acceptedEventIds.values().next().value; if (first) acceptedEventIds.delete(first) }
      }
    }
    // 常驻订阅：dup 不再投递；queryOnce 原始查询：即便事件曾实时收过也照常回调（V080-relay-02）
    if (!duplicate) this.handlers.forEach(h => h(norm))
    this.rawHandlers.forEach(h => h(norm))
  }

  /**
   * 解析 `["OK", <eventId>, <bool>, <msg>]`（03 §2.6.1）。
   * P0 规则：发布并发、首个 OK true 即 delivered；OK false 只记录并扣分，
   * 不阻塞其它中继；只有所有发布目标都拒收才立即 failed，否则超时兜底 unconfirmed。
   */
  private handleOk(relayUrl: string, id: unknown, ok: unknown, message: unknown) {
    if (typeof id !== 'string') return
    const pending = this.pendingAcks.get(id)
    if (!pending) return // 不是我发的（或已裁决过）：忽略，不报错
    if (ok === true) {
      pending.replied++
      const rtt = Math.max(0, Date.now() - pending.sentAt)
      this.recordSuccess(relayUrl, rtt) // 真实 ACK RTT 也喂给健康评分
      this.settleAck(id, pending, { id, status: 'delivered', relayUrl, message: String(message ?? '') })
      return
    }
    if (!pending.rejectedUrls.has(relayUrl)) {
      pending.rejectedUrls.add(relayUrl)
      pending.lastError = { url: relayUrl, message: String(message ?? '') }
      this.recordFailure(relayUrl) // 拒收算一次坏中继，连续多次触发熔断
    }
    if (pending.rejectedUrls.size >= pending.sentTo) {
      this.settleAck(id, pending, {
        id, status: 'failed', relayUrl, message: pending.lastError?.message ?? 'rejected by all relays'
      })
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
   * - 首个 OK true     → delivered（只代表某个中继收下了，就近最快者胜出）
   * - 全部 OK false    → failed（拒收原因带出去）
   * - 超时没有有效 OK  → unconfirmed（老中继/半通链路，状态留 sending）
   *
   * 目标按 RTT/健康分排序后并发写入；单个 send 抛错或拒收不阻塞其它中继。
   * 永不 reject：调用方拿 AckResult 自行决定重试，避免未捕获的 rejection。
   */
  publishWithAck(ev: WireEvent, timeoutMs = ACK_TIMEOUT_MS): Promise<AckResult> {
    this.notifyPublishers(ev)
    const targets = this.selectTargets()
    if (!targets.length) {
      const message = this.hasConnection() ? 'all relays quarantined' : 'no relay online'
      return Promise.resolve({ id: ev.id, status: 'failed', message })
    }
    const msg = JSON.stringify(['EVENT', toWireEvent(ev)])
    const sentToTargets = targets.map(x => x.url)
    return new Promise<AckResult>(resolve => {
      const timer = setTimeout(() => {
        const pending = this.pendingAcks.get(ev.id)
        if (!pending) return
        for (const url of pending.targets) this.recordFailure(url) // 超时＝所有目标都没给出有效 OK
        this.settleAck(ev.id, pending, {
          id: ev.id, status: 'unconfirmed',
          message: `no OK within ${timeoutMs}ms (${pending.rejectedUrls.size} rejected/${pending.sentTo} sent)`
        })
      }, timeoutMs)
      // 先登记再发送，连同步回调 OK 的 mock 中继也不会丢回执。
      const pending: PendingAck = {
        resolve, timer, sentTo: sentToTargets.length, replied: 0,
        rejectedUrls: new Set<string>(), sentAt: Date.now(), targets: sentToTargets
      }
      this.pendingAcks.set(ev.id, pending)
      for (const { url, ws } of targets) {
        try { ws.send(msg) } catch {
          pending.sentTo--
          this.recordFailure(url)
        }
      }
      if (pending.sentTo <= 0) {
        this.settleAck(ev.id, pending, { id: ev.id, status: 'failed', message: 'send failed on all relays' })
      }
    })
  }

  /** 对外通用：关键事件（资料/推送节点公告/授权）等 OK，失败重试同一事件 ID。 */
  publishReliably(ev: WireEvent, attempts = 3, timeoutMs = 900): Promise<boolean> {
    return (async () => {
      for (let i = 0; i < attempts; i++) {
        try {
          const ack = await this.publishWithAck(ev, timeoutMs)
          if (ack && (ack.status === 'delivered' || ack.status === 'unconfirmed')) return true
        } catch { /* 下一轮 */ }
        if (this.sockets.size === 0 && this.publish(ev)) return true
        if (i < attempts - 1) await new Promise(r => setTimeout(r, 180 * (i + 1)))
      }
      return false
    })()
  }

  /** 正在等待回执的发布数（测试/诊断用） */
  pendingAckCount(): number {
    return this.pendingAcks.size
  }

  publish(ev: WireEvent): boolean {
    this.notifyPublishers(ev)
    const msg = JSON.stringify(['EVENT', toWireEvent(ev)])
    let sent = false
    for (const { url, ws } of this.selectTargets()) {
      try { ws.send(msg); sent = true } catch { this.recordFailure(url) }
    }
    return sent
  }

  disconnect() {
    this.disposed = true
    if (this.listenersBound) {
      this.listenersBound = false
      try {
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibilityWake)
        if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnlineWake)
      } catch { /* ignore */ }
    }
    this.stopProbeLoop()
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer)
    this.reconnectTimers.clear()
    for (const timer of this.connectTimers.values()) clearTimeout(timer)
    this.connectTimers.clear()
    for (const url of this.stats.keys()) this.clearProbe(url)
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






