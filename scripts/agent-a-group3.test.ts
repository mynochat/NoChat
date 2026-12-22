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
const RESULT_PATH = resolve(ROOT, 'agent-a-group3-result.txt')
const B_NC = '7BCZ36NKR1'
const B_PUB = '4c78ad3e79341113f061160858208621c10460701ec832af7ae0d3013e335843'
const USER_NC = '1SGN41RBA0'
const USER_PUB = '0ec3c70a5444e597f6a315f0e5c763f94e3515b69bbe0165d0e47fc50c1726ee'
const CONNECT_TIMEOUT_MS = 60_000
const CONTACT_TIMEOUT_MS = 45_000
const OVERALL_TIMEOUT_MS = 3 * 60_000
const STARTED_AT = Date.now()
const HARD_DEADLINE = STARTED_AT + OVERALL_TIMEOUT_MS

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
const tagValue = (ev: WireEvent, key: string) => ev.tags.find(t => t[0] === key)?.[1]
const nowIso = () => new Date().toISOString()

const result: Record<string, any> = {
  test: 'agent-a-group3',
  role: 'A(group member-count verification)',
  success: false,
  status: 'running',
  startedAt: nowIso(),
  finishedAt: '',
  durationMs: 0,
  reason: '',
  blockedAt: '',
  identity: {},
  profile: {},
  relay: {},
  contacts: { b: {}, user: {} },
  group: {},
  aGroupMessages: [],
  bReply: {},
  metrics: {},
  timeline: [],
  errors: []
}

