// 消息服务：单聊加密收发、群聊收发、拉人踢人换钥匙。
// 多端（方案 §3.1）：发出去的每一条都会额外投一份「给自己的副本」（SELF_SYNC / op:'msg'），
// 同号的其他设备解开来落库，于是三端都能看到；本机自己不吃这份副本（按 d 标签跳过）。
import { getIdentity, getContact, putContact, listContacts, getGroup, putGroup, putMessage, listMessages, getMessage, delMessage, getProfile, putProfile, nextSeq, markSeen, bumpSeqFloor } from './db'
import { encryptFor, decryptFrom, encryptSym, decryptSym, makeGroupKey, sign, verify } from './crypto'
import { buildSignedEvent, bodyToJson, jsonToBody, profileCanonical, recallTags, readRoute, verifyEvent, type MessageBody } from './events'
import { EVENT_KIND, TAGS, type Message, type MessageStatus, type WireEvent, type Member, type Group } from './types'
import { relay, type AckResult } from './relay'
import { randomUuid } from './capabilities'
import { publishSelfSync, receiveSelfSync, syncGroupPut, syncGroupDel } from './sync'
import { loadOutbox, saveOutbox, MAILBOX_REPUBLISH_MS, MAILBOX_MAX_REPUBLISH, MAILBOX_MAX_AGE_MS, type OutboxRecord } from './outbox'
import { applyReadReceipt } from './read-receipts'
import { getGroupRoles, isGroupDismissed, receiveGroupDismiss, receiveGroupJoinDecide, receiveGroupJoinRequest, receiveGroupMeta, receiveGroupNick, updateGroupMeta } from './group'
import { applyGroupKeyProof, signGroupKeyProof, verifyGroupKeyProof, type GroupKeyProof } from './group-key'
import { buildPushHint, publishPushHintEvent, handlePushHintEvent } from './push'
import { saveMyProfileSnapshot } from './profile-cache'

// 消息快路径：本地先落库秒显；网络侧只做「尽力投递 + 有界重试」。
// 只用 relay 现有公共 API：publish / publishWithAck / hasConnection / onOpen；不改 wire。
// 状态写入合并：同一条消息在同一轮微任务里多次改状态，只写最终一次（putMessage 一次）。
const RETRY_DELAYS = [1000, 2000, 4000]
/** OK 等待窗口与首轮重试间隔对齐：宁可多确认一次，也不把 socket 写入当已送达。 */
const ACK_WAIT_MS = RETRY_DELAYS[0]
/** 初始投递 + 3 次退避重试；之后收敛：明确失败才 failed，未确认保持 sending。 */
const MAX_SEND_ATTEMPTS = RETRY_DELAYS.length + 1
/** 离线投递：中继 OK 只代表中转站收下，必须等目标设备投递回执才结束。 */
const isMailboxEvent = (ev: WireEvent) => ev.kind === EVENT_KIND.DM || ev.kind === EVENT_KIND.GROUP
/** 撤回窗口：发送后 2 分钟内可撤回（含边界 120000ms）。 */
export const RECALL_WINDOW_MS = 120_000

type SendOutcome = 'delivered' | 'unconfirmed' | 'offline' | 'rejected'

interface SendTaskBase {
  key: string
  attempts: number
  nextAttemptAt: number
  token: string
  deliveredAt?: number
  republishCount?: number
}
interface EventTask extends SendTaskBase {
  kind: 'event'
  ev: WireEvent
  msg?: Message
}
interface SelfSyncTask extends SendTaskBase {
  kind: 'self-sync'
  packet: Parameters<typeof publishSelfSync>[0]
}
interface ControlTask extends SendTaskBase {
  kind: 'control'
  ev: WireEvent
}
type SendTask = EventTask | ControlTask | SelfSyncTask

let sendQueue: SendTask[] = []
let pumpTimer: ReturnType<typeof setTimeout> | null = null
let pumping = false
let pumpAgain = false
let openHookRegisteredOn: ((cb: (url: string) => void) => () => void) | null = null
const activeTaskByMsgId = new Map<string, string>()
let restorePromise: Promise<void> | null = null
let persistChain: Promise<void> = Promise.resolve()

const statusWrites = new Map<string, Message>()
let statusFlushScheduled = false

/** 合并状态写入：同一条消息本轮只保留最终状态，避免 sending→retrying→sent 连写三次库。 */
export function queueMessageStatus(msg: Message, status: MessageStatus): void {
  if (msg.status === status) return
  msg.status = status
  statusWrites.set(msg.id, msg)
  if (!statusFlushScheduled) {
    statusFlushScheduled = true
    Promise.resolve().then(() => { void flushStatusWrites() })
  }
}

/** 排空合并中的状态写入（测试/启动排空用）。 */
export async function flushStatusWrites(): Promise<void> {
  statusFlushScheduled = false
  if (!statusWrites.size) return
  const batch = Array.from(statusWrites.values())
  statusWrites.clear()
  await Promise.all(batch.map(m => putMessage(m).catch(() => {})))
}

function relayOnline(): boolean {
  try { return typeof relay.hasConnection === 'function' && relay.hasConnection() } catch { return false }
}

function toOutboxRecord(task: SendTask): OutboxRecord {
  const base = { key: task.key, attempts: task.attempts, nextAttemptAt: task.nextAttemptAt, token: task.token, deliveredAt: task.deliveredAt, republishCount: task.republishCount, updatedAt: Date.now() }
  if (task.kind === 'self-sync') return { ...base, kind: 'self-sync', packet: task.packet }
  if (task.kind === 'control') return { ...base, kind: 'control', ev: task.ev }
  return { ...base, kind: 'event', ev: task.ev, msg: task.msg }
}

function persistOutbox(): void {
  const snapshot = sendQueue.map(toOutboxRecord)
  persistChain = persistChain.then(() => saveOutbox(snapshot)).catch(() => {})
}

