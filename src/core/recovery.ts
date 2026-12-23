// 零操作自动恢复状态机（05 规格 §4.1–§4.6）。
//
// 核心：扫码（IDENTITY_HANDOFF）失败 30 秒或本机没有身份 → **系统自动降级**到输入 12 词
// 身份码 → 1031 RECOVER_REQ 广播 → 持有者 1032 RECOVER_RES 自动回传 → 本机解密并集合并。
// 用户永远不需要自己判断走哪条路。
//
// 删除铁律：本模块不提供任何删除 API；所有合并只 put，从不 del/clear。
import {
  getIdentity, getProfile, putProfile, putContact, putGroup,
  listContacts, listGroups, getSyncRev, setSyncRev, getKV, setKV
} from './db'
import { saveMyProfileSnapshot } from './profile-cache'
import type { StoredIdentity } from './db'
import { deriveIdentity, encryptFor, decryptFrom, sha256Hex } from './crypto'
import { phraseToBytes } from './mnemonic'
import { buildSignedEvent, verifyEvent } from './events'
import type { WireEvent, Contact, Group, Message, Profile } from './types'
import {
  DIST_EVENT_KIND, HANDOFF_FALLBACK_MS, RECOVER_BROADCAST_DELAYS_MS, RECOVER_CONVERGE_MS,
  RECOVER_RATE_LIMIT_SHORT_MS, RECOVER_RATE_LIMIT_SHORT_MAX, RECOVER_RATE_LIMIT_LONG_MS,
  RECOVER_RATE_LIMIT_LONG_MAX, tag
} from './distributed-constants'
import { relay } from './relay'
import { randomUuid } from './capabilities'

/** §4.4 恢复状态。 */
export type RecoverState =
  | 'idle' | 'awaiting_handoff' | 'phrase_entered' | 'phrase_error'
  | 'derived' | 'announcing' | 'collecting' | 'merging'
  | 'partial_ready' | 'partial' | 'complete'
  | 'degraded_empty' | 'failed_offline' | 'failed_no_data'

export interface RecoverSession {
  id: string
  ownerPub: string
  epoch: number                 // 身份代数；线上标签 ep，本地字段 epoch（非 e）
  startedAt: number
  state: RecoverState
  rounds: number
  nextRoundAt: number
  pagesAsked: number
  received: { events: number; bytes: number; holders: string[] }
  merged: { contacts: number; groups: number; posts: number; messages: number }
  lastError?: { code: string; at: number }
  completedAt?: number
  keys?: StoredIdentity         // 临时派生身份：确认前不落盘
  phrase?: string
}

export interface RecoveryProgress {
  stage: RecoverState
  /** 已真实广播的 1031 轮数 */
  roundsSent: number
  /** 已真实收到的 1032 回传事件数 */
  responsesReceived: number
  /** 已真实写入的新联系人/群数量（不含消息） */
  contacts: number
  groups: number
}

export interface RecoveryHooks {
  onState?(s: RecoverState, session: RecoverSession): void
  onProgress?(p: RecoveryProgress): void
  onError?(e: { code: string; message: string; actions: string[] }): void
}

export interface BackupPayload {
  v: 1 | 2
  contacts: Contact[]
  groups: Group[]
  messages?: Message[]
  profile?: Profile
  circleCover?: string
  ts: number
}

const newSession = (): RecoverSession => ({
  id: randomUuid(), ownerPub: '', epoch: 1, startedAt: Date.now(), state: 'idle', rounds: 0,
  nextRoundAt: 0, pagesAsked: 0, received: { events: 0, bytes: 0, holders: [] },
  merged: { contacts: 0, groups: 0, posts: 0, messages: 0 }
})