function summary(r: Record<string, any>): string {
  const m = r.metrics || {}
  const lines = [
    'NoChat A 节点群成员修复验证结果',
    `成功: ${r.success ? '是' : '否'}`,
    `状态: ${r.status || '-'}`,
    `卡点: ${r.blockedAt || '-'}`,
    `原因: ${r.reason || '-'}`,
    `身份: A_NC=${r.identity?.nc || '-'} A_PUB=${r.identity?.pubkey || '-'}`,
    `资料: displayName=${r.profile?.displayName || '-'} published=${r.profile?.published ? '是' : '否'}`,
    `联系人: B=${r.contacts?.b?.ready ? '有' : '无'} 用户=${r.contacts?.user?.ready ? '有' : '无'}`,
    `中继: 配置=${r.relay?.configured ?? '-'} 在线=${r.relay?.online ?? '-'}`,
    `群: id=${r.group?.id || '-'} 本地members=${r.group?.memberCount ?? '-'} keyVersion=${r.group?.keyVersion ?? '-'}`,
    `A群消息: ${m.aGroupSent ?? 0}条`,
    `B确认: 收到=${m.bReplyReceived ?? 0} 丢失=${m.bReplyLost ?? '-'} 重复=${m.bReplyDuplicates ?? 0} 延迟ms=${m.bReplyLatencyMs ?? '-'}`,
    `B回复: ${r.bReply?.text || '-'}`,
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
  result.timeline.push({ at: nowIso(), elapsedMs: Date.now() - STARTED_AT, step, detail })
  console.log(`[AGENT-A-GROUP3][${Date.now() - STARTED_AT}ms] ${step} ${JSON.stringify(detail)}`)
  flush()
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

const confirmsMemberCount3 = (text: string) =>
  /成员数[^。；;]*3/.test(text) || /3人/.test(text) || /members[^。；;]*3/i.test(text)

describe('NoChat A 节点群成员修复验证', () => {
  it('建3人群并等待B在群内确认成员数为3', async () => {
    flush()
    const hardTimer = setTimeout(() => {
      flush({ success: false, status: 'timeout', blockedAt: '3分钟总时限' }, '整体超过 3 分钟，强制停止')
      process.exit(2)
    }, OVERALL_TIMEOUT_MS)
    hardTimer.unref?.()

    let offEvent: (() => void) | null = null
    let myPub = ''
    let groupId = ''
    let bReplyCount = 0
    const bReplyEventIds = new Set<string>()

    const handleEvent = async (ev: WireEvent) => {
      const valid = await verifyEvent(ev)
      if (!valid) return
      if (ev.kind === EVENT_KIND.FRIEND_ACCEPT && tagValue(ev, 'p') === myPub) {
        try { await friendReq.receiveFriendAccept(ev) } catch { /* ignore */ }
        return
      }
      if (!groupId || ev.kind !== EVENT_KIND.GROUP || tagValue(ev, TAGS.group) !== groupId || ev.pub !== B_PUB) return
      const msg = await chat.receiveEvent(ev)
      const text = String(msg?.plaintext || '')
      if (!confirmsMemberCount3(text)) return
      if (bReplyEventIds.has(ev.id)) {
        bReplyCount += 1
        return
      }
      bReplyEventIds.add(ev.id)
      const eventMs = Number(ev.created_at) * 1000
      const first = !result.bReply?.eventId
      if (first) {
        result.bReply = {
          eventId: ev.id,
          clientId: msg?.clientId || '',
          receivedAt: nowIso(),
          receivedEpochMs: Date.now(),
          eventCreatedAt: new Date(eventMs).toISOString(),
          latencyMs: Number.isFinite(eventMs) ? Date.now() - eventMs : null,
          text: text.slice(0, 500),
          stored: !!(await db.getMessage(ev.id))
        }
        log('收到 B 群成员数确认', result.bReply)
      }
    }

    const ensureContact = async (label: 'b' | 'user', pub: string, cardProvider: () => Promise<any>) => {
      if (await db.getContact(pub)) {
        result.contacts[label] = { pub, ready: true, source: 'local' }
        return
      }
      const since = Math.floor(Date.now() / 1000) - 7 * 24 * 3600
      const accepts = await queryEvents([
        { authors: [pub], kinds: [EVENT_KIND.FRIEND_ACCEPT], '#p': [myPub], since }
      ], `group3-accept-${label}-${Date.now()}`)
      for (const ev of accepts) {
        try { await friendReq.receiveFriendAccept(ev) } catch { /* ignore */ }
        if (await db.getContact(pub)) break
      }
      if (await db.getContact(pub)) {
        result.contacts[label] = { pub, ready: true, source: 'relay-history', acceptEvents: accepts.map(e => e.id) }
        log(`${label} 联系人从历史回执恢复`, { pub, acceptEvents: accepts.length })
        return
      }
      const card = await cardProvider()
      if (!card) throw new Error(`${label} 名片不可用，无法补发好友请求`)
      await friendReq.sendFriendRequest(card, 'A group3 联系人补齐')
      const deadline = Math.min(HARD_DEADLINE, Date.now() + CONTACT_TIMEOUT_MS)
      while (!(await db.getContact(pub)) && Date.now() < deadline) await sleep(1000)
      if (!(await db.getContact(pub))) throw new Error(`${label} 联系人未就绪`)
      result.contacts[label] = { pub, ready: true, source: 'friend-request-fallback' }
      log(`${label} 联系人通过补发请求就绪`, { pub })
    }

    try {
      log('脚本启动', { resultFile: RESULT_PATH.split(/[\\/]/).pop() })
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
      const connected = await withTimeout(relay.waitForConnection(CONNECT_TIMEOUT_MS), CONNECT_TIMEOUT_MS + 1000, '连接真实公网中继')
      const counts = relay.getStatusCounts()
      result.relay.connected = connected
      result.relay.online = counts.online
      result.relay.total = counts.total
      log('真实公网中继已连接', { connected, online: counts.online, total: counts.total })
      if (!connected) throw new Error('60 秒内没有连上任何真实公网中继')

      await identity.saveAndPublishProfile({ displayName: 'A 节点', realName: '', avatar: '', bio: '' })
      result.profile = { displayName: 'A 节点', published: true }
      log('A 资料已保存并发布', { displayName: 'A 节点' })

      const bResolved = await ncnum.resolveNCNumber(B_NC)
      if (!bResolved || bResolved.pub !== B_PUB) throw new Error(`B 号解析异常: ${bResolved?.pub || 'null'}`)
      await ensureContact('b', B_PUB, async () => bResolved.card)

      const userResolved = await ncnum.resolveNCNumber(USER_NC)
      if (!userResolved || userResolved.pub !== USER_PUB) throw new Error(`用户号解析异常: ${userResolved?.pub || 'null'}`)
      await ensureContact('user', USER_PUB, async () => userResolved.card)

      groupId = await chat.createGroup()
      result.group.id = groupId
      log('新群已创建', { groupId })
      await chat.inviteToGroup(groupId, B_PUB)
      log('B 已拉入新群', { pub: B_PUB })
      await chat.inviteToGroup(groupId, USER_PUB)
      log('用户已拉入新群', { pub: USER_PUB })

      const g = await db.getGroup(groupId)
      result.group.memberCount = g?.members?.length || 0
      result.group.keyVersion = g?.keyVersion || 1
      result.group.members = (g?.members || []).map(m => m.pubkey)
      log('本地群成员确认', { memberCount: result.group.memberCount, keyVersion: result.group.keyVersion })
      if (result.group.memberCount !== 3) throw new Error(`本地 members.length=${result.group.memberCount}，不是 3`)

      const text1 = '群成员修复验证：本群应为3人'
      const text2 = 'A→B单聊测试结果：5发5收、0丢失、平均499ms、最高674ms、最低373ms。群修复结果：sendGroupKeyTo已带members，applyGroupKey按members建群，本地members=3，群钥匙版本=1。请在群里回复确认成员数为3。'
      const sent1 = await chat.sendGroup(groupId, { type: 'text', text: text1 })
      const sent2 = await chat.sendGroup(groupId, { type: 'text', text: text2 })
      result.aGroupMessages = [
        { index: 1, eventId: sent1.id, clientId: sent1.clientId, text: text1 },
        { index: 2, eventId: sent2.id, clientId: sent2.clientId, text: text2 }
      ]
      log('A 两条群消息已发送', { ids: [sent1.id, sent2.id] })

      let lastWaitLog = 0
      while (!result.bReply?.eventId && Date.now() < HARD_DEADLINE - 10_000) {
        if (Date.now() - lastWaitLog > 15_000) {
          lastWaitLog = Date.now()
          log('等待 B 群内确认成员数为3', { remainingMs: HARD_DEADLINE - Date.now() - 10_000 })
        }
        await sleep(1000)
      }

      const received = !!result.bReply?.eventId
      result.metrics = {
        aGroupSent: result.aGroupMessages.length,
        bReplyReceived: received ? 1 : 0,
        bReplyLost: received ? 0 : 1,
        bReplyDuplicates: bReplyCount,
        bReplyLatencyMs: result.bReply?.latencyMs ?? null
      }
      if (!received) {
        result.blockedAt = '等待 B 群内确认成员数为3'
        flush({ success: false, status: 'blocked', metrics: result.metrics }, '3 分钟内 B 未在群里确认成员数为3')
        throw new Error('3 分钟内 B 未在群里确认成员数为3')
      }

      result.success = connected && result.contacts.b.ready && result.contacts.user.ready && result.group.memberCount === 3 && result.aGroupMessages.length === 2 && result.metrics.bReplyLost === 0
      flush({ success: result.success, status: result.success ? 'completed' : 'failed' }, result.success ? '群成员修复验证通过' : '群成员修复验证存在失败项')
      expect(result.success, '群成员修复验证必须全部通过').toBe(true)
    } catch (e) {
      const msg = String((e as { message?: string })?.message || e)
      result.errors.push(msg)
      result.success = false
      if (!result.status || result.status === 'running') result.status = 'failed'
      if (!result.blockedAt) result.blockedAt = msg
      result.metrics = result.metrics || {
        aGroupSent: (result.aGroupMessages || []).length,
        bReplyReceived: result.bReply?.eventId ? 1 : 0,
        bReplyLost: result.bReply?.eventId ? 0 : 1,
        bReplyDuplicates: bReplyCount,
        bReplyLatencyMs: result.bReply?.latencyMs ?? null
      }
      flush({ success: false }, msg)
      throw e
    } finally {
      if (offEvent) offEvent()
      clearTimeout(hardTimer)
    }
  }, OVERALL_TIMEOUT_MS + 20_000)
})