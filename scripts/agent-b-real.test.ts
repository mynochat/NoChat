import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import * as db from '../src/core/db'
import * as identity from '../src/core/identity'
import * as friendReq from '../src/core/friend-request'
import * as chat from '../src/core/chat'
import { relay } from '../src/core/relay'
import { EVENT_KIND, type WireEvent } from '../src/core/types'

// B 节点（接收端）真实公网联调脚本。
// 约束：只读 .nochat-live-peer-info.txt，不改源码，不 mock relay。
const PEER_FILE = resolve(process.cwd(), '.nochat-live-peer-info.txt')
const RESULT_FILE = resolve(process.cwd(), 'agent-b-result.txt')
const A_PUB_PREFIX = '57734c5a'
const CONNECT_TIMEOUT_MS = 60_000
const ONLINE_MS = 8 * 60_000
const TEST_TIMEOUT_MS = CONNECT_TIMEOUT_MS + ONLINE_MS + 60_000

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()
const shortError = (e: unknown) => ({
  message: e instanceof Error ? e.message : String(e),
  stack: e instanceof Error ? String(e.stack || '') : ''
})
const pubIsA = (pub: string) => String(pub || '').toLowerCase().startsWith(A_PUB_PREFIX)

interface TimelineItem {
  at: string
  elapsedMs: number
  step: string
  [key: string]: unknown
}

interface Report {
  status: 'running' | 'completed-with-traffic' | 'completed-without-full-traffic' | 'failed'
  startedAt: string
  finishedAt?: string
  durationMs?: number
  peerInfoFile: string
  resultFile: string
  aPubkeyPrefix: string
  aPubkey?: string
  bPubkey?: string
  bPubkeyMatchesInfoFile?: boolean
  relay: {
    total: number
    enabled: number
    urls: string[]
    connected?: boolean
    countsAfterConnect?: { online: number; total: number }
    countsFinal?: { online: number; total: number }
  }
  friend: {
    requestEventId?: string
    requestReceivedAt?: string
    requestStored?: boolean
    acceptAttempts: number
    acceptOk?: boolean
    acceptEventIdNote: string
    bHasA: boolean
    aHasBInferred: boolean
    bothEstablished: boolean
    establishedAt?: string
    friendAcceptEventId?: string
  }
  messages: Array<Record<string, unknown>>
  onlineSince?: string
  onlineDurationMs?: number
  error?: { message: string; stack: string }
  timeline: TimelineItem[]
}