/** 进程重启后恢复未确认任务；新任务与恢复任务按 key 合并，不互相覆盖。 */
export async function restoreSendQueue(): Promise<void> {
  if (!restorePromise) restorePromise = (async () => {
    const records = await loadOutbox()
    for (const r of records) {
      if (sendQueue.some(t => t.key === r.key)) continue
      let task: SendTask | null = null
      if (r.kind === 'event' && r.ev) task = { kind: 'event', key: r.key, ev: r.ev, msg: r.msg, attempts: r.attempts || 0, nextAttemptAt: r.nextAttemptAt || 0, token: r.token || randomUuid(), deliveredAt: r.deliveredAt, republishCount: r.republishCount || 0 }
      else if (r.kind === 'control' && r.ev) task = { kind: 'control', key: r.key, ev: r.ev, attempts: r.attempts || 0, nextAttemptAt: r.nextAttemptAt || 0, token: r.token || randomUuid(), deliveredAt: r.deliveredAt }
      else if (r.kind === 'self-sync' && r.packet) task = { kind: 'self-sync', key: r.key, packet: r.packet as Parameters<typeof publishSelfSync>[0], attempts: r.attempts || 0, nextAttemptAt: r.nextAttemptAt || 0, token: r.token || randomUuid(), deliveredAt: r.deliveredAt }
      if (!task) continue
      sendQueue.push(task)
      if (task.kind === 'event' && task.msg) activeTaskByMsgId.set(task.msg.id, task.token)
    }
    if (sendQueue.length) persistOutbox()
  })()
  return restorePromise
}

/** 测试/调试用：查看与重置内存出站队列。 */
export function pendingSendTasks(): readonly SendTask[] { return sendQueue.slice() }
export function _resetSendQueue(): void {
  sendQueue = []
  restorePromise = null
  activeTaskByMsgId.clear()
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null }
  pumping = false
  pumpAgain = false
}

/** relay.onOpen 是现有公共钩子；测试桩换方法引用时，下一次入队会自动重新绑定。 */
function ensureOpenHook(): void {
  const hook = relay.onOpen
  if (typeof hook !== 'function' || openHookRegisteredOn === hook) return
  openHookRegisteredOn = hook
  try {
    hook.call(relay, () => { if (sendQueue.length) void pumpSendQueue() })
  } catch { /* 老桩无 onOpen：仍按 hasConnection + 有界重试工作 */ }
}

function eventTaskKey(ev: WireEvent): string {
  // 重发会重建事件、换 id，但内容（含 clientId/seq）不变；用 pub+kind+content 合并队列项。
  return `event:${ev.pub}:${ev.kind}:${ev.content}`
}
function selfSyncTaskKey(packet: Parameters<typeof publishSelfSync>[0]): string {
  return `sync:${packet.op}:${packet.sid}:${packet.conv}:${packet.kind}:${packet.from}`
}

function schedulePump(): void {
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null }
  if (!sendQueue.length) return
  const earliest = sendQueue.reduce((min, t) => Math.min(min, t.nextAttemptAt), Infinity)
  const wait = Number.isFinite(earliest) ? Math.max(0, earliest - Date.now()) : 0
  pumpTimer = setTimeout(() => { pumpTimer = null; void pumpSendQueue() }, wait)
}

function removeTask(task: SendTask): void {
  sendQueue = sendQueue.filter(t => t !== task)
  if (task.kind === 'event' && task.msg && activeTaskByMsgId.get(task.msg.id) === task.token) {
    activeTaskByMsgId.delete(task.msg.id)
  }
  persistOutbox()
}

function upsertTask(task: SendTask, force = false): void {
  const idx = sendQueue.findIndex(t => t.key === task.key)
  if (idx >= 0) {
    if (!force) return
    const prev = sendQueue[idx]
    if (prev.kind === 'event' && prev.msg && activeTaskByMsgId.get(prev.msg.id) === prev.token) {
      activeTaskByMsgId.delete(prev.msg.id)
    }
    sendQueue[idx] = task
  } else {
    sendQueue.push(task)
  }
  if (task.kind === 'event' && task.msg) activeTaskByMsgId.set(task.msg.id, task.token)
  persistOutbox()
  if (pumping) pumpAgain = true
  else if (relayOnline()) schedulePump()
}

function enqueueEventTask(ev: WireEvent, msg?: Message, force = false): void {
  ensureOpenHook()
  upsertTask({ kind: 'event', key: eventTaskKey(ev), ev, msg, attempts: 0, nextAttemptAt: 0, token: randomUuid() }, force)
}

function enqueueSelfSyncTask(packet: Parameters<typeof publishSelfSync>[0]): void {
  ensureOpenHook()
  upsertTask({ kind: 'self-sync', key: selfSyncTaskKey(packet), packet, attempts: 0, nextAttemptAt: 0, token: randomUuid() })
}

/** 群控制等无消息状态事件也走可靠队列，避免关闭页面后永久不同步。 */
export function enqueueControlEvent(ev: WireEvent): void {
  ensureOpenHook()
  upsertTask({ kind: 'control', key: `control:${ev.id}`, ev, attempts: 0, nextAttemptAt: 0, token: randomUuid() })
}

async function publishEventOnce(ev: WireEvent): Promise<{ outcome: SendOutcome; ack?: AckResult }> {
  try {
    const ack = await relay.publishWithAck(ev, ACK_WAIT_MS)
    if (ack.status === 'delivered') return { outcome: 'delivered', ack }
    if (ack.status === 'unconfirmed') return { outcome: 'unconfirmed', ack }
    // 「no relay online」是链路问题，不是中继拒收：入队等 onOpen，不判 failed。
    if (ack.message === 'no relay online' || !relayOnline()) {
      // 兼容只有 publish 的测试桩：socket 真收下也只按「未确认」，绝不写 sent。
      if (relay.publish(ev)) return { outcome: 'unconfirmed', ack: { id: ev.id, status: 'unconfirmed', message: 'published without OK' } }
      return { outcome: 'offline', ack }
    }
    return { outcome: 'rejected', ack }
  } catch (e) {
    return { outcome: 'rejected', ack: { id: ev.id, status: 'failed', message: String((e as { message?: string })?.message || e) } }
  }
}

async function publishSelfSyncOnce(packet: Parameters<typeof publishSelfSync>[0]): Promise<SendOutcome> {
  try {
    const ev = await publishSelfSync(packet)
    if (ev) return 'delivered' // 仅表示副本交给中继；副本没有 OK API，不改主消息状态
    return relayOnline() ? 'unconfirmed' : 'offline'
  } catch { return 'rejected' }
}

