// P3 用户即 P2P 转话站（老板 2026-12-19 裁决：聊天自由服务的基础义务，强制默认开启，用户不可关闭）。
//
// 定位：第四层"救命备份"。不做公共 TURN 基础设施，不做 domain fronting。
// 硬伤（必须写进 UI）：
//  - 移动端切后台 30s-2min 连接会断；
//  - 页面关闭即下线；
//  - 打洞信令仍依赖现有中继。
//
// 本模块只做"本机自检"：loopback 建两条 PeerConnection + DataChannel，
// 验证当前网络/浏览器能否完成 ICE + 数据通道。跨设备成功率需真机群测（≥60% 才准生产化）。
import { DEFAULT_STUN } from './call-turn'

/**
 * 用户互助转话站属于“我为人人，人人为我”的核心机制：
 * 在线设备既是接收点，也是分发点和转话点。任何历史关闭值都不再生效。
 */
export async function isP2PRelayEnabled(): Promise<boolean> {
  return true
}
/** 兼容旧调用；开关已隐藏，写入不再改变强制开启状态。 */
export async function setP2PRelayEnabled(_on: boolean): Promise<void> {
  return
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
