// P3 用户即 P2P 转话站（PoC，#1055 老板裁定：默认开启，用户可手动关闭）。
//
// 定位：第四层"救命备份"。不做公共 TURN 基础设施，不做 domain fronting。
// 硬伤（必须写进 UI）：
//  - 移动端切后台 30s-2min 连接会断；
//  - 页面关闭即下线；
//  - 打洞信令仍依赖现有中继。
//
// 本模块只做"本机自检"：loopback 建两条 PeerConnection + DataChannel，
// 验证当前网络/浏览器能否完成 ICE + 数据通道。跨设备成功率需真机群测（≥60% 才准生产化）。
import { getKV, setKV } from './db'
import { DEFAULT_STUN } from './call-turn'

const OPTIN_KEY = 'p2p-relay-optin'

export async function isP2PRelayEnabled(): Promise<boolean> {
  // #1055：未设置过时默认开启；只有用户显式关过（false）才是关。
  const saved = await getKV<boolean>(OPTIN_KEY)
  return saved !== false
}
export async function setP2PRelayEnabled(on: boolean): Promise<void> {
  await setKV(OPTIN_KEY, !!on)
}

export interface P2PRelayPoCResult {
  ok: boolean
  reason: 'ok' | 'unsupported' | 'timeout' | 'error'
  elapsedMs?: number
  detail?: string
}

/** 本机 loopback 自检：能否建立 ICE + DataChannel（不代表跨网络成功率）。 */
export async function runP2PRelayPoC(timeoutMs = 8000): Promise<P2PRelayPoCResult> {
  if (typeof RTCPeerConnection === 'undefined') return { ok: false, reason: 'unsupported' }
  const started = Date.now()
  let a: RTCPeerConnection | null = null
  let b: RTCPeerConnection | null = null
  try {
    a = new RTCPeerConnection({ iceServers: DEFAULT_STUN })
    b = new RTCPeerConnection({ iceServers: DEFAULT_STUN })
    a.onicecandidate = e => { if (e.candidate) void b!.addIceCandidate(e.candidate).catch(() => {}) }
    b.onicecandidate = e => { if (e.candidate) void a!.addIceCandidate(e.candidate).catch(() => {}) }

    const channel = a.createDataChannel('poc')
    const connected = new Promise<boolean>(resolve => {
      channel.onopen = () => resolve(true)
      b!.ondatachannel = ev => { ev.channel.onopen = () => resolve(true) }
    })

    const offer = await a.createOffer()
    await a.setLocalDescription(offer)
    await b.setRemoteDescription(offer)
    const answer = await b.createAnswer()
    await b.setLocalDescription(answer)
    await a.setRemoteDescription(answer)

    const ok = await Promise.race([
      connected,
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs))
    ])
    const elapsedMs = Date.now() - started
    return ok ? { ok: true, reason: 'ok', elapsedMs } : { ok: false, reason: 'timeout', elapsedMs, detail: '本机 DataChannel 未在时限内连通' }
  } catch (e) {
    return { ok: false, reason: 'error', elapsedMs: Date.now() - started, detail: e instanceof Error ? e.message : '未知错误' }
  } finally {
    try { a?.close() } catch { /* noop */ }
    try { b?.close() } catch { /* noop */ }
  }
}