function applyOutcome(task: SendTask, outcome: SendOutcome, ack?: AckResult): void {
  if (outcome === 'delivered') {
    if (task.kind === 'event' && task.msg && activeTaskByMsgId.get(task.msg.id) === task.token) {
      queueMessageStatus(task.msg, 'sent')
    }
    // 单聊/群聊：中继 OK 只说明中转站收下，继续留在邮箱队列等目标设备回执。
    // 同一签名事件定时重投，好友离线时不会丢；收到回执后立即出队。
    if (task.kind === 'event' && task.msg && isMailboxEvent(task.ev)) {
      // 有界补投：中继已确认收下（离线端上线会补拉），只再做少量错峰重发，绝不长期刷屏触发限流。
      const count = task.republishCount || 0
      if (count >= MAILBOX_MAX_REPUBLISH || Date.now() - task.msg.ts > MAILBOX_MAX_AGE_MS) { removeTask(task); return }
      task.attempts = 0
      task.deliveredAt = task.deliveredAt || Date.now()
      task.republishCount = count + 1
      task.nextAttemptAt = Date.now() + MAILBOX_REPUBLISH_MS * (count + 1)
      persistOutbox()
      return
    }
    removeTask(task); return
  }
  if (outcome === 'offline') { task.nextAttemptAt = 0; return } // 只等 onOpen，不计时、不判失败

  task.attempts += 1
  const exhausted = task.attempts >= MAX_SEND_ATTEMPTS
  const delay = RETRY_DELAYS[Math.min(task.attempts - 1, RETRY_DELAYS.length - 1)]

  if (task.kind === 'event' && task.msg) {
    const stillActive = activeTaskByMsgId.get(task.msg.id) === task.token
    if (stillActive) {
      if (outcome === 'rejected') queueMessageStatus(task.msg, exhausted ? 'failed' : 'retrying')
      else queueMessageStatus(task.msg, 'sending') // unconfirmed：继续显示发送中，绝不谎报 sent/failed
    }
  }

  if (exhausted) {
    if (task.kind === 'event' && task.msg && isMailboxEvent(task.ev)) {
      // 短时重试耗尽：再给有界补投机会；之后交给转话站离线存储 + 对方上线补拉。
      const count = task.republishCount || 0
      if (count < MAILBOX_MAX_REPUBLISH && Date.now() - task.msg.ts < MAILBOX_MAX_AGE_MS) {
        task.attempts = 0
        task.republishCount = count + 1
        task.nextAttemptAt = Date.now() + MAILBOX_REPUBLISH_MS * (count + 1)
        persistOutbox()
        return
      }
    }
    // 收敛：到达上限就退出队列；未确认留 sending（等用户手动重试），明确失败才 failed。
    removeTask(task)
    return
  }
  task.nextAttemptAt = Date.now() + delay
  persistOutbox()
  void ack // 回执详情只用于判定，状态文案不扩大语义
}

async function deliverTask(task: SendTask): Promise<void> {
  if (task.kind === 'event' || task.kind === 'control') {
    const { outcome, ack } = await publishEventOnce(task.ev)
    applyOutcome(task, outcome, ack)
  } else {
    applyOutcome(task, await publishSelfSyncOnce(task.packet))
  }
}

async function pumpSendQueue(): Promise<void> {
  await restoreSendQueue()
  if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null }
  if (pumping) { pumpAgain = true; return }
  pumping = true
  try {
    do {
      pumpAgain = false
      if (!sendQueue.length || !relayOnline()) break
      const due = sendQueue.filter(t => t.nextAttemptAt <= Date.now())
      if (!due.length) break
      for (const task of due) {
        if (!sendQueue.includes(task)) continue
        if (!relayOnline()) { task.nextAttemptAt = 0; break }
        await deliverTask(task)
      }
    } while (pumpAgain && sendQueue.length)
  } finally {
    pumping = false
    // 离线时不挂定时器空转，等 relay.onOpen 再 flush。
    if (sendQueue.length && relayOnline()) schedulePump()
  }
}

// 构造「给自己的副本」包体（方案 §3.1.2 的 payload 格式）
function selfSyncPacket(opts: {
  op: 'msg' | 'note'
  sid: string
  conv: string
  kind: 'dm' | 'group' | 'note'
  from: string
  body: MessageBody
  ev: WireEvent
  ts: number
}) {
  return {
    op: opts.op,
    sid: opts.sid,
    conv: opts.conv,
    kind: opts.kind,
    from: opts.from,
    body: {
      v: opts.body.v,
      type: opts.body.type,
      text: opts.body.text,
      // 媒体复用本地明文 dataUrl（整包已用我自己的公钥加密，不再多套一层）
      media: opts.body.media ? { ...opts.body.media } : undefined,
      clientId: opts.body.clientId,
      seq: opts.body.seq,
      replyTo: opts.body.replyTo,
      forwarded: opts.body.forwarded,
      forwardFrom: opts.body.forwardFrom,
      location: opts.body.location ? { ...opts.body.location } : undefined
    },
    orig: { kind: opts.ev.kind, tags: opts.ev.tags, content: opts.ev.content },
    ts: opts.ts
  }
}

// ---------- 自我副本：发给自己（跨设备） ----------
export const SELF_CONV = 'self'
// 统一走 SELF_SYNC 的 op:'note'（方案 §3.1.4）：与消息副本同一条处理路径，老版本仍发 SELF_NOTE。
export async function sendSelfNote(body: Omit<MessageBody, 'v' | 'clientId'>): Promise<Message> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const seq = await nextSeq(SELF_CONV)
  const full: MessageBody = { ...body, v: '1', clientId: randomUuid(), seq }
  const content = await encryptFor(id.xPubHex, bodyToJson(full)) // 用我自己的加密公钥——只有我的设备能解开
  const msg: Message = {
    id: randomUuid(), convId: SELF_CONV, kind: 'dm', from: id.edPubHex, to: id.edPubHex,
    type: full.type as Message['type'], plaintext: full.text || '',
    media: full.media ? { mime: full.media.mime, dataUrl: full.media.dataUrl, durationMs: full.media.durationMs, fileName: full.media.fileName, cipher: content } : undefined,
    location: full.location ? { ...full.location } : undefined,
    ciphertext: content, ts: Date.now(), status: 'sending', seq, clientId: full.clientId,
    replyTo: full.replyTo, forwarded: full.forwarded === true ? true : undefined, forwardFrom: full.forwardFrom
  }
  await putMessage(msg)
  // 发出去的事件就是一份 SELF_SYNC（op:'note' 副本），其他端靠它拿到这条笔记。
  // 只发**一份**带 op 的包，不再另发裸 body 事件——否则接收端 openSelfSync 解不出 op 会丢弃。
  const packet = selfSyncPacket({
    op: 'note', sid: full.clientId, conv: SELF_CONV, kind: 'note',
    from: id.edPubHex, body: full,
    ev: { id: msg.id, pub: id.edPubHex, created_at: Math.floor(msg.ts / 1000), kind: EVENT_KIND.SELF_SYNC, tags: [['p', id.edPubHex], ['v', '1']], content, sig: '' },
    ts: msg.ts
  })
  enqueueSelfSyncTask(packet)
  return msg
}

