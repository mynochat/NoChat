import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import 'fake-indexeddb/auto'
import * as db from '../src/core/db'
import * as identity from '../src/core/identity'
import * as ncnum from '../src/core/nc-number'
import * as friendReq from '../src/core/friend-request'
import * as chat from '../src/core/chat'
import { relay } from '../src/core/relay'
import { verifyEvent } from '../src/core/events'
import { decryptFrom } from '../src/core/crypto'
import { EVENT_KIND, TAGS, type WireEvent } from '../src/core/types'

const ROOT = process.cwd()
const INFO_PATH = resolve(ROOT, '.nochat-agent-a-info.txt')
const RESULT_PATH = resolve(ROOT, 'agent-a-result.txt')
const B_NC = '7BCZ36NKR1'
const SEND_COUNT = 5
const CONNECT_TIMEOUT_MS = 60_000
const BOOT_WAIT_MS = 30_000
const FRIEND_TIMEOUT_MS = 4 * 60_000
const ACK_TIMEOUT_MS = 7 * 60_000
const OVERALL_TIMEOUT_MS = 8 * 60_000
const STARTED_AT = Date.now()
const HARD_DEADLINE = STARTED_AT + OVERALL_TIMEOUT_MS
const ACK_DEADLINE = STARTED_AT + ACK_TIMEOUT_MS

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const tagValue = (ev: WireEvent, key: string) => ev.tags.find(t => t[0] === key)?.[1]

interface SentRecord {
  index: number
  marker: string
  text: string
  sentAt: number
  eventId: string
  clientId: string
  seq?: number
  ackAt?: number
  ackSource?: 'delivery' | 'echo'
  ackEventId?: string
  duplicateAcks: number
  duplicateMessages: number
  deliveryAckCount: number
  echoAckCount: number
}

const result: Record<string, any> = {
  test: 'agent-a-real',
  role: 'A(sender)',
  success: false,
  startedAt: new Date(STARTED_AT).toISOString(),
  finishedAt: '',
  durationMs: 0,
  reason: '',
  identity: {},
  relay: {},
  boot: {},
  resolve: {},
  friend: {},
  messages: [],
  metrics: {},
  errors: []
}

function summarize(r: Record<string, any>): string {
  const m = r.metrics || {}
  const lines = [
    'NoChat A 节点真实公网联调结果',
    `成功: ${r.success ? '是' : '否'}`,
    `原因: ${r.reason || '-'}`,
    `身份: A_NC=${r.identity?.nc || '-'} A_PUB=${r.identity?.pubkey || '-'}`,
    `B目标: B_NC=${B_NC} B_PUB=${r.resolve?.pub || '-'}`,
    `中继: 配置=${r.relay?.configured ?? '-'} 启用=${r.relay?.enabled ?? '-'} 在线=${r.relay?.online ?? '-'}`,
    `好友: FRIEND_ACCEPT=${r.friend?.accepted ? '收到' : '未收到'} A通讯录=${r.friend?.contactA ? '有' : '无'} B通讯录=${r.friend?.contactB || '-'}`,
    `消息: 发送=${m.sent ?? 0} 回执=${m.acked ?? 0} 丢失=${m.lost ?? 0} 投递回执=${m.deliveryAckTotal ?? 0} B回显=${m.echoAckTotal ?? 0} 重复投递回执=${m.duplicateAcks ?? 0} 重复B回显=${m.duplicateMessages ?? 0}`,
    `延迟ms: 平均=${m.avgLatencyMs ?? '-'} 最小=${m.minLatencyMs ?? '-'} 最大=${m.maxLatencyMs ?? '-'}`,
    '',
    '逐条结果:'
  ]
  for (const x of (r.messages || [])) {
    lines.push(`#${x.index} eventId=${x.eventId} clientId=${x.clientId} ack=${x.ackAt ? '是' : '否'} source=${x.ackSource || '-'} latencyMs=${x.latencyMs ?? '-'} dupAck=${x.duplicateAcks} dupMsg=${x.duplicateMessages}`)
  }
  return lines.join('\n') + '\n'
}

