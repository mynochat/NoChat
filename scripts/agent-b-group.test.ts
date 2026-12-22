import { describe, it, expect } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import * as db from '../src/core/db'
import * as identity from '../src/core/identity'
import * as friendReq from '../src/core/friend-request'
import * as ncnum from '../src/core/nc-number'
import * as chat from '../src/core/chat'
import { relay } from '../src/core/relay'
import { EVENT_KIND, type WireEvent } from '../src/core/types'

// B 节点群聊联调：真实公网中继，禁止 mock。
// 只新增本脚本；结果写入 agent-b-group-result.txt。
const PEER_FILE = resolve(process.cwd(), '.nochat-live-peer-info.txt')
const RESULT_FILE = resolve(process.cwd(), 'agent-b-group-result.txt')
const A_PUB_PREFIX = '57734c5a'
const USER_NC = '1SGN41RBA0'
const CONNECT_TIMEOUT_MS = 60_000
const WAIT_LIMIT_MS = 8 * 60_000
const GROUP_MESSAGE_WAIT_MS = 60_000
const TEST_TIMEOUT_MS = 10 * 60_000

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()
const shortError = (e: unknown) => ({
  message: e instanceof Error ? e.message : String(e),
  stack: e instanceof Error ? String(e.stack || '') : ''
})
const pubIsA = (pub: string) => String(pub || '').toLowerCase().startsWith(A_PUB_PREFIX)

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
  status: 'running' | 'completed' | 'completed-without-group-message' | 'failed'
  startedAt: string
  finishedAt?: string
  durationMs?: number
  peerInfoFile: string
  resultFile: string
  aPubkeyPrefix: string
  userNc: string
  bPubkey?: string
  aFriend: {
    requestEventId?: string
    requestReceivedAt?: string
    stored?: boolean
    acceptOk?: boolean
    bHasA: boolean
    note: string
  }
  user: {
    nc: string
    pubkey?: string
    displayName?: string
    resolvedAt?: string
    requestSentAt?: string
    requestError?: { message: string; stack: string }
    friendAcceptEventId?: string
    friendAcceptAt?: string
    accepted: boolean
  }
  relay: {
    total: number
    enabled: number
    urls: string[]
    connected?: boolean
    counts?: { online: number; total: number }
  }
  group: {
    keyReceived: boolean
    keyEventId?: string
    keyFrom?: string
    keyReceivedAt?: string
    groupId?: string
    keyVersion?: number
    memberCount?: number
    note: string
  }
  groupMessages: Array<Record<string, unknown>>
  finalGroupMessage?: Record<string, unknown>
  error?: { message: string; stack: string }
  timeline: TimelineItem[]
}