/** 发送成功后补一条零内容 PUSH_HINT，让推送网关能唤醒离线端；失败不影响主消息。 */
async function publishPushHints(ev: WireEvent, type: string, recipients: string[]): Promise<void> {
  for (const to of Array.from(new Set(recipients)).filter(Boolean)) {
    try {
      const hint = await buildPushHint(to, ev.id, type, 30)
      await publishPushHintEvent(hint)
      await handlePushHintEvent(hint)
    } catch { /* 推送提示是尽力而为，不影响消息投递 */ }
  }
}

// ---------- 发送单聊 ----------
export async function sendDM(toPub: string, body: Omit<MessageBody, 'v' | 'clientId'>): Promise<Message> {
  const id = await getIdentity()
  const contact = await getContact(toPub)
  if (!id || !contact) throw new Error('no identity or contact')
  const seq = await nextSeq(toPub)
  const full: MessageBody = { ...body, v: '1', clientId: randomUuid(), seq }
  const xpub = contact.profile?.xpub || ''
  if (!xpub) throw new Error('peer profile missing')
  const content = await encryptFor(xpub, bodyToJson(full))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.DM,
    [['p', toPub], ['v', '1']], content)
  const msg: Message = {
    id: ev.id, convId: toPub, kind: 'dm', from: id.edPubHex, to: toPub,
    type: full.type as Message['type'], plaintext: full.text || '',
    media: full.media ? { mime: full.media.mime, dataUrl: full.media.dataUrl, durationMs: full.media.durationMs, fileName: full.media.fileName, cipher: content } : undefined,
    location: full.location ? { ...full.location } : undefined,
    ciphertext: content, ts: ev.created_at * 1000, status: 'sending', seq, clientId: full.clientId,
    replyTo: full.replyTo, forwarded: full.forwarded === true ? true : undefined, forwardFrom: full.forwardFrom
  }
  await putMessage(msg)
  // 三步互不阻塞：本地落库 → 入队投递对外 → 入队投递副本（方案 §3.1.4）
  enqueueEventTask(ev, msg)
  enqueueSelfSyncTask(selfSyncPacket({
    op: 'msg', sid: full.clientId, conv: toPub, kind: 'dm',
    from: id.edPubHex, body: full, ev, ts: msg.ts
  }))
  void publishPushHints(ev, 'dm', [toPub])
  return msg
}

// ---------- 发送群聊 ----------
export async function sendGroup(groupId: string, body: Omit<MessageBody, 'v' | 'clientId'>): Promise<Message> {
  const id = await getIdentity()
  const g = await getGroup(groupId)
  if (!id || !g) throw new Error('no identity or group')
  const seq = await nextSeq(groupId)
  const full: MessageBody = { ...body, v: '1', clientId: randomUuid(), seq }
  const content = await encryptSym(g.key, bodyToJson(full))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.GROUP,
    [['g', groupId], ['v', '1']], content)
  const msg: Message = {
    id: ev.id, convId: groupId, kind: 'group', from: id.edPubHex, groupId,
    type: full.type as Message['type'], plaintext: full.text || '',
    media: full.media ? { mime: full.media.mime, dataUrl: full.media.dataUrl, durationMs: full.media.durationMs, fileName: full.media.fileName, cipher: content } : undefined,
    location: full.location ? { ...full.location } : undefined,
    ciphertext: content, ts: ev.created_at * 1000, status: 'sending', seq, clientId: full.clientId,
    replyTo: full.replyTo, forwarded: full.forwarded === true ? true : undefined, forwardFrom: full.forwardFrom
  }
  await putMessage(msg)
  // 群消息副本同理：conv = groupId，其他端解开来直接进该群的会话
  enqueueEventTask(ev, msg)
  enqueueSelfSyncTask(selfSyncPacket({
    op: 'msg', sid: full.clientId, conv: groupId, kind: 'group',
    from: id.edPubHex, body: full, ev, ts: msg.ts
  }))
  void publishPushHints(ev, 'group', g.members.map(m => m.pubkey).filter(p => p !== id.edPubHex))
  return msg
}

// ---------- 撤回（本机发起） ----------
/**
 * 撤回自己的消息：2 分钟内可撤回；构造 1030 事件（e=原消息 id），本机先标记并持久化。
 * 只做本机状态变更 + 尽力发布，不删除原记录（保留时间与气泡位置）。
 */
export async function recallMessage(msg: Message): Promise<boolean> {
  const id = await getIdentity()
  if (!id) return false
  if (msg.from !== id.edPubHex) return false
  if (msg.recalled) return true // 重复撤回幂等，不重复发事件
  if (Date.now() - msg.ts > RECALL_WINDOW_MS) return false
  const route = msg.kind === 'group'
    ? { groupId: msg.groupId || msg.convId }
    : { toPub: msg.to || (msg.convId === SELF_CONV ? id.edPubHex : msg.convId) }
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.MSG_RECALL, recallTags(msg.id, route), '')
  try { relay.publish(ev) } catch { /* 离线也不影响本机撤回状态 */ }
  msg.recalled = true
  msg.plaintext = ''
  msg.media = undefined
  msg.location = undefined
  await putMessage(msg)
  return true
}

// ---------- 删除单条（仅本机） ----------
/** 只删本机 DB 记录；不通知对方、不发布任何事件。 */
export async function deleteMessageLocal(msg: Message): Promise<void> {
  statusWrites.delete(msg.id)
  await delMessage(msg.id)
}

// ---------- 失败重发：用已存的密文重新发布，不改内容 ----------
export async function retryMessage(msgId: string): Promise<boolean> {
  const id = await getIdentity()
  if (!id) return false
  // 从各会话里找到这条消息（messages 表按 conv 索引，需遍历已知会话）
  const convs = new Set<string>()
  for (const c of await listContacts()) convs.add(c.pubkey)
  for (const g of await listGroupsCompat()) convs.add(g)
  convs.add(SELF_CONV)
  let target: Message | undefined
  for (const conv of convs) {
    const found = (await listMessages(conv)).find(m => m.id === msgId)
    if (found) { target = found; break }
  }
  if (!target) return false
  // 状态写入走合并器；重发事件走同一个出站队列（force 覆盖同内容旧任务，避免重复堆积）。
  queueMessageStatus(target, 'retrying')
  await restoreSendQueue()
  const active = sendQueue.find(t => t.kind === 'event' && t.msg?.id === msgId) as EventTask | undefined
  let ev = active?.ev
  if (!ev) {
    const kind = target.to === id.edPubHex ? EVENT_KIND.SELF_NOTE : (target.kind === 'group' ? EVENT_KIND.GROUP : EVENT_KIND.DM)
    const tags = target.kind === 'group'
      ? [['g', target.groupId || target.convId], ['v', '1']]
      : [['p', target.to || id.edPubHex], ['v', '1']]
    ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, kind, tags, target.ciphertext)
  }
  enqueueEventTask(ev, target, true)
  return true // true = 重试已受理（离线也会入队等 onOpen），不代表已送达
}