function writeResult(patch: Record<string, any> = {}, reason = ''): void {
  Object.assign(result, patch)
  result.finishedAt = new Date().toISOString()
  result.durationMs = Date.now() - STARTED_AT
  if (reason) result.reason = reason
  writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2) + '\n\n' + summarize(result), 'utf8')
}

function remaining(deadline = HARD_DEADLINE, label = '操作'): number {
  const left = deadline - Date.now()
  if (left <= 0) throw new Error(`${label}超过时间上限，已停止`)
  return left
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function noteError(e: unknown, where: string): string {
  const msg = String((e as { message?: string })?.message || e)
  const line = `${where}: ${msg}`
  result.errors.push(line)
  return line
}

describe('NoChat A 节点真实公网通讯测试', () => {
  it('恢复 A 身份、加 B 好友并连续发送 5 条消息统计 ACK', async () => {
    const hardTimer = setTimeout(() => {
      writeResult({ success: false, metrics: result.metrics || {} }, '整体超过 8 分钟，强制停止')
      process.exit(2)
    }, OVERALL_TIMEOUT_MS)
    hardTimer.unref?.()

    let offEvent: (() => void) | null = null
    const expectedByEventId = new Map<string, SentRecord>()
    const expectedByMarker = new Map<string, SentRecord>()
    const deliveryAckIds = new Map<string, Set<string>>()
    const echoEventIds = new Map<string, Set<string>>()
    const acceptPubs = new Set<string>()
    let resolveFriend!: () => void
    const friendPromise = new Promise<void>(res => { resolveFriend = res })
    let friendSettled = false
    let friendAcceptedAt = 0
    let friendReqSentAt = 0
    let friendAcceptEventId = ''
    let bPub = ''
    let myPub = ''
    let myXSeedHex = ''

    const settleFriend = () => {
      if (friendSettled || !bPub || !acceptPubs.has(bPub)) return
      friendSettled = true
      friendAcceptedAt = Date.now()
      resolveFriend()
    }

    const recordAck = (rec: SentRecord, source: 'delivery' | 'echo', ackEventId: string) => {
      if (source === 'delivery') {
        rec.deliveryAckCount += 1
        if (rec.deliveryAckCount > 1) rec.duplicateAcks += 1
        if (!rec.ackAt || rec.ackSource !== 'echo') {
          rec.ackAt = Date.now()
          rec.ackSource = 'delivery'
          rec.ackEventId = ackEventId
        }
        return
      }
      rec.echoAckCount += 1
      if (rec.echoAckCount > 1) rec.duplicateMessages += 1
      rec.ackAt = Date.now()
      rec.ackSource = 'echo'
      rec.ackEventId = ackEventId
    }
    const handleEvent = async (ev: WireEvent) => {
      const valid = await verifyEvent(ev)
      if (!valid) return
      if (tagValue(ev, 'p') !== myPub) return

      if (ev.kind === EVENT_KIND.FRIEND_ACCEPT) {
        try {
          const ok = await friendReq.receiveFriendAccept(ev)
          if (ok) {
            acceptPubs.add(ev.pub)
            if (!friendAcceptEventId) friendAcceptEventId = ev.id
            settleFriend()
          }
        } catch { /* 单条好友回执失败不中断测试 */ }
        return
      }

      if (ev.kind === EVENT_KIND.MSG_DELIVERED) {
        const targetId = tagValue(ev, TAGS.event)
        const rec = targetId ? expectedByEventId.get(targetId) : undefined
        if (!rec || ev.pub !== bPub) return
        const seen = deliveryAckIds.get(rec.eventId) || new Set<string>()
        deliveryAckIds.set(rec.eventId, seen)
        if (!seen.has(ev.id)) {
          seen.add(ev.id)
          recordAck(rec, 'delivery', ev.id)
        } else {
          rec.duplicateAcks += 1
        }
        void chat.receiveEvent(ev).catch(() => {})
        return
      }

      if (ev.kind === EVENT_KIND.DM && ev.pub === bPub && myXSeedHex) {
        let body: any
        try { body = JSON.parse(await decryptFrom(myXSeedHex, ev.content)) } catch { return }
        if (!body || typeof body.text !== 'string') return
        for (const [marker, rec] of expectedByMarker) {
          if (!body.text.includes(marker)) continue
          const seen = echoEventIds.get(rec.eventId) || new Set<string>()
          echoEventIds.set(rec.eventId, seen)
          if (!seen.has(ev.id)) {
            seen.add(ev.id)
            recordAck(rec, 'echo', ev.id)
          } else {
            rec.duplicateMessages += 1
          }
          break
        }
      }
    }

    try {
      const aInfo = JSON.parse(readFileSync(INFO_PATH, 'utf8'))
      const phrase = String(aInfo.phrase || '')
      if (!phrase) throw new Error('.nochat-agent-a-info.txt 缺少 phrase')
      const id = await identity.restoreFromPhrase(phrase)
      myPub = id.edPubHex
      myXSeedHex = id.xSeedHex
      result.identity = { nc: aInfo.nc || '', pubkey: myPub, phraseRestored: true }

      offEvent = relay.onEvent(ev => { void handleEvent(ev).catch(e => noteError(e, 'onEvent')) })

      const relays = await db.listRelays()
      relay.configure(myPub, relays, [myPub], [], [])
      result.relay = {
        configured: relays.length,
        enabled: relays.filter(r => r.enabled).length,
        urls: relays.filter(r => r.enabled).map(r => r.url)
      }

      const connected = await withTimeout(relay.waitForConnection(CONNECT_TIMEOUT_MS), CONNECT_TIMEOUT_MS + 1000, '连接真实公网中继')
      const counts = relay.getStatusCounts()
      result.relay.online = counts.online
      result.relay.total = counts.total
      result.relay.connected = connected
      if (!connected) throw new Error('60 秒内没有连上任何真实公网中继')

      const waited = Date.now() - STARTED_AT
      const bootWait = Math.max(0, BOOT_WAIT_MS - waited)
      if (bootWait) await sleep(bootWait)
      result.boot = { waitedMs: Date.now() - STARTED_AT, requiredMs: BOOT_WAIT_MS }

      let resolved: Awaited<ReturnType<typeof ncnum.resolveNCNumber>> = null
      for (let attempt = 1; attempt <= 3 && !resolved; attempt++) {
        resolved = await ncnum.resolveNCNumber(B_NC)
        if (!resolved && attempt < 3) await sleep(2000)
      }
      if (!resolved) throw new Error(`无法解析 B 的 NC 号 ${B_NC}`)
      bPub = resolved.pub
      result.resolve = { nc: B_NC, pub: bPub, displayName: resolved.card?.displayName || '' }

      const friendDeadline = Math.min(HARD_DEADLINE, STARTED_AT + FRIEND_TIMEOUT_MS)
      friendReqSentAt = Date.now()
      await friendReq.sendFriendRequest(resolved.card, 'A 节点真实公网联调')
      result.friend.requestSentAt = new Date().toISOString()

      const friendWaitMs = remaining(friendDeadline, '等待 FRIEND_ACCEPT')
      await withTimeout(friendPromise, friendWaitMs, '等待 FRIEND_ACCEPT').catch(e => {
        if (friendSettled) return
        throw e
      })
      const contactA = await db.getContact(bPub)
      result.friend = {
        accepted: true,
        acceptedAt: new Date(friendAcceptedAt).toISOString(),
        acceptEventId: friendAcceptEventId,
        contactA: !!contactA,
        contactB: 'FRIEND_ACCEPT 由 B 签名；协议规定 acceptRequest 先写 B 通讯录再发布',
        latencyMs: friendAcceptedAt - friendReqSentAt
      }
      if (!contactA) throw new Error('收到 FRIEND_ACCEPT 但 A 通讯录没有 B')

      const records: SentRecord[] = []
      for (let i = 1; i <= SEND_COUNT; i++) {
        remaining(ACK_DEADLINE, `发送第 ${i} 条消息`)
        const marker = `AGENT-A-P0-${i}-${STARTED_AT.toString(36)}-${Date.now().toString(36)}`
        const text = `${marker} ${new Date().toISOString()}`
        const sentAt = Date.now()
        const msg = await chat.sendDM(bPub, { type: 'text', text })
        const rec: SentRecord = {
          index: i,
          marker,
          text,
          sentAt,
          eventId: msg.id,
          clientId: msg.clientId || '',
          seq: msg.seq,
          duplicateAcks: 0,
          duplicateMessages: 0,
          deliveryAckCount: 0,
          echoAckCount: 0
        }
        records.push(rec)
        expectedByEventId.set(rec.eventId, rec)
        expectedByMarker.set(marker, rec)
        await sleep(250)
      }
      result.messages = records

      const ackDeadline = ACK_DEADLINE
      let lastLog = 0
      while (Date.now() < ackDeadline) {
        if (records.every(r => !!r.ackAt)) break
        if (Date.now() - lastLog > 10_000) {
          lastLog = Date.now()
          console.log('[AGENT-A] ACK', records.map(r => `${r.index}:${r.ackSource || 'wait'}:${r.latencyMs ?? '-'}`).join(' '))
        }
        await sleep(1000)
      }

      const acked = records.filter(r => !!r.ackAt)
      const latencies = acked.map(r => r.ackAt! - r.sentAt)
      for (const r of records) (r as any).latencyMs = r.ackAt ? r.ackAt - r.sentAt : undefined
      const sum = latencies.reduce((a, b) => a + b, 0)
      result.messages = records
      result.metrics = {
        sent: records.length,
        acked: acked.length,
        lost: records.length - acked.length,
        duplicateAcks: records.reduce((a, r) => a + r.duplicateAcks, 0),
        duplicateMessages: records.reduce((a, r) => a + r.duplicateMessages, 0),
        avgLatencyMs: latencies.length ? Math.round(sum / latencies.length) : null,
        minLatencyMs: latencies.length ? Math.min(...latencies) : null,
        maxLatencyMs: latencies.length ? Math.max(...latencies) : null,
        deliveryAckTotal: records.reduce((a, r) => a + r.deliveryAckCount, 0),
        echoAckTotal: records.reduce((a, r) => a + r.echoAckCount, 0),
        ackSources: acked.reduce((acc: Record<string, number>, r) => {
          const k = r.ackSource || 'unknown'
          acc[k] = (acc[k] || 0) + 1
          return acc
        }, {})
      }
      result.success = connected && !!contactA && result.metrics.lost === 0
      writeResult({}, result.success ? '5 条消息均收到 ACK 回显' : '存在未收到 ACK 的消息')

      expect(connected, '必须连上真实公网中继').toBe(true)
      expect(!!contactA, 'A 通讯录必须写入 B').toBe(true)
      expect(result.metrics.lost, '5 条消息必须全部收到 ACK').toBe(0)
    } catch (e) {
      const msg = noteError(e, 'agent-a-real')
      const acked = (result.messages || []).filter((r: SentRecord) => !!r.ackAt)
      result.metrics = result.metrics || {
        sent: (result.messages || []).length,
        acked: acked.length,
        lost: (result.messages || []).length - acked.length,
        duplicateAcks: 0,
        duplicateMessages: 0
      }
      result.success = false
      writeResult({}, msg)
      throw e
    } finally {
      if (offEvent) offEvent()
      clearTimeout(hardTimer)
    }
  }, OVERALL_TIMEOUT_MS + 20_000)
})