/** §4.4 合法迁移表；非法跳转抛错（D-09）。 */
const TRANSITIONS: Record<RecoverState, RecoverState[]> = {
  idle: ['awaiting_handoff', 'phrase_entered'],
  awaiting_handoff: ['phrase_entered'],
  phrase_entered: ['derived', 'phrase_error'],
  phrase_error: ['phrase_entered'],
  derived: ['announcing'],
  announcing: ['collecting', 'degraded_empty', 'failed_offline'],
  collecting: ['merging', 'degraded_empty', 'failed_no_data'],
  merging: ['partial_ready', 'partial', 'complete'],
  partial_ready: ['partial', 'complete'],
  partial: ['complete'],
  complete: [],
  degraded_empty: ['collecting', 'merging', 'failed_no_data'],
  failed_offline: ['phrase_entered'],
  failed_no_data: ['phrase_entered']
}

export function assertTransition(from: RecoverState, to: RecoverState): void {
  if (from === to) return
  if (!TRANSITIONS[from]?.includes(to)) throw new Error(`非法恢复状态迁移: ${from} -> ${to}`)
}
export function allStates(): RecoverState[] { return Object.keys(TRANSITIONS) as RecoverState[] }
export function nextStates(s: RecoverState): RecoverState[] { return TRANSITIONS[s] || [] }


type Timer = ReturnType<typeof setTimeout>
const sessions = new Map<string, RecoverSession>()
const timers = new Map<string, Timer[]>()
const requestLog = new Map<string, number[]>()

function addTimer(id: string, fn: () => void, ms: number): void {
  const t = setTimeout(fn, ms)
  const list = timers.get(id) || []
  list.push(t)
  timers.set(id, list)
}
function clearTimers(id: string): void {
  for (const t of timers.get(id) || []) clearTimeout(t)
  timers.delete(id)
}
function emitProgress(s: RecoverSession, hooks: RecoveryHooks): void {
  hooks.onProgress?.({
    stage: s.state, roundsSent: s.rounds, responsesReceived: s.received.events,
    contacts: s.merged.contacts, groups: s.merged.groups
  })
}
function enter(s: RecoverSession, state: RecoverState, hooks: RecoveryHooks): void {
  assertTransition(s.state, state)
  s.state = state
  hooks.onState?.(state, s)
  emitProgress(s, hooks)
  sessions.set(s.id, s)
}

/** 记录一次实际发出的请求（broadcastRound 调用）。测试可直接注入以验证 10min/24h 双窗口。 */
export function recordRecoveryRequest(ownerPub: string, now = Date.now()): void {
  const log = requestLog.get(ownerPub) || []
  log.push(now)
  requestLog.set(ownerPub, log)
}

/** 请求限速：10 min ≤3 次 / 24 h ≤20 次（§4.3.1）。 */
export function rateLimitAllows(ownerPub: string, now = Date.now()): boolean {
  const all = (requestLog.get(ownerPub) || []).filter(t => now - t < RECOVER_RATE_LIMIT_LONG_MS)
  const recent = all.filter(t => now - t < RECOVER_RATE_LIMIT_SHORT_MS)
  requestLog.set(ownerPub, all)
  return recent.length < RECOVER_RATE_LIMIT_SHORT_MAX && all.length < RECOVER_RATE_LIMIT_LONG_MAX
}

/**
 * 入口自动选择：无身份且未给词 → 等扫码 30 s → 自动降级到 phrase_entered；
 * 给词或扫码成功直接继续。上层永远不用自己判断该走哪条。
 * autoBroadcast=false 供状态机单测隔离网络。
 */
export async function startRecoveryFlow(opts: {
  phrase?: string
  hooks?: RecoveryHooks
  handoffSignals?: Array<'handoff_ok' | 'timeout'>
  autoBroadcast?: boolean
  waitForRelayMs?: number
} = {}): Promise<RecoverSession> {
  const hooks = opts.hooks || {}
  const s = newSession()
  sessions.set(s.id, s)
  hooks.onState?.('idle', s)
  enter(s, 'awaiting_handoff', hooks)

  if (opts.handoffSignals?.includes('handoff_ok')) return s // 扫码成功：身份由 handoff 路径落盘

  if (opts.phrase) {
    return submitPhrase(s.id, opts.phrase, hooks, opts)
  }
  // 扫码 30 秒无应答 → 自动切到输入身份码；不让用户判断。
  addTimer(s.id, () => {
    if (s.state === 'awaiting_handoff') {
      enter(s, 'phrase_entered', hooks)
      hooks.onError?.({
        code: 'HANDOFF_TIMEOUT', message: '扫码没有等到旧设备回应，已自动切换到输入 12 词身份码。',
        actions: ['输入身份码', '重试扫码']
      })
    }
  }, HANDOFF_FALLBACK_MS)
  return s
}