// 兼容：列出本地所有群 id（chat.ts 里 groupList 来自 store，这里从 db 取）
async function listGroupsCompat(): Promise<string[]> {
  const { listGroups } = await import('./db')
  return (await listGroups()).map(g => g.id)
}


// ---------- MSG-25 已读回执 ----------
interface ReadReceiptPayload {
  v: '1'
  convId: string
  upTo: string
  ts: number
}

/**
 * 发送已读回执：只对“本机收到的消息”回执。
 * 单聊加密给对方的 xpub；群聊用群钥匙加密。事件号 1038（1034 已被 SHARD_REQ 占用）。
 */
export async function sendReadReceipt(convId: string, upTo: string): Promise<boolean> {
  const id = await getIdentity()
  if (!id || !convId || !upTo) return false
  const target = await getMessage(upTo)
  if (!target || target.convId !== convId) return false
  const ts = Date.now()
  const payload: ReadReceiptPayload = { v: '1', convId, upTo, ts }
  let ev: WireEvent
  if (target.kind === 'dm') {
    if (target.from === id.edPubHex) return false // 不回执自己发的消息
    const contact = await getContact(convId)
    const xpub = contact?.profile?.xpub || ''
    if (!xpub) return false
    ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.MSG_READ,
      [['p', convId], ['v', '1']], await encryptFor(xpub, JSON.stringify(payload)))
  } else {
    const g = await getGroup(convId)
    if (!g || !g.members.some(m => m.pubkey === id.edPubHex)) return false
    ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.MSG_READ,
      [['g', convId], ['v', '1']], await encryptSym(g.key, JSON.stringify(payload)))
  }
  try { relay.publish(ev) } catch { return false }
  return true
}

/** 收到已读回执：验签 → 路由/成员校验 → 目标消息存在 → 单调写入本机已读表。 */
export async function receiveReadReceipt(ev: WireEvent): Promise<boolean> {
  const id = await getIdentity()
  if (!id || ev.kind !== EVENT_KIND.MSG_READ) return false
  if (!await verifyEvent(ev)) return false
  const route = readRoute(ev.tags)
  try {
    let payload: ReadReceiptPayload
    let groupId = ''
    if (route.groupId) {
      groupId = route.groupId
      const g = await getGroup(groupId)
      if (!g || !g.members.some(m => m.pubkey === ev.pub)) return false
      payload = JSON.parse(await decryptSym(g.key, ev.content)) as ReadReceiptPayload
      if (payload?.v !== '1' || payload.convId !== groupId) return false
    } else if (route.to) {
      if (route.to !== id.edPubHex) return false
      const contact = await getContact(ev.pub)
      const xpub = contact?.profile?.xpub || ''
      if (!xpub) return false
      payload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content)) as ReadReceiptPayload
      if (payload?.v !== '1' || payload.convId !== route.to) return false
    } else return false
    const target = await getMessage(payload.upTo)
    const convId = groupId || ev.pub
    if (!target || target.convId !== convId) return false
    // 单聊只能回执我发出的消息；群聊任意群内消息都可作为“读到这里”的锚点。
    if (!groupId && target.from !== id.edPubHex) return false
    const changed = await applyReadReceipt(convId, ev.pub, payload.upTo, target.ts, Number(payload.ts) || ev.created_at * 1000)
    if (changed && typeof window !== 'undefined') {
      try { window.dispatchEvent(new CustomEvent('nochat:read-receipt', { detail: { convId } })) } catch { /* 非浏览器忽略 */ }
    }
    return changed
  } catch { return false }
}

/** 收到消息后补发投递回执：零内容，只带原事件 id，不泄露消息正文。 */
async function publishDeliveryAck(identity: { edSeedHex: string; edPubHex: string }, ev: WireEvent): Promise<void> {
  if (!isMailboxEvent(ev)) return
  const ack = await buildSignedEvent(identity.edSeedHex, identity.edPubHex, EVENT_KIND.MSG_DELIVERED,
    [[TAGS.recipient, ev.pub], [TAGS.event, ev.id], [TAGS.version, '1']], '')
  try { relay.publish(ack) } catch { /* 回执尽力而为，不阻断收件 */ }
}

/** 收到投递回执：只认发给本号、指向本号待投递事件的签名回执。 */
async function receiveDeliveryAck(ev: WireEvent, myPub: string): Promise<void> {
  if (!(await verifyEvent(ev))) return
  const to = ev.tags.find(t => t[0] === TAGS.recipient)?.[1]
  const targetId = ev.tags.find(t => t[0] === TAGS.event)?.[1]
  if (to !== myPub || !targetId) return
  const task = sendQueue.find(t => t.kind === 'event' && t.ev.id === targetId) as EventTask | undefined
  if (!task || !task.msg) return
  if (task.ev.kind === EVENT_KIND.DM && task.msg.to !== ev.pub) return
  if (task.ev.kind === EVENT_KIND.GROUP) {
    const g = await getGroup(task.msg.convId)
    if (!g || !g.members.some(m => m.pubkey === ev.pub)) return
  }
  // 只代表「至少一台设备收到」：不能据此判断同号其他设备也收到，但不能无限重投。
  // 保留同一签名事件做最后一次错峰补投（同号离线端上线会从转话站补拉），之后出队。
  task.deliveredAt = Date.now()
  task.attempts = 0
  task.republishCount = Math.max(task.republishCount || 0, MAILBOX_MAX_REPUBLISH - 1)
  task.nextAttemptAt = Date.now() + 15_000
  persistOutbox()
}

