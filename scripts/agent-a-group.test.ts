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
import { EVENT_KIND, TAGS, type WireEvent } from '../src/core/types'

const ROOT = process.cwd()
const INFO_PATH = resolve(ROOT, '.nochat-agent-a-info.txt')
const RESULT_PATH = resolve(ROOT, 'agent-a-group-result.txt')
const B_NC = '7BCZ36NKR1'
const USER_NC = '1SGN41RBA0'
const CONNECT_TIMEOUT_MS = 60_000
const B_FRIEND_TIMEOUT_MS = 90_000
const USER_FRIEND_TIMEOUT_MS = 5 * 60_000
const OVERALL_TIMEOUT_MS = 8 * 60_000
const STARTED_AT = Date.now()
const HARD_DEADLINE = STARTED_AT + OVERALL_TIMEOUT_MS

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const tagValue = (ev: WireEvent, key: string) => ev.tags.find(t => t[0] === key)?.[1]
const nowIso = () => new Date().toISOString()

const result: Record<string, any> = {
  test: 'agent-a-group',
  role: 'A(group sender)',
  success: false,
  status: 'running',
  startedAt: nowIso(),
  finishedAt: '',
  durationMs: 0,
  reason: '',
  blockedAt: '',
  identity: {},
  relay: {},
  friends: { b: {}, user: {} },
  group: {},
  aGroupMessages: [],
  bGroupMessages: [],
  metrics: {},
  timeline: [],
  errors: []
}

function summary(r: Record<string, any>): string {
  const m = r.metrics || {}
  const lines = [
    'NoChat A 节点群聊真实公网联调结果',
    `成功: ${r.success ? '是' : '否'}`,
    `状态: ${r.status || '-'}`,
    `卡点: ${r.blockedAt || '-'}`,
    `原因: ${r.reason || '-'}`,
    `身份: A_NC=${r.identity?.nc || '-'} A_PUB=${r.identity?.pubkey || '-'}`,
    `B: NC=${B_NC} PUB=${r.friends?.b?.pub || '-'} 通过=${r.friends?.b?.accepted ? '是' : '否'}`,
    `用户: NC=${USER_NC} PUB=${r.friends?.user?.pub || '-'} 通过=${r.friends?.user?.accepted ? '是' : '否'} A通讯录=${r.friends?.user?.contactA ? '有' : '无'}`,
    `中继: 配置=${r.relay?.configured ?? '-'} 在线=${r.relay?.online ?? '-'}`,
    `群: id=${r.group?.id || '-'} 成员=${r.group?.memberCount ?? '-'} keyVersion=${r.group?.keyVersion ?? '-'}`,
    `钥匙分发: B=${r.group?.keyDistribution?.b?.events?.length ?? 0}条 用户=${r.group?.keyDistribution?.user?.events?.length ?? 0}条`,
    `A群消息: 发送=${m.aGroupSent ?? 0}`,
    `B群结果: 收到=${m.bGroupReceived ?? 0} 丢失=${m.bGroupLost ?? '-'} 重复=${m.bGroupDuplicates ?? 0} 延迟ms=${m.bGroupLatencyMs ?? '-'}`,
    '',
    '时间线:'
  ]
  for (const t of (r.timeline || [])) lines.push(`[${t.elapsedMs}ms] ${t.step}${t.detail ? ' ' + JSON.stringify(t.detail) : ''}`)
  return lines.join('\n') + '\n'
}

function flush(patch: Record<string, any> = {}, reason = ''): void {
  Object.assign(result, patch)
  result.finishedAt = nowIso()
  result.durationMs = Date.now() - STARTED_AT
  if (reason) result.reason = reason
  writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2) + '\n\n' + summary(result), 'utf8')
}

function log(step: string, detail: Record<string, any> = {}): void {
  const item = { at: nowIso(), elapsedMs: Date.now() - STARTED_AT, step, detail }
  result.timeline.push(item)
  console.log(`[AGENT-A-GROUP][${item.elapsedMs}ms] ${step} ${JSON.stringify(detail)}`)
  flush()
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
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms) })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function queryEvents(filters: any[], subId: string, ttlMs = 6000): Promise<WireEvent[]> {
  return new Promise(resolveEvents => {
    const out: WireEvent[] = []
    const off = relay.queryOnce(filters, subId, ev => { out.push(ev) }, ttlMs)
    setTimeout(() => { off(); resolveEvents(out) }, ttlMs + 300)
  })
}