/** 扫码成功：取消自动降级定时器。 */
export function notifyHandoffSuccess(sessionId: string): void {
  const s = sessions.get(sessionId)
  if (s?.state === 'awaiting_handoff') clearTimers(sessionId)
}

/** 提交 12 词：错词 → phrase_error 且不广播；正确 → derived → announcing。 */
export async function submitPhrase(
  sessionId: string, phrase: string, hooks: RecoveryHooks = {},
  opts: { autoBroadcast?: boolean; waitForRelayMs?: number } = {}
): Promise<RecoverSession> {
  const s = sessions.get(sessionId)
  if (!s) throw new Error('恢复会话不存在')
  if (s.state === 'awaiting_handoff') clearTimers(s.id)
  if (s.state !== 'phrase_entered' && s.state !== 'phrase_error' &&
      s.state !== 'failed_offline' && s.state !== 'failed_no_data') {
    enter(s, 'phrase_entered', hooks)
  } else if (s.state !== 'phrase_entered') {
    enter(s, 'phrase_entered', hooks)
  }

  let seed: Uint8Array
  try { seed = phraseToBytes(phrase) } catch {
    enter(s, 'phrase_error', hooks)
    hooks.onError?.({ code: 'PHRASE_ERROR', message: '要 12 个词，用空格隔开。少一个都不行。', actions: ['重新输入'] })
    return s
  }
  const keys = await deriveIdentity(seed)
  s.phrase = phrase.trim()
  s.keys = { ...keys, recoveryConfirmed: true, createdAt: Date.now() }
  s.ownerPub = keys.edPubHex
  s.epoch = 1
  enter(s, 'derived', hooks)
  await announce(s, hooks, opts)
  return s
}

/** derived → announcing → (无中继 8 s) failed_offline / 首轮广播。 */
export async function announce(
  s: RecoverSession, hooks: RecoveryHooks,
  opts: { autoBroadcast?: boolean; waitForRelayMs?: number } = {}
): Promise<void> {
  enter(s, 'announcing', hooks)
  const connected = await relay.waitForConnection(opts.waitForRelayMs ?? 8000)
  if (!connected) {
    enter(s, 'failed_offline', hooks)
    hooks.onError?.({
      code: 'RELAY_OFFLINE', message: '现在连不上任何转话站，所以暂时找不回。',
      actions: ['检查网络（切换 Wi-Fi / 移动数据）', '在「我 → 设置 → 转话站」添加一个国内可用的', '用离线种子打开']
    })
    return
  }
  if (opts.autoBroadcast === false) { enter(s, 'collecting', hooks); return }
  await broadcastRound(s, hooks)
}

