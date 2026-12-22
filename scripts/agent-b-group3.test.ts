import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import * as db from '../src/core/db'
import * as identity from '../src/core/identity'
import * as friendReq from '../src/core/friend-request'
import * as chat from '../src/core/chat'
import { relay } from '../src/core/relay'
import { EVENT_KIND, type WireEvent } from '../src/core/types'

// B 节点 3 人群成员修复验证：真实公网中继，禁止 mock，不改源码。
const PEER_FILE = resolve(process.cwd(), '.nochat-live-peer-info.txt')
const RESULT_FILE = resolve(process.cwd(), 'agent-b-group3-result.txt')
const A_PUB_PREFIX = '57734c5a'
const USER_PUB = '0ec3c70a5444e597f6a315f0e5c763f94e3515b69bbe0165d0e47fc50c1726ee'
const CONNECT_TIMEOUT_MS = 60_000
const GROUP_DEADLINE_MS = 3 * 60_000
const GROUP_MESSAGE_WAIT_MS = 60_000
const TEST_TIMEOUT_MS = 5 * 60_000

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()
const shortError = (e: unknown) => ({
  message: e instanceof Error ? e.message : String(e),
  stack: e instanceof Error ? String(e.stack || '') : ''
})
const pubIsA = (pub: string) => String(pub || '').toLowerCase().startsWith(A_PUB_PREFIX)
const lower = (s: string) => String(s || '').toLowerCase()

interface Deferred<T = void> {
  promise: Promise<T>
  resolve: (value: T) => void
}
function deferred<T = void>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => {}
  const promise = new Promise<T>(r => { resolveFn = r })
  return { promise, resolve: resolveFn }
}

interface TimelineItem {
  at: string
  elapsedMs: number
  step: string
  [key: string]: unknown
}

interface Report {
  status: 'running' | 'completed' | 'failed'
  startedAt: string
  finishedAt?: string
  durationMs?: number
  peerInfoFile: string
  resultFile: string
  bPubkey?: string
  userPub: string
  aPubkey?: string
  relay: { total: number; enabled: number; urls: string[]; connected?: boolean; counts?: { online: number; total: number } }
  aFriend: { requestEventId?: string; acceptOk?: boolean; bHasA: boolean }
  groupKey: {
    eventId?: string
    from?: string
    receivedAt?: string
    delayMs?: number
    groupId?: string
    memberCount?: number
    members?: string[]
    membersExact?: boolean
  }
  groupMessage: Record<string, unknown> | null
  finalGroupMessage?: Record<string, unknown>
  error?: { message: string; stack: string }
  timeline: TimelineItem[]
}