describe('B 节点群聊真实公网联调', () => {
  it('加 A、请求用户通过、收群钥匙和群消息，并在群里回报结果', async () => {
    const startedAt = Date.now()
    const report: Report = {
      status: 'running',
      startedAt: nowIso(),
      peerInfoFile: PEER_FILE,
      resultFile: RESULT_FILE,
      aPubkeyPrefix: A_PUB_PREFIX,
      userNc: USER_NC,
      relay: { total: 0, enabled: 0, urls: [] },
      aFriend: {
        bHasA: false,
        note: 'A 的好友通过事件 ID 由 core 内部生成，公共 API 未暴露；已记录 A 发来的好友请求事件 ID。'
      },
      user: { nc: USER_NC, accepted: false },
      group: {
        keyReceived: false,
        note: '群钥匙事件是 DM；收到后调用 chat.receiveEvent，并通过 db.listGroups() 新出现的群确认落库。'
      },
      groupMessages: [],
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
      console.log(`[BG][${item.elapsedMs}ms] ${step} ${JSON.stringify(detail)}`)
      flush()
    }

    const userAccepted = deferred()
    const groupKeyReceived = deferred()
    const firstGroupMessage = deferred()
    let userPub = ''
    let healthTimer: ReturnType<typeof setInterval> | undefined
    let offEvent: (() => void) | undefined
    let handlerChain: Promise<void> = Promise.resolve()

    const handleEvent = async (ev: WireEvent) => {
      const isA = pubIsA(ev.pub)
      const isUser = !!userPub && ev.pub === userPub

      if (ev.kind === EVENT_KIND.FRIEND_REQUEST && isA) {
        if (!report.aFriend.requestEventId) {
          report.aFriend.requestEventId = ev.id
          report.aFriend.requestReceivedAt = nowIso()
        }
        log('收到 A 好友请求', { eventId: ev.id, from: ev.pub })
        const stored = await friendReq.receiveFriendRequest(ev)
        report.aFriend.stored = stored
        log('A 好友请求已处理', { eventId: ev.id, stored })

        const req = (await db.listRequests()).find(r => r.pub === ev.pub)
        if (req?.card?.pubkey === ev.pub) {
          await db.putContact({
            pubkey: req.card.pubkey,
            remark: '',
            profile: req.card,
            addedAt: Date.now()
          })
          report.aFriend.bHasA = true
          log('B 侧写入 A 联系人', { eventId: ev.id, pubkey: req.card.pubkey })
        }

        if (stored || req) {
          const ok = await friendReq.acceptRequest(ev.pub)
          report.aFriend.acceptOk = ok
          log('自动通过 A 好友请求', { eventId: ev.id, ok })
          if (ok) report.aFriend.bHasA = true
        } else {
          const existing = await db.getContact(ev.pub)
          report.aFriend.bHasA = !!existing
          log('A 已是联系人或请求重复', { eventId: ev.id, existing: !!existing })
        }
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.FRIEND_ACCEPT) {
        log('收到好友通过事件', { eventId: ev.id, from: ev.pub, isUser })
        const ok = await friendReq.receiveFriendAccept(ev)
        log('好友通过事件已处理', { eventId: ev.id, ok })
        if (isUser && ok) {
          report.user.friendAcceptEventId = ev.id
          report.user.friendAcceptAt = nowIso()
          report.user.accepted = !!(await db.getContact(ev.pub))
          log('用户已通过好友申请', {
            eventId: ev.id,
            pubkey: ev.pub,
            accepted: report.user.accepted
          })
          userAccepted.resolve()
        }
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.DM) {
        const before = new Set((await db.listGroups()).map(g => g.id))
        const msg = await chat.receiveEvent(ev).catch(e => {
          log('DM 处理异常', { eventId: ev.id, error: shortError(e) })
          return null
        })
        const groupsAfter = await db.listGroups()
        const newGroup = groupsAfter.find(g => !before.has(g.id))
        if (newGroup) {
          report.group.keyReceived = true
          report.group.keyEventId = ev.id
          report.group.keyFrom = ev.pub
          report.group.keyReceivedAt = nowIso()
          report.group.groupId = newGroup.id
          report.group.keyVersion = newGroup.keyVersion
          report.group.memberCount = newGroup.members?.length || 0
          log('群钥匙已落库', {
            eventId: ev.id,
            from: ev.pub,
            groupId: newGroup.id,
            keyVersion: newGroup.keyVersion,
            members: report.group.memberCount
          })
          groupKeyReceived.resolve()
        } else if (msg) {
          log('普通 DM 已处理', {
            eventId: ev.id,
            from: ev.pub,
            clientId: msg.clientId,
            type: msg.type,
            text: String(msg.plaintext || '').slice(0, 80)
          })
        }
        flush()
        return
      }

      if (ev.kind === EVENT_KIND.GROUP) {
        const gid = ev.tags.find(t => t[0] === 'g')?.[1] || ''
        const eventMs = Number(ev.created_at) * 1000
        const msg = await chat.receiveEvent(ev).catch(e => {
          log('群消息处理异常', { eventId: ev.id, error: shortError(e) })
          return null
        })
        const arrivedAt = Date.now()
        const rec: Record<string, unknown> = {
          eventId: ev.id,
          groupId: gid || msg?.groupId || '',
          from: ev.pub,
          clientId: msg?.clientId,
          text: msg?.plaintext ?? '',
          type: msg?.type,
          arrivedAt: nowIso(),
          arrivedEpochMs: arrivedAt,
          eventCreatedAt: new Date(eventMs).toISOString(),
          delayMs: Number.isFinite(eventMs) ? arrivedAt - eventMs : undefined,
          stored: !!msg
        }
        report.groupMessages.push(rec)
        log('群消息已处理', rec)
        if (msg && report.groupMessages.length === 1) firstGroupMessage.resolve()
        flush()
        return
      }
    }

    try {
      flush()
      log('脚本启动', {
        peerInfoFile: basename(PEER_FILE),
        resultFile: basename(RESULT_FILE),
        userNc: USER_NC
      })

      const peerInfo = JSON.parse(readFileSync(PEER_FILE, 'utf8')) as { phrase?: string; pubkey?: string }
      const phrase = String(peerInfo.phrase || '').trim()
      if (!phrase) throw new Error('.nochat-live-peer-info.txt 中没有 phrase')
      log('已读取 B 身份码', { phraseLoaded: true, phraseLength: phrase.length })

      const id = await identity.restoreFromPhrase(phrase)
      report.bPubkey = id.edPubHex
      log('B 身份已恢复', {
        pubkey: id.edPubHex,
        matchesInfoFile: !peerInfo.pubkey || peerInfo.pubkey === id.edPubHex
      })

      offEvent = relay.onEvent(ev => {
        handlerChain = handlerChain
          .then(() => handleEvent(ev))
          .catch(e => log('事件处理异常', { eventId: ev?.id, error: shortError(e) }))
      })
      log('真实事件监听已注册', { aPubkeyPrefix: A_PUB_PREFIX, userNc: USER_NC })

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
      const connected = await relay.waitForConnection(CONNECT_TIMEOUT_MS)
      report.relay.connected = connected
      report.relay.counts = relay.getStatusCounts()
      log('中继连接结果', { connected, counts: report.relay.counts })
      if (!connected) throw new Error(`超过 ${CONNECT_TIMEOUT_MS / 1000} 秒未连上任何真实公网中继`)

      await identity.saveAndPublishProfile({
        displayName: 'B 节点',
        realName: '',
        avatar: '',
        bio: '真实公网群聊联调接收端'
      })
      log('B 资料已发布', { pubkey: id.edPubHex })

      healthTimer = setInterval(() => {
        log('在线心跳', {
          counts: relay.getStatusCounts(),
          aFriend: report.aFriend.acceptOk === true,
          userAccepted: report.user.accepted,
          groupKey: report.group.keyReceived,
          groupMessages: report.groupMessages.length
        })
      }, 30_000)

      const userRes = await ncnum.resolveNCNumber(USER_NC)
      if (!userRes) throw new Error(`NC 号 ${USER_NC} 解析失败`)
      userPub = userRes.pub
      report.user.pubkey = userRes.pub
      report.user.displayName = userRes.card?.displayName || ''
      report.user.resolvedAt = nowIso()
      log('用户 NC 已解析', {
        nc: userRes.number,
        pubkey: userRes.pub,
        displayName: report.user.displayName
      })

      const existing = await db.getContact(userPub)
      if (existing) {
        report.user.accepted = true
        report.user.friendAcceptAt = nowIso()
        userAccepted.resolve()
        log('用户已是联系人', { pubkey: userPub })
      } else {
        await friendReq.sendFriendRequest(userRes.card, 'B 节点群聊联调')
        report.user.requestSentAt = nowIso()
        log('已向用户发送好友请求', { nc: USER_NC, pubkey: userPub })
      }

      const accepted = await Promise.race([
        userAccepted.promise.then(() => true),
        sleep(Math.max(0, WAIT_LIMIT_MS - (Date.now() - startedAt))).then(() => false)
      ])
      if (!accepted || !(await db.getContact(userPub))) {
        report.error = { message: `超过 ${WAIT_LIMIT_MS / 1000 / 60} 分钟用户未通过好友申请`, stack: '' }
        report.status = 'failed'
        log('停止：用户未通过', report.error)
        throw new Error(report.error.message)
      }
      log('用户好友关系已确认', { pubkey: userPub, acceptedAt: report.user.friendAcceptAt })

      const keyArrived = await Promise.race([
        groupKeyReceived.promise.then(() => true),
        sleep(Math.max(0, WAIT_LIMIT_MS - (Date.now() - startedAt))).then(() => false)
      ])
      if (!keyArrived || !report.group.keyReceived || !report.group.groupId) {
        report.error = { message: `超过 ${WAIT_LIMIT_MS / 1000 / 60} 分钟群钥匙未到`, stack: '' }
        report.status = 'failed'
        log('停止：群钥匙未到', report.error)
        throw new Error(report.error.message)
      }
      log('群钥匙已确认', {
        groupId: report.group.groupId,
        keyEventId: report.group.keyEventId,
        keyVersion: report.group.keyVersion
      })

      const gotGroupMessage = await Promise.race([
        firstGroupMessage.promise.then(() => true),
        sleep(GROUP_MESSAGE_WAIT_MS).then(() => false)
      ])
      log('群消息首包等待结果', {
        received: gotGroupMessage,
        count: report.groupMessages.length,
        waitMs: GROUP_MESSAGE_WAIT_MS
      })

      const latest = report.groupMessages[report.groupMessages.length - 1]
      const summary = 'B 节点测试结果：'
        + `A好友=${report.aFriend.acceptOk === true || report.aFriend.bHasA ? '已建立' : '未建立'}；`
        + `用户好友=${report.user.accepted ? '已通过' : '未通过'}；`
        + `群钥匙=${report.group.keyReceived ? '已收到' : '未收到'}；`
        + `群ID=${report.group.groupId || '无'}；`
        + `群消息=${report.groupMessages.length > 0 ? `已收到${report.groupMessages.length}条，最新事件ID=${latest?.eventId || ''}，延迟=${latest?.delayMs ?? '未知'}ms` : '60秒内未收到'}`
      const sent = await chat.sendGroup(report.group.groupId, { type: 'text', text: summary })
      report.finalGroupMessage = {
        eventId: sent.id,
        clientId: sent.clientId,
        groupId: report.group.groupId,
        text: sent.plaintext,
        sentAt: nowIso(),
        localStatus: sent.status
      }
      report.status = report.groupMessages.length > 0 ? 'completed' : 'completed-without-group-message'
      log('群内结果消息已发送', report.finalGroupMessage)

      await sleep(10_000)
      expect(report.aFriend.acceptOk === true || report.aFriend.bHasA).toBe(true)
      expect(report.user.accepted).toBe(true)
      expect(report.group.keyReceived).toBe(true)
      expect(report.group.groupId).toBeTruthy()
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
      console.log('[BG] RESULT_FILE=' + RESULT_FILE)
      console.log('[BG] SUMMARY=' + JSON.stringify({
        status: report.status,
        bPubkey: report.bPubkey,
        aFriendAccepted: report.aFriend.acceptOk,
        userAccepted: report.user.accepted,
        groupId: report.group.groupId,
        keyEventId: report.group.keyEventId,
        groupMessages: report.groupMessages.length,
        finalEventId: report.finalGroupMessage?.eventId,
        error: report.error?.message
      }))
    }
  }, TEST_TIMEOUT_MS)
})