// ---------- 接收事件 ----------
export async function receiveEvent(ev: WireEvent): Promise<Message | null> {
  const id = await getIdentity()
  if (!id) return null

  // 多端同步（方案 §3.1.3）：消息副本 / 自我副本。
  // 必须放在 `ev.pub === myPub → 丢弃` 之前——副本的签名者正是我自己。
  // 自己发的自己别吃：副本带 ['d', myDeviceId]，receiveSelfSync 内部按 deviceId 跳过。
  if (ev.kind === EVENT_KIND.SELF_SYNC) {
    const toTag = ev.tags.find(t => t[0] === 'p')?.[1]
    if (toTag !== id.edPubHex) return null // 不是发给本号的，丢弃
    return receiveSelfSync(ev)
  }

  // 自我副本（旧版 SELF_NOTE 1013）：委托给统一的副本处理路径，保持向后兼容。
  if (ev.kind === EVENT_KIND.SELF_NOTE) {
    const toTag = ev.tags.find(t => t[0] === 'p')?.[1]
    if (ev.pub !== id.edPubHex || toTag !== id.edPubHex) return null // 别人伪造的「我的笔记」丢弃
    return receiveLegacySelfNote(ev, id.edPubHex, id.xSeedHex)
  }

  // 撤回事件：必须验签 + 校验路由；只标记目标消息，不删除记录。
  // 放在“自己发的丢弃”之前：同号其他设备也需要看到本机发出的撤回。
  if (ev.kind === EVENT_KIND.MSG_RECALL) {
    await receiveRecall(ev, id.edPubHex)
    return null
  }

  // 已读回执：不产生消息，只更新本机会话已读表。
  if (ev.kind === EVENT_KIND.MSG_READ) {
    await receiveReadReceipt(ev)
    return null
  }

  if (ev.kind === EVENT_KIND.MSG_DELIVERED) {
    await receiveDeliveryAck(ev, id.edPubHex)
    return null
  }

  // 群控制事件（1040–1044）：验签与权限都在 core/group 内完成，不产生聊天消息。
  if (ev.kind === EVENT_KIND.GROUP_META) { await receiveGroupMeta(ev); return null }
  if (ev.kind === EVENT_KIND.GROUP_NICK) { await receiveGroupNick(ev); return null }
  if (ev.kind === EVENT_KIND.GROUP_DISMISS) { await receiveGroupDismiss(ev); return null }
  if (ev.kind === EVENT_KIND.GROUP_JOIN_REQUEST) { await receiveGroupJoinRequest(ev); return null }
  if (ev.kind === EVENT_KIND.GROUP_JOIN_DECIDE) { await receiveGroupJoinDecide(ev); return null }

  // 资料包：必须放在「自己发的事件丢弃」之前——手机改资料后，同号 PC 也要收到自己的 PROFILE 事件。
  if (ev.kind === EVENT_KIND.PROFILE) {
    await receiveProfile(ev)
    return null
  }
  if (ev.pub === id.edPubHex) return null
  let contentText: string
  let kind: 'dm' | 'group'
  let convId: string

  if (ev.kind === EVENT_KIND.DM) {
    const toTag = ev.tags.find(t => t[0] === 'p')?.[1]
    if (toTag !== id.edPubHex) return null
    // 核心原则「只收通讯录里的人」：陌生人投递一律丢弃。
    // 群钥匙分发也走 DM，发送者必须是通讯录里的人（拉我进群的人必然在通讯录）。
    const fromContact = await getContact(ev.pub)
    if (!fromContact) return null
    contentText = await decryptFrom(id.xSeedHex, ev.content)
    kind = 'dm'; convId = ev.pub
  } else if (ev.kind === EVENT_KIND.GROUP) {
    const gTag = ev.tags.find(t => t[0] === 'g')?.[1]
    const g = gTag ? await getGroup(gTag) : undefined
    if (!g) return null
    contentText = await decryptSym(g.key, ev.content)
    kind = 'group'; convId = gTag!
  } else return null

  let body: MessageBody
  try { body = jsonToBody(contentText) } catch { return null }
  if (body.type === 'group-key') {
    await applyGroupKey(body, ev.pub, id.edPubHex)
    return null
  }
  // 去重：事件 id + clientId + 密文三重保险，重放/回环/重建事件的重复投递只落一条。
  // 注意：seq 由各设备独立生成，不能跨设备比较大小（会误杀），仅作记录与本地排序参考。
  const existing = await listMessages(convId)
  if (existing.some(m => m.id === ev.id || (!!body.clientId && m.clientId === body.clientId) || m.ciphertext === ev.content)) {
    void publishDeliveryAck(id, ev)
    return null
  }
  if (!(await markSeen(convId, 'ev:' + ev.id))) return null
  if (body.clientId && !(await markSeen(convId, 'client:' + body.clientId))) return null
  if (!(await markSeen(convId, 'cipher:' + ev.content))) return null

  const msg: Message = {
    id: ev.id, convId, kind, from: ev.pub,
    type: body.type, plaintext: body.text || '',
    media: body.media ? { mime: body.media.mime, dataUrl: body.media.dataUrl, durationMs: body.media.durationMs, fileName: body.media.fileName, cipher: ev.content } : undefined,
    location: body.location ? { ...body.location } : undefined,
    ciphertext: ev.content, ts: ev.created_at * 1000, status: 'sent', seq: body.seq, clientId: body.clientId,
    replyTo: body.replyTo, forwarded: body.forwarded === true ? true : undefined, forwardFrom: body.forwardFrom
  }
  await putMessage(msg)
  void publishDeliveryAck(id, ev)
  return msg
}

// 收到撤回：验签 → 路由校验 → 找到目标消息 → 标记 recalled（幂等）。
async function receiveRecall(ev: WireEvent, myPub: string): Promise<void> {
  if (!(await verifyEvent(ev))) return
  const route = readRoute(ev.tags)
  if (!route.eventId) return
  const target = await getMessage(route.eventId)
  if (!target || target.recalled) return
  // 只有原作者能撤回自己的消息，防止伪造 e 标签撤回别人的消息。
  if (target.from !== ev.pub) return
  if (route.groupId) {
    if (target.kind !== 'group' || target.convId !== route.groupId) return
    const g = await getGroup(route.groupId)
    if (!g || !g.members.some(m => m.pubkey === ev.pub)) return
  } else if (route.to) {
    if (route.to !== myPub || target.kind !== 'dm') return
    if (ev.pub !== myPub && !(await getContact(ev.pub))) return
  } else {
    return
  }
  target.recalled = true
  target.plaintext = ''
  target.media = undefined
  target.location = undefined
  await putMessage(target)
  // store 不能改（只允许改 ChatView/core），用窗口事件通知当前聊天页即时更新。
  if (typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent('nochat:message-recalled', { detail: { id: target.id, convId: target.convId } })) } catch { /* 非浏览器环境忽略 */ }
  }
}