describe('NoChat A 节点真实公网群聊联调', () => {
  it('加好友、建群、拉人、发两条群消息并等待 B 群测试结果', async () => {
    flush()
    const hardTimer = setTimeout(() => {
      flush({ success: false, status: 'timeout', blockedAt: '8分钟总时限' }, '整体超过 8 分钟，强制停止')
      process.exit(2)
    }, OVERALL_TIMEOUT_MS)
    hardTimer.unref?.()

    let offEvent: (() => void) | null = null
    let myPub = ''
    let bPub = ''
    let userPub = ''
    let groupId = ''
    let bFriendSettled = false
    let userFriendSettled = false
    let resolveBFriend!: () => void
    let resolveUserFriend!: () => void
    const bFriendPromise = new Promise<void>(res => { resolveBFriend = res })
    const userFriendPromise = new Promise<void>(res => { resolveUserFriend = res })
    const acceptEventByPub = new Map<string, { id: string; at: number }>()
    let lastBGroupResult: Record<string, any> | null = null
    const bGroupEventIds = new Set<string>()
    let bGroupDuplicates = 0
    let bDmFallback: Record<string, any> | null = null

    const looksLikeBGroupResult = (text: string) =>
      /GROUP-TEST-B/i.test(text) || /测试结果/.test(text) || /群测/.test(text)

    const settleFriend = (pub: string) => {
      if (pub === bPub && !bFriendSettled) {
        bFriendSettled = true
        result.friends.b.accepted = true
        result.friends.b.acceptedAt = nowIso()
        resolveBFriend()
      }
      if (pub === userPub && !userFriendSettled) {
        userFriendSettled = true
        result.friends.user.accepted = true
        result.friends.user.acceptedAt = nowIso()
        resolveUserFriend()
      }
    }

    const handleEvent = async (ev: WireEvent) => {
      const valid = await verifyEvent(ev)
      if (!valid) return

      if (ev.kind === EVENT_KIND.FRIEND_ACCEPT && tagValue(ev, 'p') === myPub) {
        try {
          const ok = await friendReq.receiveFriendAccept(ev)
          if (ok || (await db.getContact(ev.pub))) {
            acceptEventByPub.set(ev.pub, { id: ev.id, at: Date.now() })
            settleFriend(ev.pub)
          }
        } catch { /* 单条回执失败不影响整体 */ }
        return
      }

      if (groupId && ev.kind === EVENT_KIND.GROUP && tagValue(ev, TAGS.group) === groupId && ev.pub === bPub) {
        const msg = await chat.receiveEvent(ev)
        const text = String(msg?.plaintext || '')
        if (!looksLikeBGroupResult(text)) return
        if (bGroupEventIds.has(ev.id)) {
          bGroupDuplicates += 1
          return
        }
        bGroupEventIds.add(ev.id)
        const createdMs = Number(ev.created_at) * 1000
        lastBGroupResult = {
          eventId: ev.id,
          clientId: msg?.clientId || '',
          receivedAt: nowIso(),
          receivedEpochMs: Date.now(),
          eventCreatedAt: new Date(createdMs).toISOString(),
          latencyMs: Number.isFinite(createdMs) ? Date.now() - createdMs : null,
          text: text.slice(0, 500),
          stored: !!(await db.getMessage(ev.id))
        }
        log('收到 B 群测试结果', lastBGroupResult)
        return
      }

      if (groupId && ev.kind === EVENT_KIND.DM && ev.pub === bPub) {
        const msg = await chat.receiveEvent(ev)
        const text = String(msg?.plaintext || '')
        if (!looksLikeBGroupResult(text)) return
        bDmFallback = { eventId: ev.id, text: text.slice(0, 500), receivedAt: nowIso(), note: 'B 用 DM 回复，不是群消息' }
        log('收到 B 的 DM 回退回复', bDmFallback)
      }
    }

    try {
      log('脚本启动', { infoFile: INFO_PATH.split(/[\\/]/).pop(), resultFile: RESULT_PATH.split(/[\\/]/).pop() })
      const info = JSON.parse(readFileSync(INFO_PATH, 'utf8'))
      const phrase = String(info.phrase || '')
      if (!phrase) throw new Error('.nochat-agent-a-info.txt 缺少 phrase')
      const id = await identity.restoreFromPhrase(phrase)
      myPub = id.edPubHex
      result.identity = { nc: info.nc || '', pubkey: myPub, phraseRestored: true }
      log('A 身份已恢复', { nc: info.nc || '', pubkey: myPub })

      offEvent = relay.onEvent(ev => { void handleEvent(ev).catch(e => { result.errors.push(String(e)); flush() }) })
      const relays = await db.listRelays()
      result.relay = { configured: relays.length, enabled: relays.filter(r => r.enabled).length, urls: relays.filter(r => r.enabled).map(r => r.url) }
      relay.configure(myPub, relays, [myPub], [], [])
      log('真实公网中继连接已启动', { configured: relays.length })

      const connected = await withTimeout(relay.waitForConnection(CONNECT_TIMEOUT_MS), CONNECT_TIMEOUT_MS + 1000, '连接真实公网中继')
      const counts = relay.getStatusCounts()
      result.relay.connected = connected
      result.relay.online = counts.online
      result.relay.total = counts.total
      log('中继连接结果', { connected, online: counts.online, total: counts.total })
      if (!connected) throw new Error('60 秒内没有连上任何真实公网中继')

      const bResolved = await ncnum.resolveNCNumber(B_NC)
      if (!bResolved) throw new Error(`无法解析 B 的 NC 号 ${B_NC}`)
      bPub = bResolved.pub
      result.friends.b = { nc: B_NC, pub: bPub, displayName: bResolved.card?.displayName || '' }
      log('B 号解析成功', { nc: B_NC, pub: bPub })

      await friendReq.sendFriendRequest(bResolved.card, 'A 群聊联调：先加 B')
      log('B 好友请求已发出', { nc: B_NC })
      const bDeadline = Math.min(HARD_DEADLINE, STARTED_AT + B_FRIEND_TIMEOUT_MS)
      let lastBLog = 0
      while (!bFriendSettled && Date.now() < bDeadline) {
        if (Date.now() - lastBLog > 15_000) { lastBLog = Date.now(); log('等待 B 自动通过', { remainingMs: bDeadline - Date.now() }) }
        await sleep(1000)
      }
      if (!bFriendSettled) throw new Error('B 未在 90 秒内自动通过好友请求')
      const bAccept = acceptEventByPub.get(bPub)
      result.friends.b.acceptEventId = bAccept?.id || ''
      result.friends.b.acceptLatencyMs = bAccept ? bAccept.at - STARTED_AT : null
      result.friends.b.contactA = !!(await db.getContact(bPub))
      log('B 好友关系确认', { accepted: true, contactA: result.friends.b.contactA })

      const userResolved = await ncnum.resolveNCNumber(USER_NC)
      if (!userResolved) throw new Error(`无法解析用户 NC 号 ${USER_NC}`)
      userPub = userResolved.pub
      result.friends.user = { nc: USER_NC, pub: userPub, displayName: userResolved.card?.displayName || '' }
      log('用户号解析成功', { nc: USER_NC, pub: userPub })

      await friendReq.sendFriendRequest(userResolved.card, 'A 群聊联调：请在 NoChat 里通过好友请求')
      log('用户好友请求已发出，等待用户通过', { nc: USER_NC })
      const userDeadline = Math.min(HARD_DEADLINE, STARTED_AT + USER_FRIEND_TIMEOUT_MS)
      let lastUserLog = 0
      while (!userFriendSettled && Date.now() < userDeadline) {
        if (Date.now() - lastUserLog > 15_000) {
          lastUserLog = Date.now()
          log('等待用户通过好友请求', { remainingMs: userDeadline - Date.now() })
        }
        await sleep(1000)
      }
      if (!userFriendSettled) throw new Error('用户未在 5 分钟内通过好友请求')
      const userAccept = acceptEventByPub.get(userPub)
      result.friends.user.acceptEventId = userAccept?.id || ''
      result.friends.user.acceptLatencyMs = userAccept ? userAccept.at - STARTED_AT : null
      result.friends.user.contactA = !!(await db.getContact(userPub))
      result.friends.user.contactB = 'FRIEND_ACCEPT 由用户签名；协议规定通过方先写通讯录再发布'
      log('用户好友关系确认', { accepted: true, contactA: result.friends.user.contactA })

      groupId = await chat.createGroup()
      result.group.id = groupId
      log('群创建成功', { groupId })

      const inviteStartedAt = Date.now()
      await chat.inviteToGroup(groupId, bPub)
      result.group.inviteB = 'ok'
      log('B 已拉入群', { groupId, pub: bPub })
      await chat.inviteToGroup(groupId, userPub)
      result.group.inviteUser = 'ok'
      log('用户已拉入群', { groupId, pub: userPub })

      const g = await db.getGroup(groupId)
      result.group.memberCount = g?.members?.length || 0
      result.group.keyVersion = g?.keyVersion || 1
      result.group.members = (g?.members || []).map(m => m.pubkey)
      log('本地群状态确认', { memberCount: result.group.memberCount, keyVersion: result.group.keyVersion })

      await sleep(1500)
      const since = Math.floor(inviteStartedAt / 1000) - 2
      const bKeyEvents = await queryEvents([{ authors: [myPub], kinds: [EVENT_KIND.DM], '#p': [bPub], since }], `group-key-b-${Date.now()}`)
      const userKeyEvents = await queryEvents([{ authors: [myPub], kinds: [EVENT_KIND.DM], '#p': [userPub], since }], `group-key-u-${Date.now()}`)
      result.group.keyDistribution = {
        signedCredentialByCode: true,
        note: 'inviteToGroup 已调用带签名凭据的群钥匙分发；以下为中继上实际观察到的加密钥匙 DM。',
        b: { events: bKeyEvents.map(e => e.id) },
        user: { events: userKeyEvents.map(e => e.id) }
      }
      log('群钥匙分发观察结果', { bEvents: bKeyEvents.length, userEvents: userKeyEvents.length })

      const msg1 = `GROUP-TEST-A-1 A→B单聊测试结果：5发5收、0丢失、平均499ms、最高674ms、最低373ms。请在群内回复 GROUP-TEST-B 测试结果。`
      const msg2 = `GROUP-TEST-A-2 建群结果：建群成功；拉B成功；拉用户成功；群钥匙版本=${result.group.keyVersion}；钥匙分发带签名凭据；成员数=${result.group.memberCount}；群id=${groupId}。请在群内回复 GROUP-TEST-B 测试结果。`
      const sent1 = await chat.sendGroup(groupId, { type: 'text', text: msg1 })
      const sent2 = await chat.sendGroup(groupId, { type: 'text', text: msg2 })
      result.aGroupMessages = [
        { index: 1, eventId: sent1.id, clientId: sent1.clientId, text: msg1, sentAt: nowIso() },
        { index: 2, eventId: sent2.id, clientId: sent2.clientId, text: msg2, sentAt: nowIso() }
      ]
      log('A 两条群消息已发送', { ids: result.aGroupMessages.map((m: any) => m.eventId) })

      let lastWaitLog = 0
      while (!lastBGroupResult && Date.now() < HARD_DEADLINE - 10_000) {
        if (Date.now() - lastWaitLog > 15_000) {
          lastWaitLog = Date.now()
          log('等待 B 群测试结果', { remainingMs: HARD_DEADLINE - Date.now() - 10_000 })
        }
        await sleep(1000)
      }

      result.bGroupMessages = lastBGroupResult ? [lastBGroupResult] : []
      result.metrics = {
        aGroupSent: result.aGroupMessages.length,
        bGroupReceived: lastBGroupResult ? 1 : 0,
        bGroupLost: lastBGroupResult ? 0 : 1,
        bGroupDuplicates: bGroupDuplicates,
        bGroupLatencyMs: lastBGroupResult?.latencyMs ?? null,
        bDmFallback: !!bDmFallback
      }
      if (!lastBGroupResult) {
        result.blockedAt = '等待 B 群测试结果'
        const hint = bDmFallback ? 'B 只回了 DM，没有在群里回测试结果' : 'B 没有在群里回测试结果'
        flush({ success: false, status: 'blocked', metrics: result.metrics }, hint)
        throw new Error(hint)
      }

      result.success = connected && bFriendSettled && userFriendSettled && result.group.memberCount === 3 && result.aGroupMessages.length === 2 && result.metrics.bGroupLost === 0
      flush({ success: result.success, status: result.success ? 'completed' : 'failed' }, result.success ? '群聊联调完成，B 群消息已收到' : '群聊联调存在失败项')
      expect(result.success, '群聊联调必须全部通过').toBe(true)
    } catch (e) {
      const msg = String((e as { message?: string })?.message || e)
      result.errors.push(msg)
      result.success = false
      if (!result.status || result.status === 'running') result.status = 'failed'
      if (!result.blockedAt) result.blockedAt = msg
      if (!result.metrics.aGroupSent) {
        result.metrics = {
          aGroupSent: (result.aGroupMessages || []).length,
          bGroupReceived: (result.bGroupMessages || []).length,
          bGroupLost: 1 - (result.bGroupMessages || []).length,
          bGroupDuplicates,
          bGroupLatencyMs: lastBGroupResult?.latencyMs ?? null,
          bDmFallback: !!bDmFallback
        }
      }
      flush({ success: false }, msg)
      throw e
    } finally {
      if (offEvent) offEvent()
      clearTimeout(hardTimer)
    }
  }, OVERALL_TIMEOUT_MS + 20_000)
})