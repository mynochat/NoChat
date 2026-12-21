// P0-2 通话真实化：TURN 配置管理 + 连接质量检测。
//
// 三层架构（调研-通话真实化TURN方案-20261214.md）：
//   L1 公共 STUN 池（硬编码，零成本）→ 覆盖 70-85% 场景
//   L2 用户自填 TURN（本模块，IndexedDB 存储）→ 极端场景自救
//   L3 社区 TURN Worker（文档，等老板确认）→ 大陆默认高成功率
import { getKV, setKV } from './db'

export interface TurnConfig {
  urls: string[]       // ['turn:host:3478', 'turns:host:5349?transport=tcp']
  username: string
  credential: string
}

const TURN_KEY = 'call-turn-config'

/** 默认 STUN 池：国际 + 国内可达，任何一个通就能收 srflx 候选。 */
export const DEFAULT_STUN: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:global.stun.twilio.com:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  { urls: 'stun:stun.miwifi.com:3478' },
  { urls: 'stun:stun.chat.bilibili.com:3478' }
]

/** 无自建/自填 TURN 时的公共中继兜底（Metered Open Relay 公开演示凭证，尽力而为）。 */
export const PUBLIC_TURN_FALLBACK: RTCIceServer[] = [
  {
    urls: [
      'turn:global.relay.metered.ca:80',
      'turn:global.relay.metered.ca:80?transport=tcp',
      'turn:global.relay.metered.ca:443',
      'turns:global.relay.metered.ca:443?transport=tcp'
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject'
  }
]

export async function getTurnConfig(): Promise<TurnConfig | null> {
  const raw = await getKV<TurnConfig>(TURN_KEY)
  if (!raw || !Array.isArray(raw.urls) || !raw.urls.length) return null
  return raw
}

export async function saveTurnConfig(config: TurnConfig): Promise<void> {
  const cleaned: TurnConfig = {
    urls: config.urls.map(u => u.trim()).filter(Boolean),
    username: String(config.username || '').trim(),
    credential: String(config.credential || '').trim()
  }
  if (!cleaned.urls.length) {
    await setKV(TURN_KEY, null as any)
    return
  }
  await setKV(TURN_KEY, cleaned)
}

export async function clearTurnConfig(): Promise<void> {
  await setKV(TURN_KEY, null as any)
}

const DISCOVERED_TURN_KEY = 'call-turn-discovered'
let discoveredCache: TurnConfig | null | undefined

/** 同源发现社区 TURN 凭证端点：部署者放 /.well-known/nochat-turn，凭证短时有效。 */
export async function discoverTurnConfig(): Promise<TurnConfig | null> {
  if (discoveredCache !== undefined) return discoveredCache
  try {
    if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return (discoveredCache = null)
    const res = await fetch(`${location.origin}/.well-known/nochat-turn`, { cache: 'no-store' })
    if (!res.ok) return (discoveredCache = null)
    const data = await res.json() as Partial<TurnConfig>
    const urls = Array.isArray(data.urls) ? data.urls.map(u => String(u)).filter(u => /^turns?:/.test(u)) : []
    discoveredCache = urls.length ? { urls, username: String(data.username || ''), credential: String(data.credential || '') } : null
  } catch {
    discoveredCache = null
  }
  return discoveredCache
}

/** 合并 STUN 池 + 公共 TURN 兜底 + 用户/同源 TURN → 完整 iceServers。 */
export async function getIceServers(): Promise<RTCIceServer[]> {
  const turn = await getTurnConfig() || await discoverTurnConfig()
  const out = [...DEFAULT_STUN, ...PUBLIC_TURN_FALLBACK]
  if (turn) out.push({ urls: turn.urls, username: turn.username, credential: turn.credential })
  return out
}

/**
 * 测试 TURN 连通性：iceTransportPolicy='relay' 强制走中继，
 * 收集到 relay 类型候选即凭证有效（Cloudflare 官方文档同款检测法）。
 */
export async function testTurnConnection(): Promise<{ ok: boolean; detail: string }> {
  const config = await getTurnConfig()
  if (!config) return { ok: false, detail: '尚未配置 TURN 服务器' }
  try {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: config.urls, username: config.username, credential: config.credential }],
      iceTransportPolicy: 'relay' // 强制只走 TURN
    })
    pc.createDataChannel('test')
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    return await new Promise<{ ok: boolean; detail: string }>(resolve => {
      const timeout = setTimeout(() => {
        pc.close()
        resolve({ ok: false, detail: 'TURN 服务器 5 秒内未响应' })
      }, 5000)
      pc.addEventListener('icecandidate', (e) => {
        if (e.candidate) {
          // 出现 relay 候选即连通
          clearTimeout(timeout)
          pc.close()
          resolve({ ok: true, detail: 'TURN 中继连接成功' })
        }
      })
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timeout)
          pc.close()
          resolve({ ok: false, detail: '未收集到 TURN relay 候选，请检查地址/用户名/密码' })
        }
      })
    })
  } catch (e) {
    return { ok: false, detail: `测试失败：${e instanceof Error ? e.message : '未知错误'}` }
  }
}

/** 从 getStats 读取当前连接质量层级。 */
export type CallQuality = 'direct-fast' | 'direct' | 'relay' | 'unknown'

export async function getCallQuality(pc: RTCPeerConnection): Promise<CallQuality> {
  try {
    const stats = await pc.getStats()
    let selectedPair: any = null
    let localCandidate: any = null
    stats.forEach((report: any) => {
      if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) {
        selectedPair = report
      }
      if (report.type === 'local-candidate' && selectedPair && report.id === selectedPair.localCandidateId) {
        localCandidate = report
      }
    })
    if (!localCandidate) return 'unknown'
    const rtt = selectedPair?.currentRoundTripTime || Infinity
    switch (localCandidate.candidateType) {
      case 'host': return rtt < 0.08 ? 'direct-fast' : 'direct'
      case 'srflx':
      case 'prflx': return 'direct'
      case 'relay': return 'relay'
      default: return 'unknown'
    }
  } catch { return 'unknown' }
}