// 旧版自我副本（SELF_NOTE 1013）：老版本发的笔记仍要能收。
// 去重口径与新路径一致（L1 id / L2 clientId / L3 markSeen），不覆盖老数据。
async function receiveLegacySelfNote(ev: WireEvent, myPub: string, xSeedHex: string): Promise<Message | null> {
  let contentText: string
  try { contentText = await decryptFrom(xSeedHex, ev.content) } catch { return null }
  let body: MessageBody
  try { body = jsonToBody(contentText) } catch { return null }
  // 注意：这里不能做 seq 校验——发送时本机已推进 seq，回环的 seq 会被误判为重放。
  const existing = await listMessages(SELF_CONV)
  if (existing.some(m => m.id === ev.id || (!!body.clientId && m.clientId === body.clientId) || m.ciphertext === ev.content)) return null
  if (body.clientId && !(await markSeen(SELF_CONV, 'sync:' + body.clientId))) return null
  const msg: Message = {
    id: ev.id, convId: SELF_CONV, kind: 'dm', from: myPub, to: myPub,
    type: body.type as Message['type'], plaintext: body.text || '',
    media: body.media ? { mime: body.media.mime, dataUrl: body.media.dataUrl, durationMs: body.media.durationMs, fileName: body.media.fileName, cipher: ev.content } : undefined,
    location: body.location ? { ...body.location } : undefined,
    ciphertext: ev.content, ts: ev.created_at * 1000, status: 'sent', seq: body.seq, clientId: body.clientId,
    replyTo: body.replyTo, forwarded: body.forwarded === true ? true : undefined, forwardFrom: body.forwardFrom
  }
  await putMessage(msg)
  if (typeof body.seq === 'number') await bumpSeqFloor(SELF_CONV, body.seq)
  return msg
}

// 收到群钥匙：首次加入时建群；更新时校验发送者身份与版本号，防重放。
async function applyGroupKey(body: MessageBody, fromPub: string, myPubLocal: string) {
  if (!body.groupId || !body.key) return
  if (await isGroupDismissed(body.groupId)) return
  const proof = (body as MessageBody & { proof?: unknown; keyProof?: unknown }).proof
    ?? (body as MessageBody & { proof?: unknown; keyProof?: unknown }).keyProof
  const g = await getGroup(body.groupId)
  if (!g) {
    // 首次进群必须带合法凭据；旧格式不再凭一条 DM 凭空建群。
    if (!(await verifyGroupKeyProof(proof))) return
    const p = proof as GroupKeyProof
    await putGroup({
      id: body.groupId,
      key: p.key,
      keyVersion: p.keyVersion,
      owner: p.issuer,
      admins: [],
      metaRev: p.metaRev,
      name: typeof (body as unknown as { name?: unknown }).name === 'string' && String((body as unknown as { name?: unknown }).name).trim() ? String((body as unknown as { name?: unknown }).name).trim() : '群聊',
      members: normalizeGroupMembers((body as MessageBody & { members?: unknown }).members, [
        { pubkey: fromPub, invitedBy: fromPub },
        { pubkey: myPubLocal, invitedBy: fromPub }
      ]),
      createdAt: Date.now()
    } as Group)
    return
  }
  const roles = await getGroupRoles(body.groupId, myPubLocal).catch(() => null)
  const authority = {
    groupId: body.groupId,
    owner: roles?.owner || '',
    admins: roles?.admins || [],
    metaRev: roles?.rev || 0
  }
  const result = await applyGroupKeyProof({
    currentKey: g.key,
    currentVersion: g.keyVersion,
    proof,
    authority,
    legacy: { key: body.key, keyVersion: body.keyVersion }
  })
  const incomingMembers = normalizeGroupMembers((body as MessageBody & { members?: unknown }).members, [])
  // 同一把钥匙也可能只是成员表更新：凭据有效时允许补齐成员，否则后入群的人永远看不到先入群的人。
  if (result.status === 'current') {
    const incomingName = typeof (body as unknown as { name?: unknown }).name === 'string' ? String((body as unknown as { name?: unknown }).name).trim() : ''
    if (incomingName && (!g.name || g.name === '群聊')) g.name = incomingName
    if (incomingMembers.length) g.members = incomingMembers
    await putGroup(g)
    return
  }
  if (result.status !== 'applied' || !result.key || !result.keyVersion) return
  const withRoles = g as Group & { owner?: string; admins?: string[]; metaRev?: number }
  withRoles.owner = authority.owner || withRoles.owner
  withRoles.admins = authority.admins
  withRoles.metaRev = authority.metaRev
  g.key = result.key
  g.keyVersion = result.keyVersion
  const incomingName = typeof (body as unknown as { name?: unknown }).name === 'string' ? String((body as unknown as { name?: unknown }).name).trim() : ''
  if (incomingName && (!g.name || g.name === '群聊')) g.name = incomingName
  if (incomingMembers.length) g.members = incomingMembers
  await putGroup(g)
}

/** 群钥匙载荷携带的成员表才是完整成员；缺字段时退回旧的两端列表，防止群成员只剩 2 人。 */
function normalizeGroupMembers(raw: unknown, fallback: Member[]): Member[] {
  if (!Array.isArray(raw)) return fallback
  const out: Member[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const pubkey = String((item as Member).pubkey || '')
    if (!/^[0-9a-fA-F]{64}$/.test(pubkey) || seen.has(pubkey)) continue
    seen.add(pubkey)
    out.push({
      ...(item as Member),
      pubkey,
      invitedBy: String((item as Member).invitedBy || '')
    })
  }
  return out.length ? out : fallback
}

/** 只接受更新的资料，防止 relay 迟到重放的旧资料冲掉新头像/昵称。updatedAt 在签名范围内。 */
export function shouldAcceptProfile(local: { updatedAt?: number } | undefined, incoming: { updatedAt?: number }): boolean {
  if (!local) return true
  return typeof incoming.updatedAt === 'number' && incoming.updatedAt > (local.updatedAt || 0)
}

async function receiveProfile(ev: WireEvent) {
  try {
    const p = JSON.parse(ev.content)
    if (p?.pubkey !== ev.pub || !p?.xpub) return
    const ok = await verify(p.pubkey, p.sig, profileCanonical(p))
    if (!ok) return
    const local = await getProfile(ev.pub)
    if (shouldAcceptProfile(local, p)) {
      await putProfile(p)
      const me = await getIdentity()
      if (me && p.pubkey === me.edPubHex) {
        try { await saveMyProfileSnapshot({ displayName: p.displayName, avatar: p.avatar, bio: p.bio }) } catch { /* ignore */ }
        try { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('nochat:profile-updated', { detail: p })) } catch { /* ignore */ }
      }
      const c = await getContact(ev.pub)
      if (c) { c.profile = p; await putContact(c) }
    }
  } catch { /* ignore bad profile */ }
}