/** 1031 RECOVER_REQ；首轮 1 s 内发出，之后 20 s / 90 s 两轮。 */
export async function broadcastRound(s: RecoverSession, hooks: RecoveryHooks): Promise<void> {
  if (!rateLimitAllows(s.ownerPub)) {
    s.lastError = { code: 'RATE_LIMITED', at: Date.now() }
    hooks.onError?.({ code: 'RATE_LIMITED', message: '找回请求太频繁，请稍后再试。', actions: ['稍后重试'] })
    return
  }
  const now = Date.now()
  recordRecoveryRequest(s.ownerPub, now)

  const nonce = toB64url(crypto.getRandomValues(new Uint8Array(16)))
  const ev = await buildSignedEvent(
    s.keys!.edSeedHex, s.ownerPub, DIST_EVENT_KIND.RECOVER_REQ,
    [['o', s.ownerPub], ['ep', String(s.epoch)], ['v', '1'], ['n', nonce], ['t', String(Math.floor(now / 1000))]],
    JSON.stringify({ v: 1, want: ['contacts', 'groups'], page: 0, bloomHint: '', sigProof: 'event-signature' })
  )
  relay.publish(ev)
  s.rounds++
  s.nextRoundAt = s.startedAt + (RECOVER_BROADCAST_DELAYS_MS[s.rounds] || 0)
  sessions.set(s.id, s)
  if (s.state !== 'collecting') enter(s, 'collecting', hooks)

  // 30 s 无应答 → degraded_empty（身份可用、通讯录为空），后台继续找至 5 min。
  addTimer(s.id, () => {
    if ((s.state === 'collecting' || s.state === 'degraded_empty') && s.received.events === 0) {
      enter(s, 'degraded_empty', hooks)
      hooks.onError?.({ code: 'NO_DATA_YET', message: '暂时没找到你的通讯录，后台还在继续找。', actions: ['查看还差什么'] })
    }
  }, 30000)

  if (s.rounds < 3) {
    const at = s.startedAt + RECOVER_BROADCAST_DELAYS_MS[s.rounds]
    addTimer(s.id, () => {
      if (s.state === 'collecting' || s.state === 'degraded_empty') {
        if (s.state === 'degraded_empty') enter(s, 'collecting', hooks)
        void broadcastRound(s, hooks)
      }
    }, Math.max(0, at - Date.now()))
  }
  addTimer(s.id, () => {
    if ((s.state === 'collecting' || s.state === 'degraded_empty') && s.received.events === 0) {
      enter(s, 'failed_no_data', hooks)
      hooks.onError?.({
        code: 'NO_DATA',
        message: '现在网络里没有任何节点存着你的数据。可能是好友都不在线，或者转话站里的副本已经过期（保留 7 天）。',
        actions: ['让一位好友打开 NoChat', '打开你以前用过的设备', '换一个转话站再试']
      })
    }
  }, Math.max(0, s.startedAt + RECOVER_CONVERGE_MS - Date.now()))
}

function toB64url(u: Uint8Array): string {
  return btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * 持有者侧：1031 → 验签 → 确认本地确实持有该 owner 数据 → 1032 回传。
 * INV-7：只发给 ["p", ownerPub]，不广播；无数据者沉默；只增不改不删。
 */
export async function handleRecoverReq(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== DIST_EVENT_KIND.RECOVER_REQ) return false
  if (!(await verifyEvent(ev))) return false
  const ownerPub = tag(ev.tags, 'o')
  if (!ownerPub) return false
  const identity = await getIdentity()
  if (!identity) return false

  const mine = identity.edPubHex === ownerPub
  const contacts = await listContacts()
  const groups = await listGroups()
  const hasData = mine || contacts.some(c => c.pubkey === ownerPub) ||
    groups.some(g => g.members.some(m => m.pubkey === ownerPub))
  if (!hasData) return false

  // 加密给请求者 xpub：本机备份用自己 xPub；好友的资料缓存里有对方 xpub 才能回传。
  const xpub = mine ? identity.xPubHex : (await getProfile(ownerPub))?.xpub
  if (!xpub) return false
  const payload: BackupPayload = { v: 1, contacts, groups, ts: Date.now() }
  const content = await encryptFor(xpub, JSON.stringify(payload))
  const nonce = tag(ev.tags, 'n') || ev.id
  const hash = (await sha256Hex(JSON.stringify(payload))).slice(0, 16)
  const res = await buildSignedEvent(identity.edSeedHex, identity.edPubHex, DIST_EVENT_KIND.RECOVER_RES,
    [['o', ownerPub], ['p', ownerPub], ['v', '1'], ['n', nonce], ['ep', tag(ev.tags, 'ep') || '1'],
     ['h', hash], ['r', mine ? 'author' : 'recipient'], ['x', String(Math.floor(Date.now() / 1000) + 604800)]],
    content)
  relay.publish(res)
  return true
}