describe('B 节点 3 人群成员修复验证', () => {
  it('恢复 B、连真实中继、自动通过 A、验证 3 人钥匙和群消息后回报', async () => {
    const startedAt = Date.now()
    const report: Report = {
      status: 'running',
      startedAt: nowIso(),
      peerInfoFile: PEER_FILE,
      resultFile: RESULT_FILE,
      userPub: USER_PUB,
      relay: { total: 0, enabled: 0, urls: [] },
      aFriend: { bHasA: false },
      groupKey: {},
      groupMessage: null,
      timeline: []
    }

    const flush = () => writeFileSync(RESULT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8')
    const log = (step: string, detail: Record<string, unknown> = {}) => {
      const item: TimelineItem = { at: nowIso(), elapsedMs: Date.now() - startedAt, step, ...detail }
      report.timeline.push(item)
      console.log(`[BG3][${item.elapsedMs}ms] ${step} ${JSON.stringify(detail)}`)
      flush()
    }

    const groupValidated = deferred()
    const groupMessageReceived = deferred()
    const fatal = deferred<string>()
    let bPub = ''
    let groupId = ''
    let aPubkey = ''
    let offEvent: (() => void) | undefined
    let healthTimer: ReturnType<typeof setInterval> | undefined
    let handlerChain: Promise<void> = Promise.resolve()
    const pendingGroupEvents: WireEvent[] = []

    const failNow = (message: string, detail: Record<string, unknown> = {}) => {
      report.error = { message, stack: '' }
      report.status = 'failed'
      log('立即停止', { message, ...detail })
      fatal.resolve(message)
    }

    const ensureAContact = async (pub: string) => {
      if (await db.getContact(pub)) return
      await db.putContact({ pubkey: pub, remark: '', addedAt: Date.now() })
      report.aFriend.bHasA = true
      log('补写 A 联系人（未收到好友请求时的兜底）', { pubkey: pub })
    }

    const processGroupMessage = async (ev: WireEvent) => {
      const gid = ev.tags.find(t => t[0] === 'g')?.[1] || ''
      if (gid && groupId && gid !== groupId) return
      const eventMs = Number(ev.created_at) * 1000
      const msg = await chat.receiveEvent(ev).catch(e => {
        log('群消息处理异常', { eventId: ev.id, error: shortError(e) })
        return null
      })
      if (!msg) return
      const arrivedAt = Date.now()
      report.groupMessage = {
        eventId: ev.id,
        groupId: gid || msg.groupId || groupId,
        from: ev.pub,
        clientId: msg.clientId,
        text: msg.plaintext,
        arrivedAt: nowIso(),
        arrivedEpochMs: arrivedAt,
        eventCreatedAt: new Date(eventMs).toISOString(),
        delayMs: Number.isFinite(eventMs) ? arrivedAt - eventMs : undefined,
        stored: true
      }
      log('群消息已确认', report.groupMessage)
      groupMessageReceived.resolve()
      flush()
    }

    const handleEvent = async (ev: WireEvent) => {
      const isA = pubIsA(ev.pub)
      if (isA && !aPubkey) {
        aPubkey = ev.pub
        report.aPubkey = ev.pub
        log('识别 A 公钥', { pubkey: ev.pub })
      }

      if (ev.kind === EVENT_KIND.FRIEND_REQUEST && isA) {
        report.aFriend.requestEventId = ev.id
        log('收到 A 好友请求', { eventId: ev.id, from: ev.pub })
        const stored = await friendReq.receiveFriendRequest(ev)
        log('A 好友请求已处理', { eventId: ev.id, stored })
        const req = (await db.listRequests()).find(r => r.pub === ev.pub)
        if (req?.card?.pubkey === ev.pub) {
          await db.putContact({ pubkey: req.card.pubkey, remark: '', profile: req.card, addedAt: Date.now() })
          report.aFriend.bHasA = true
        } else {
          await ensureAContact(ev.pub)
        }
        if (stored || req) {
          const ok = await friendReq.acceptRequest(ev.pub)
          report.aFriend.acceptOk = ok
          log('自动通过 A 好友请求', { eventId: ev.id, ok })
        }
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.DM && isA) {
        const eventMs = Number(ev.created_at) * 1000
        if (eventMs < startedAt - 10_000) {
          log('忽略历史 DM', { eventId: ev.id, eventCreatedAt: new Date(eventMs).toISOString() })
          return
        }
        await ensureAContact(ev.pub)
        const before = new Set((await db.listGroups()).map(g => g.id))
        const msg = await chat.receiveEvent(ev).catch(e => {
          log('群钥匙 DM 处理异常', { eventId: ev.id, error: shortError(e) })
          return null
        })
        const groupsAfter = await db.listGroups()
        const newGroup = groupsAfter.find(g => !before.has(g.id))
        if (!newGroup) {
          log('DM 未产生新群（可能不是本轮群钥匙）', { eventId: ev.id, handledMessage: !!msg })
          flush()
          return
        }

        const arrivedAt = Date.now()
        const members = (newGroup.members || []).map(m => lower(m.pubkey))
        const expected = [lower(ev.pub), lower(bPub), lower(USER_PUB)]
        const membersExact = members.length === 3 && expected.every(p => members.includes(p))
        report.groupKey = {
          eventId: ev.id,
          from: ev.pub,
          receivedAt: nowIso(),
          delayMs: Number.isFinite(eventMs) ? arrivedAt - eventMs : undefined,
          groupId: newGroup.id,
          memberCount: members.length,
          members: (newGroup.members || []).map(m => m.pubkey),
          membersExact
        }
        log('群钥匙已落库', report.groupKey)

        if (!membersExact) {
          failNow('3 人成员校验失败', {
            eventId: ev.id,
            groupId: newGroup.id,
            memberCount: members.length,
            members: report.groupKey.members,
            expected
          })
          return
        }

        groupId = newGroup.id
        log('3 人成员校验通过', { groupId, memberCount: members.length, members: report.groupKey.members })
        for (const buffered of pendingGroupEvents) await processGroupMessage(buffered)
        pendingGroupEvents.length = 0
        groupValidated.resolve()
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.GROUP) {
        const gid = ev.tags.find(t => t[0] === 'g')?.[1] || ''
        const eventMs = Number(ev.created_at) * 1000
        if (!groupId || (gid && gid !== groupId)) {
          if (eventMs >= startedAt - 10_000) {
            pendingGroupEvents.push(ev)
            log('群消息暂存等待钥匙/匹配群', { eventId: ev.id, groupId: gid, buffered: pendingGroupEvents.length })
          }
          return
        }
        await processGroupMessage(ev)
      }
    }

    try {
      flush()
      log('脚本启动', { peerInfoFile: basename(PEER_FILE), resultFile: basename(RESULT_FILE) })

      const peerInfo = JSON.parse(readFileSync(PEER_FILE, 'utf8')) as { phrase?: string; pubkey?: string }
      const phrase = String(peerInfo.phrase || '').trim()
      if (!phrase) throw new Error('.nochat-live-peer-info.txt 中没有 phrase')
      const id = await identity.restoreFromPhrase(phrase)
      bPub = id.edPubHex
      report.bPubkey = bPub
      log('B 身份已恢复', { pubkey: bPub, matchesInfoFile: !peerInfo.pubkey || peerInfo.pubkey === bPub })

      await identity.saveAndPublishProfile({ displayName: 'B 节点', realName: '', avatar: '', bio: '3人群成员修复验证' })
      log('B 显示名已保存并尝试发布', { displayName: 'B 节点', pubkey: bPub })

      offEvent = relay.onEvent(ev => {
        handlerChain = handlerChain
          .then(() => handleEvent(ev))
          .catch(e => log('事件处理异常', { eventId: ev?.id, error: shortError(e) }))
      })

      const relays = await db.listRelays()
      report.relay.total = relays.length
      report.relay.enabled = relays.filter(r => r.enabled).length
      report.relay.urls = relays.filter(r => r.enabled).map(r => r.url)
      log('已读取真实公网转话站', { total: report.relay.total, enabled: report.relay.enabled })

      relay.configure(bPub, relays, [bPub], [], [])
      const connected = await relay.waitForConnection(CONNECT_TIMEOUT_MS)
      report.relay.connected = connected
      report.relay.counts = relay.getStatusCounts()
      log('中继连接结果', { connected, counts: report.relay.counts })
      if (!connected) throw new Error(`超过 ${CONNECT_TIMEOUT_MS / 1000} 秒未连上任何真实公网中继`)

      await identity.saveAndPublishProfile({ displayName: 'B 节点', realName: '', avatar: '', bio: '3人群成员修复验证' })
      log('B 显示名已真实发布', { displayName: 'B 节点', pubkey: bPub })

      healthTimer = setInterval(() => {
        log('在线心跳', {
          counts: relay.getStatusCounts(),
          aFriend: report.aFriend.acceptOk === true || report.aFriend.bHasA,
          groupId: groupId || '',
          memberCount: report.groupKey.memberCount || 0,
          groupMessage: !!report.groupMessage
        })
      }, 30_000)

      const groupOutcome = await Promise.race([
        groupValidated.promise.then(() => 'validated' as const),
        fatal.promise.then(msg => 'fatal:' + msg as const),
        sleep(Math.max(0, GROUP_DEADLINE_MS - (Date.now() - startedAt))).then(() => 'timeout' as const)
      ])
      if (groupOutcome !== 'validated') {
        const message = groupOutcome === 'timeout'
          ? `超过 ${GROUP_DEADLINE_MS / 1000 / 60} 分钟未收到 3 人群钥匙`
          : groupOutcome
        failNow(message)
        throw new Error(message)
      }

      if (report.groupMessage === null) {
        await Promise.race([
          groupMessageReceived.promise,
          sleep(GROUP_MESSAGE_WAIT_MS)
        ])
      }
      if (report.groupMessage === null) {
        const message = `群钥匙已收到，但 ${GROUP_MESSAGE_WAIT_MS / 1000} 秒内未收到可解密入库的群消息`
        failNow(message)
        throw new Error(message)
      }

      const text = 'B 验证：群成员3人，群钥匙已收，群消息已收'
      const sent = await chat.sendGroup(groupId, { type: 'text', text })
      report.finalGroupMessage = {
        eventId: sent.id,
        clientId: sent.clientId,
        groupId,
        text: sent.plaintext,
        sentAt: nowIso(),
        localStatus: sent.status
      }
      report.status = 'completed'
      log('群内验证消息已发送', report.finalGroupMessage)

      await sleep(10_000)
      expect(report.groupKey.membersExact).toBe(true)
      expect(report.groupKey.memberCount).toBe(3)
      expect(report.groupMessage?.eventId).toBeTruthy()
    } catch (e) {
      if (report.status !== 'failed') {
        report.status = 'failed'
        report.error = shortError(e)
      }
      log('脚本失败停止', { error: report.error })
      throw e
    } finally {
      if (healthTimer) clearInterval(healthTimer)
      if (offEvent) offEvent()
      try { await chat.flushStatusWrites() } catch { /* ignore */ }
      try { chat._resetSendQueue() } catch { /* ignore */ }
      try { relay.disconnect() } catch { /* ignore */ }
      try { await db.closeForTest() } catch { /* ignore */ }
      report.finishedAt = nowIso()
      report.durationMs = Date.now() - startedAt
      flush()
      console.log('[BG3] RESULT_FILE=' + RESULT_FILE)
      console.log('[BG3] SUMMARY=' + JSON.stringify({
        status: report.status,
        groupId: report.groupKey.groupId,
        memberCount: report.groupKey.memberCount,
        membersExact: report.groupKey.membersExact,
        keyEventId: report.groupKey.eventId,
        keyDelayMs: report.groupKey.delayMs,
        groupMessageEventId: (report.groupMessage as any)?.eventId,
        groupMessageDelayMs: (report.groupMessage as any)?.delayMs,
        finalEventId: report.finalGroupMessage?.eventId,
        error: report.error?.message
      }))
    }
  }, TEST_TIMEOUT_MS)
})