describe('B 节点真实公网联调', () => {
  it('恢复 B 身份、连真实中继、自动通过好友并回显消息，保持在线 8 分钟', async () => {
    const startedAt = Date.now()
    const report: Report = {
      status: 'running',
      startedAt: nowIso(),
      peerInfoFile: PEER_FILE,
      resultFile: RESULT_FILE,
      aPubkeyPrefix: A_PUB_PREFIX,
      relay: { total: 0, enabled: 0, urls: [] },
      friend: {
        acceptAttempts: 0,
        acceptEventIdNote: '出站通过事件的事件 ID 由 core 内部生成，公共 API 未暴露；已记录入站好友请求事件 ID。',
        bHasA: false,
        aHasBInferred: false,
        bothEstablished: false
      },
      messages: [],
      timeline: []
    }

    const flush = () => {
      writeFileSync(RESULT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8')
    }
    const log = (step: string, detail: Record<string, unknown> = {}) => {
      const item: TimelineItem = {
        at: nowIso(),
        elapsedMs: Date.now() - startedAt,
        step,
        ...detail
      }
      report.timeline.push(item)
      console.log(`[B][${item.elapsedMs}ms] ${step} ${JSON.stringify(detail)}`)
      flush()
    }

    let healthTimer: ReturnType<typeof setInterval> | undefined
    let offEvent: (() => void) | undefined
    let handlerChain: Promise<void> = Promise.resolve()
    let onlineSince = 0

    const markFriendEstablished = (source: string, eventId?: string) => {
      report.friend.bHasA = true
      if (!report.friend.establishedAt) {
        report.friend.establishedAt = nowIso()
        log('好友关系已建立', { source, eventId, bHasA: true, aHasBInferred: report.friend.aHasBInferred })
      }
    }

    const handleEvent = async (ev: WireEvent) => {
      if (!pubIsA(ev.pub)) return
      if (!report.aPubkey) {
        report.aPubkey = ev.pub
        log('识别到 A 节点公钥', { pubkey: ev.pub })
      }
      const base = {
        eventId: ev.id,
        from: ev.pub,
        kind: ev.kind,
        eventCreatedAt: new Date(ev.created_at * 1000).toISOString()
      }

      if (ev.kind === EVENT_KIND.FRIEND_REQUEST) {
        report.friend.requestEventId = ev.id
        report.friend.requestReceivedAt = nowIso()
        log('收到好友请求', base)

        const stored = await friendReq.receiveFriendRequest(ev)
        report.friend.requestStored = stored
        log('好友请求已处理', { eventId: ev.id, stored })

        // 防止 A 收到通过事件后立即发消息、B 的通讯录尚未写入导致 DM 被丢弃。
        const req = (await db.listRequests()).find(r => r.pub === ev.pub)
        if (req?.card?.pubkey === ev.pub) {
          await db.putContact({
            pubkey: req.card.pubkey,
            remark: '',
            profile: req.card,
            addedAt: Date.now()
          })
          log('B 侧预先写入 A 联系人', { eventId: ev.id, pubkey: req.card.pubkey })
          markFriendEstablished('friend-request', ev.id)
        }

        if (stored || req) {
          report.friend.acceptAttempts++
          const ok = await friendReq.acceptRequest(ev.pub)
          report.friend.acceptOk = ok
          log('自动通过好友请求', { eventId: ev.id, ok, attempts: report.friend.acceptAttempts })
          if (ok) markFriendEstablished('acceptRequest', ev.id)
        } else {
          const existing = await db.getContact(ev.pub)
          log('跳过重复通过', { eventId: ev.id, alreadyContact: !!existing })
          if (existing) markFriendEstablished('existing-contact', ev.id)
        }
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.FRIEND_ACCEPT) {
        report.friend.friendAcceptEventId = ev.id
        log('收到 A 的好友通过事件', base)
        const ok = await friendReq.receiveFriendAccept(ev)
        log('好友通过事件已处理', { eventId: ev.id, ok })
        if (ok || (await db.getContact(ev.pub))) markFriendEstablished('friend-accept', ev.id)
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.DM) {
        log('收到 DM 原始事件', base)
        const msg = await chat.receiveEvent(ev)
        const receivedAt = Date.now()
        const eventMs = Number(ev.created_at) * 1000
        const delayMs = Number.isFinite(eventMs) ? receivedAt - eventMs : undefined
        const stored = !!(await db.getMessage(ev.id))
        const record: Record<string, unknown> = {
          eventId: ev.id,
          receivedAt: nowIso(),
          receivedEpochMs: receivedAt,
          eventCreatedAt: base.eventCreatedAt,
          delayMs,
          delayLooksLikeClockSkew: typeof delayMs === 'number' && delayMs < 0,
          stored,
          type: msg?.type,
          plaintextLength: msg?.plaintext ? String(msg.plaintext).length : 0
        }
        report.messages.push(record)
        log('DM 处理完成', record)

        if (!msg) {
          flush()
          return
        }

        report.friend.bHasA = !!(await db.getContact(ev.pub))
        // A 能调用 sendDM，正常客户端只有在把 B 加进通讯录后才会这样发。
        report.friend.aHasBInferred = true
        report.friend.bothEstablished = report.friend.bHasA && report.friend.aHasBInferred
        log('双方好友关系确认', {
          eventId: ev.id,
          bHasA: report.friend.bHasA,
          aHasBInferred: report.friend.aHasBInferred,
          bothEstablished: report.friend.bothEstablished
        })

        const original = String(msg.plaintext || '')
        if (original.startsWith('ACK:')) {
          record.skippedEchoReason = '避免 ACK 回环'
          log('跳过 ACK 回显', { eventId: ev.id, originalPrefix: original.slice(0, 8) })
          flush()
          return
        }

        const reply = await chat.sendDM(ev.pub, { type: 'text', text: `ACK:${original}` })
        record.echoEventId = reply.id
        record.echoSentAt = nowIso()
        record.echoText = `ACK:${original}`.slice(0, 120)
        log('已回显 ACK', {
          eventId: ev.id,
          echoEventId: reply.id,
          echoText: record.echoText,
          localStatus: reply.status
        })
        flush()
        return
      }
    }

    try {
      flush()
      log('脚本启动', { peerInfoFile: basename(PEER_FILE), resultFile: basename(RESULT_FILE) })

      const peerRaw = readFileSync(PEER_FILE, 'utf8')
      const peerInfo = JSON.parse(peerRaw) as { phrase?: string; pubkey?: string }
      const phrase = String(peerInfo.phrase || '').trim()
      if (!phrase) throw new Error('.nochat-live-peer-info.txt 中没有 phrase')
      log('已读取 B 身份码', { phraseLoaded: true, phraseLength: phrase.length })

      const id = await identity.restoreFromPhrase(phrase)
      report.bPubkey = id.edPubHex
      report.bPubkeyMatchesInfoFile = !peerInfo.pubkey || peerInfo.pubkey === id.edPubHex
      log('B 身份已恢复', {
        pubkey: id.edPubHex,
        matchesInfoFile: report.bPubkeyMatchesInfoFile
      })
      if (!report.bPubkeyMatchesInfoFile) {
        throw new Error(`恢复出的 B 公钥与信息文件不一致：${id.edPubHex} != ${peerInfo.pubkey}`)
      }

      offEvent = relay.onEvent(ev => {
        handlerChain = handlerChain
          .then(() => handleEvent(ev))
          .catch(e => log('事件处理异常', { eventId: ev?.id, error: shortError(e) }))
      })
      log('真实事件监听已注册', { aPubkeyPrefix: A_PUB_PREFIX })

      const relays = await db.listRelays()
      report.relay.total = relays.length
      report.relay.enabled = relays.filter(r => r.enabled).length
      report.relay.urls = relays.filter(r => r.enabled).map(r => r.url)
      log('已读取真实公网转话站', {
        total: report.relay.total,
        enabled: report.relay.enabled,
        urls: report.relay.urls
      })

      relay.configure(id.edPubHex, relays, [id.edPubHex], [], [])
      log('中继连接已启动', { myPub: id.edPubHex })

      const connected = await relay.waitForConnection(CONNECT_TIMEOUT_MS)
      report.relay.connected = connected
      report.relay.countsAfterConnect = relay.getStatusCounts()
      log('中继连接结果', {
        connected,
        counts: report.relay.countsAfterConnect,
        timeoutMs: CONNECT_TIMEOUT_MS
      })
      if (!connected) {
        throw new Error(`超过 ${CONNECT_TIMEOUT_MS / 1000} 秒未连上任何真实公网中继`)
      }

      try {
        await identity.saveAndPublishProfile({
          displayName: 'B 节点',
          realName: '',
          avatar: '',
          bio: '真实公网联调接收端'
        })
        log('B 资料已发布', { pubkey: id.edPubHex })
      } catch (e) {
        log('B 资料发布失败（不影响通讯主链路）', { error: shortError(e) })
      }

      onlineSince = Date.now()
      report.onlineSince = nowIso()
      log('开始保持在线', { targetMs: ONLINE_MS })

      healthTimer = setInterval(() => {
        const counts = relay.getStatusCounts()
        log('在线心跳', { counts, connected: relay.hasConnection(), messages: report.messages.length })
      }, 30_000)

      await sleep(ONLINE_MS)

      report.onlineDurationMs = Date.now() - onlineSince
      report.status = report.messages.length > 0 && report.friend.bothEstablished
        ? 'completed-with-traffic'
        : 'completed-without-full-traffic'
      log('8 分钟在线结束', {
        onlineDurationMs: report.onlineDurationMs,
        status: report.status,
        messages: report.messages.length,
        bothEstablished: report.friend.bothEstablished
      })
      expect(report.onlineDurationMs).toBeGreaterThanOrEqual(ONLINE_MS)
    } catch (e) {
      report.status = 'failed'
      report.error = shortError(e)
      log('脚本失败停止', { error: report.error })
      throw e
    } finally {
      if (healthTimer) clearInterval(healthTimer)
      if (offEvent) offEvent()
      report.relay.countsFinal = relay.getStatusCounts()
      try { await chat.flushStatusWrites() } catch { /* ignore */ }
      try { chat._resetSendQueue() } catch { /* ignore */ }
      try { relay.disconnect() } catch { /* ignore */ }
      try { await db.closeForTest() } catch { /* ignore */ }
      report.finishedAt = nowIso()
      report.durationMs = Date.now() - startedAt
      flush()
      console.log('[B] RESULT_FILE=' + RESULT_FILE)
      console.log('[B] SUMMARY=' + JSON.stringify({
        status: report.status,
        bPubkey: report.bPubkey,
        aPubkey: report.aPubkey,
        requestEventId: report.friend.requestEventId,
        bothEstablished: report.friend.bothEstablished,
        messages: report.messages.length,
        delaysMs: report.messages.map(m => m.delayMs),
        onlineDurationMs: report.onlineDurationMs,
        error: report.error?.message
      }))
    }
  }, TEST_TIMEOUT_MS)
})