/** 恢复方侧：1032 → 验签 → 解密 → 并集合并联系人/群（只增不改不删；不合并消息）。 */
export async function handleRecoverRes(ev: WireEvent, hooks: RecoveryHooks = {}): Promise<boolean> {
  if (ev.kind !== DIST_EVENT_KIND.RECOVER_RES) return false
  if (!(await verifyEvent(ev))) return false
  const identity = await getIdentity()
  if (!identity) return false
  const to = tag(ev.tags, 'p')
  if (to && to !== identity.edPubHex) return false
  let payload: BackupPayload
  try { payload = JSON.parse(await decryptFrom(identity.xSeedHex, ev.content)) } catch { return false }
  if (!Array.isArray(payload.contacts)) return false

  const s = Array.from(sessions.values()).find(x => x.ownerPub === identity.edPubHex &&
    ['collecting', 'merging', 'degraded_empty'].includes(x.state))
  const merged = await applyBackupPayload(payload)
  if (s) {
    s.received.events++
    s.received.bytes += ev.content.length
    if (!s.received.holders.includes(ev.pub)) s.received.holders.push(ev.pub)
    s.merged.contacts += merged.contacts
    s.merged.groups += merged.groups
    if (s.state !== 'merging') enter(s, 'merging', hooks)
    const total = s.merged.contacts + s.merged.groups
    if (total > 0) {
      if (s.state === 'merging') enter(s, s.merged.contacts > 0 ? 'partial_ready' : 'partial', hooks)
      else if (s.state === 'partial_ready' || s.state === 'partial') {
        if (s.state === 'partial_ready' && s.merged.contacts === 0) enter(s, 'partial', hooks)
      }
    }
    emitProgress(s, hooks)
  }
  return true
}

/**
 * 备份关系并集合并：同一 pubkey/id 只写一次；只 put，不 del、不 clear。
 * 历史消息不参与恢复（messages 恒为 0）。
 */
export async function applyBackupPayload(payload: BackupPayload): Promise<{ contacts: number; groups: number; messages: number }> {
  let c = 0, g = 0, m = 0
  const haveC = new Set((await listContacts()).map(x => x.pubkey))
  const haveG = new Set((await listGroups()).map(x => x.id))
  for (const entry of payload.contacts || []) {
    if (!entry?.pubkey || haveC.has(entry.pubkey)) continue
    const rev = entry.addedAt || Date.now()
    if (rev < await getSyncRev(`contact:${entry.pubkey}`)) continue
    await putContact(entry)
    await setSyncRev(`contact:${entry.pubkey}`, rev)
    haveC.add(entry.pubkey); c++
  }
  for (const entry of payload.groups || []) {
    if (!entry?.id || haveG.has(entry.id)) continue
    const rev = entry.createdAt || Date.now()
    if (rev < await getSyncRev(`group:${entry.id}`)) continue
    await putGroup(entry)
    await setSyncRev(`group:${entry.id}`, rev)
    haveG.add(entry.id); g++
  }
  // 本人资料与圈子封面也随备份恢复（加密载荷，只有本人能解）；历史消息一律不合并。
  if (payload.profile && payload.profile.pubkey) {
    await putProfile(payload.profile)
    await saveMyProfileSnapshot({ displayName: payload.profile.displayName, avatar: payload.profile.avatar, bio: payload.profile.bio })
  }
  if (typeof payload.circleCover === 'string' && payload.circleCover.startsWith('data:image/')) {
    const cur = await getKV<string>('circle-cover').catch(() => '')
    if (cur !== payload.circleCover) await setKV('circle-cover', payload.circleCover)
  }
  return { contacts: c, groups: g, messages: m }
}

/** 取消恢复：只清定时器，绝不清数据。 */
export function cancelRecovery(sessionId: string): void {
  clearTimers(sessionId)
  sessions.delete(sessionId)
}
export function getSession(id: string): RecoverSession | undefined { return sessions.get(id) }