// ---------- 群管理 ----------
export async function createGroup(): Promise<string> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const gid = randomUuid()
  const g: Group = { id: gid, name: '群聊', key: makeGroupKey(), keyVersion: 1, members: [{ pubkey: id.edPubHex, invitedBy: id.edPubHex }], createdAt: Date.now(), owner: id.edPubHex, admins: [], metaRev: 0, joinPolicy: 'confirm' }
  await putGroup(g)
  syncGroupPut(g) // 多端同步：其他端也要有这个群（方案 §3.2.3）
  return gid
}

/** 群钥匙分发必须带签名凭据：否则接收端按 0.8.0 安全线拒收，群聊建不起来。 */
async function sendGroupKeyTo(groupId: string, toPub: string, key: string, keyVersion: number, notice: string, members?: Member[]): Promise<void> {
  const me = await getIdentity()
  const c = await getContact(toPub)
  if (!me || !c?.profile?.xpub) return
  const roles = await getGroupRoles(groupId, me.edPubHex).catch(() => null)
  const proof = await signGroupKeyProof({
    groupId, key, keyVersion, issuer: me.edPubHex,
    metaRev: roles?.rev || 0, ts: Date.now()
  }, { edSeedHex: me.edSeedHex, edPubHex: me.edPubHex })
  const groupNow = await getGroup(groupId)
  const keyBody = {
    v: '1', type: 'group-key', groupId, key, keyVersion, text: notice,
    clientId: randomUuid(), proof,
    ...(groupNow?.name ? { name: groupNow.name } : {}),
    ...(members && members.length ? { members } : {})
  }
  const content = await encryptFor(c.profile.xpub, bodyToJson(keyBody as MessageBody))
  const ev = await buildSignedEvent(me.edSeedHex, me.edPubHex, EVENT_KIND.DM, [['p', toPub], ['v', '1']], content)
  relay.publish(ev)
}
// 拉人：只能从自己通讯录里拉。拉进来的人由我负责。
export async function inviteToGroup(groupId: string, pubkey: string) {
  const me = await getIdentity(); const g = await getGroup(groupId); const c = await getContact(pubkey)
  if (!me || !g || !c) throw new Error('invalid invite')
  if (g.members.some(m => m.pubkey === pubkey)) return
  g.members.push({ pubkey, invitedBy: me.edPubHex })
  if (!g.name || g.name === '群聊') {
    const names: string[] = []
    for (const m of g.members.slice(0, 3)) {
      if (m.pubkey === me.edPubHex) names.push('我')
      else {
        const mc = await getContact(m.pubkey)
        const mp = mc?.profile || await getProfile(m.pubkey)
        if (mp?.displayName) names.push(mp.displayName)
      }
    }
    if (names.length) g.name = names.join('、').slice(0, 30)
  }
  await putGroup(g)
  syncGroupPut(g)
  // 每次成员变化后，给所有成员重发同一钥匙 + 最新成员表：
  // 先入群的人才会看到后入群的人，群不会停在 2 人。
  for (const m of g.members) {
    if (!m.pubkey) continue
    await sendGroupKeyTo(groupId, m.pubkey, g.key, g.keyVersion ?? 1, `【系统】${me.edPubHex.slice(0, 6)} 更新群成员`, g.members)
  }
}

// 踢人：只能踢自己拉进来的人；踢后轮换群密钥并只给留下的人（需重新分发新钥匙）。
export async function kickFromGroup(groupId: string, pubkey: string): Promise<boolean> {
  const me = await getIdentity(); const g = await getGroup(groupId)
  if (!me || !g) return false
  const target = g.members.find(m => m.pubkey === pubkey)
  if (!target || target.pubkey === me.edPubHex) return false // 不能踢自己
  // GRP-18 裁决 8：群主可踢任何成员；普通成员仍只能踢自己拉进来的人，
  // 且普通成员绝不能踢群主/管理员（即使 invitedBy 是自己）。
  const roles = await getGroupRoles(groupId, me.edPubHex).catch(() => null)
  if (!roles?.isOwner) {
    if (pubkey === roles?.owner || roles?.admins.includes(pubkey)) return false
    if (target.invitedBy !== me.edPubHex) return false
  }
  g.members = g.members.filter(m => m.pubkey !== pubkey)
  g.key = makeGroupKey() // 换钥匙：被踢者旧钥匙失效
  const nextVer = (g.keyVersion ?? 1) + 1
  g.keyVersion = nextVer
  await putGroup(g)
  syncGroupPut(g)
  // 给留下的每个成员单独加密分发新钥匙（通过 DM 加密通道）
  for (const m of g.members) {
    if (m.pubkey === me.edPubHex) continue
    await sendGroupKeyTo(groupId, m.pubkey, g.key, nextVer, '【系统】群密钥已更新', g.members)
  }
  return true
}

// 改群名：群主/管理员；走 GROUP_META(1043) 广播给成员，不再只改本机。
export async function renameGroup(groupId: string, name: string): Promise<void> {
  await updateGroupMeta(groupId, { name })
}

// 设群公告：群主/管理员；走 GROUP_META(1043) 广播给成员。
export async function setGroupAnnouncement(groupId: string, text: string): Promise<void> {
  await updateGroupMeta(groupId, { announcement: text })
}

// 退出群：本地删群记录与消息。不通知别人（去中心化：没人当群主，退群是自己的事）。
export async function leaveGroup(groupId: string): Promise<void> {
  const { delGroup, delMessagesByConv } = await import('./db')
  await delGroup(groupId)
  await delMessagesByConv(groupId)
  // 其他端收到 op:'group' act:'del' → 本地删群 → 若正在该群聊天页，返回消息列表并 toast（方案 §6.2）
  syncGroupDel(groupId)
}

// 主动轮换群密钥：换钥匙 + 版本号递增，给每个成员单独加密重发。
export async function rotateGroupKey(groupId: string): Promise<boolean> {
  const me = await getIdentity(); const g = await getGroup(groupId)
  if (!me || !g) return false
  const nextVer = (g.keyVersion ?? 1) + 1
  const newKey = makeGroupKey()
  g.key = newKey; g.keyVersion = nextVer
  await putGroup(g)
  syncGroupPut(g)
  for (const m of g.members) {
    if (m.pubkey === me.edPubHex) continue
    const c = await getContact(m.pubkey)
    if (!c?.profile?.xpub) continue
    const keyBody: MessageBody = { v: '1', type: 'group-key', groupId, key: newKey, keyVersion: nextVer, text: '【系统】群密钥已更新', clientId: randomUuid() }
    const content = await encryptFor(c.profile.xpub, bodyToJson(keyBody))
    const ev = await buildSignedEvent(me.edSeedHex, me.edPubHex, EVENT_KIND.DM, [['p', m.pubkey], ['v', '1']], content)
    relay.publish(ev)
  }
  return true
}

export { listMessages }










