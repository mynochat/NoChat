// 多端同步（方案 §3.1 / §3.2）：SELF_SYNC(1017) 的收发与合并。
//
// 铁律不变：
//  - 无中心、无服务器：同步包和消息副本都只是「加密给自己」的中继事件，中继只见密文 + 路由标签。
//  - 身份 = 12 词：三端装同一份身份，各自持一份密钥；谁能解开这个包，谁就是本号的设备。
//  - 协议向后兼容（protocol=1）：老版本收到 1017 会当未知事件丢弃；新版本仍能收老的 SELF_NOTE(1013)。
//
// 本文件只做三件事：
//  1) publishSelfSync / receiveSelfSync —— 消息副本（op:'msg' | 'note'）
//  2) enqueueSync / flushSyncQueue / receiveSyncPacket —— 通讯录/群/设置/设备清单的增量同步包
//  3) merge* / applySnapshot / bumpSeqFloor —— 合并规则（冲突解决口径全在这里，不许散落到 db.ts）
import {
  getIdentity, listContacts, getContact, putContact, delContact,
  listGroups, getGroup, putGroup, delGroup, delMessagesByConv,
  listRelays, putRelay, getMsgBackupEnabled, setMsgBackupEnabled,
  listDevices, saveDevices, getDeviceId, getProfile, putProfile, getKV, setKV,
  getSyncRev, setSyncRev, maxSyncRev, getPendingSyncOps, savePendingSyncOps, setLastSyncAt,
  putMessage, listMessages, listMessagesByClientId, markSeen, bumpSeqFloor
} from './db'
import { encryptFor, decryptFrom, verify } from './crypto'
import { buildSignedEvent, profileCanonical } from './events'
import { EVENT_KIND } from './types'
import type {
  WireEvent, Contact, Group, DeviceInfo, Message, MessageType, Profile,
  SyncOp, SyncSnapshot, SyncSettingKey, SelfSyncPacket, SelfSyncMsg, SelfSyncNote
} from './types'
import { saveMyProfileSnapshot } from './profile-cache'
import { diag } from './diag'
import { DIST_EVENT_KIND, POST_PLAINTEXT_MAX_BYTES, SHARD_MAX_BYTES, tag } from './distributed-constants'
import { relay } from './relay'
import { getThemePref, setThemePref } from './theme'
import { applyMemberChange, type GroupMemberRecord } from './group-key'
import { randomUuid } from './capabilities'

/** 本机 deviceId 的内存缓存（同步包里几乎每条都要带 device 字段）。 */
let cachedDeviceId = ''

export async function myDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId
  const id = await getDeviceId()
  cachedDeviceId = id || ''
  return cachedDeviceId
}

/** 测试/恢复流程里换了 deviceId 时调用，清掉缓存。 */
export function resetDeviceIdCache() { cachedDeviceId = '' }

/** 会话里我们自己的 conv（自我副本）。与 chat.SELF_CONV 同值，避免循环依赖不 import。 */
const SELF_CONV = 'self'

// 发送失败重试节奏：与 chat.ts 的 RETRY_DELAYS 一致（1s/2s/4s）
const RETRY_DELAYS = [1000, 2000, 4000]

// ============================================================
// 0、归属标记与分片尺寸（05 规格 §2.1.2 / §5.1）
// ============================================================

/** §4.5 合并引擎复用：按 contentHash 去重，同一内容只留一份（只增不改不删）。 */
export async function mergeOwnership<T extends { contentHash: string }>(
  incoming: T[], existing: Array<{ contentHash: string }>
): Promise<T[]> {
  const seen = new Set(existing.map(x => x.contentHash))
  const added: T[] = []
  for (const item of incoming) {
    if (!item?.contentHash || seen.has(item.contentHash)) continue
    seen.add(item.contentHash)
    added.push(item)
  }
  return added
}

/** 分片尺寸硬校验：禁止 64KB/1MiB 旧上限（改为 32KiB/160KiB）。 */
export function assertShardLimits(plainBytes: number, shardBytes: number): void {
  if (shardBytes > SHARD_MAX_BYTES) throw new Error(`分片 ${shardBytes}B 超过 ${SHARD_MAX_BYTES}B（32 KiB）`)
  if (plainBytes > POST_PLAINTEXT_MAX_BYTES) throw new Error(`单帖 ${plainBytes}B 超过 ${POST_PLAINTEXT_MAX_BYTES}B（160 KiB）`)
}

/** 1031/1032/1033 事件识别（同步分发用，kind 常量来自 distributed-constants 的局部表）。 */
export function isDistributedEvent(ev: WireEvent): boolean {
  return ev.kind === DIST_EVENT_KIND.RECOVER_REQ || ev.kind === DIST_EVENT_KIND.RECOVER_RES ||
    ev.kind === DIST_EVENT_KIND.KEEPALIVE
}

// ============================================================
// 一、消息副本（op:'msg' | 'note'）
// ============================================================

export interface SelfSyncMsgInput {
  op: 'msg' | 'note'
  sid: string
  conv: string
  kind: 'dm' | 'group' | 'note'
  from: string
  body: { v: string; type: MessageType | 'group-key'; text?: string; media?: any; clientId: string; seq?: number; replyTo?: string; forwarded?: boolean; forwardFrom?: string }
  orig?: { kind: number; tags: string[][]; content: string }
  ts: number
}

/**
 * 把「我发出去的那条」再给自己留一份，让同号的其他端也能看到。
 * 返回发布出去的 WireEvent（离线时返回 null，由发送端决定是否重试）。
 *
 * 加密：用我自己的 xPubHex —— 只有持同一身份的设备能解开（见 tests/self-note.test.ts）。
 * 签名：用我的身份私钥（证明是本号设备发的）。
 * 标签：[['p', myPub], ['v','1'], ['d', myDeviceId], ['sid', sid]]
 *
 * 注意：副本投递失败（离线）**不阻塞发送**——消息本体已经落库并对外投递，
 * 副本补发由发送端按 RETRY_DELAYS 节奏重试一次（见 chat.ts publishWithRetry）。
 */
// 同一 packet 的重试复用同一事件（同 ev.id/密文）：不再每次重试新建事件，避免多中继重复行。
const selfSyncEventCache = new WeakMap<object, { pub: string; ev: WireEvent }>()
export async function publishSelfSync(packet: SelfSyncMsgInput): Promise<WireEvent | null> {
  const id = await getIdentity()
  if (!id) return null
  let ev: WireEvent | undefined
  const cached = selfSyncEventCache.get(packet as object)
  if (cached && cached.pub === id.edPubHex) ev = cached.ev
  if (!ev) {
    const deviceId = await myDeviceId()
    const content = await encryptFor(id.xPubHex, JSON.stringify(packet))
    ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.SELF_SYNC,
      [['p', id.edPubHex], ['v', '1'], ['d', deviceId], ['sid', packet.sid]], content)
    selfSyncEventCache.set(packet as object, { pub: id.edPubHex, ev })
  }
  if (relay.publish(ev)) return ev
  return null
}

/**
 * 收到一条 SELF_SYNC 事件 → 解包。
 * 失败即丢（不是发给我的 / 伪造的）。返回 null 表示"这条不归我处理"。
 */
export async function openSelfSync(ev: WireEvent): Promise<SelfSyncPacket | null> {
  const id = await getIdentity()
  if (!id) return null
  // 签名者必须是我本人：同号设备共享身份，所以 ev.pub === myPub 是唯一可信来源
  if (ev.pub !== id.edPubHex) return null
  const toTag = ev.tags.find(t => t[0] === 'p')?.[1]
  if (toTag !== id.edPubHex) return null
  let text: string
  try { text = await decryptFrom(id.xSeedHex, ev.content) } catch { return null }
  try {
    const packet = JSON.parse(text)
    if (!packet || typeof packet.op !== 'string') return null
    return packet as SelfSyncPacket
  } catch { return null }
}

/**
 * 收到消息副本（op:'msg' | 'note'）→ 落到本机消息表。
 *
 * 三重去重（方案 §3.1.5），任一命中即丢弃：
 *  L1 事件层：messages 主键 = ev.id（中继重复投递）
 *  L2 业务层：messages.clientId === sid（原始消息 + 副本互相去重 —— 这是本次问题的核心）
 *  L3 同步层：db.markSeen(conv, 'sync:'+sid)（副本重复 / 跨会话同 sid）
 */
// 串行处理所有自我副本：多中继/重试并发到达时，L1/L2/L3 去重与 putMessage 必须原子化，避免多次落库。
let selfSyncInboxChain: Promise<unknown> = Promise.resolve()
export function receiveSelfSync(ev: WireEvent): Promise<Message | null> {
  const run = selfSyncInboxChain.then(() => receiveSelfSyncSerial(ev))
  selfSyncInboxChain = run.catch(() => {})
  return run
}

async function receiveSelfSyncSerial(ev: WireEvent): Promise<Message | null> {
  const id = await getIdentity()
  if (!id) return null
  const packet = await openSelfSync(ev)
  if (!packet || (packet.op !== 'msg' && packet.op !== 'note')) return null
  const p = packet as SelfSyncMsg | SelfSyncNote

  const myDevice = await myDeviceId()
  const dTag = ev.tags.find(t => t[0] === 'd')?.[1]
  // 自己发的自己别吃（防回环）：发送端本机在 putMessage 时已落库，这里直接跳过
  if (dTag && dTag === myDevice) return null
  if (p.from && p.from !== id.edPubHex) return null // 副本只能是"我发的"

  const sid = p.sid || p.body?.clientId
  if (!sid) return null
  const conv = p.conv || SELF_CONV
  const isNote = p.op === 'note' || conv === SELF_CONV
  const kind: Message['kind'] = isNote ? 'dm' : (p.kind === 'group' ? 'group' : 'dm')
  const body = p.body || ({} as any)
  const ts = typeof p.ts === 'number' ? p.ts : ev.created_at * 1000

  // L1：同一事件重复投递
  if ((await listMessages(conv)).some(m => m.id === ev.id)) return null
  // L2：同一件事的两份投递（原始消息 或 另一端的副本）——跨会话全局查，按 clientId
  if ((await listMessagesByClientId(sid)).length) return null
  // L3：同步层环形去重
  if (!(await markSeen(conv, 'sync:' + sid))) return null

  const msg: Message = {
    id: ev.id, convId: conv, kind,
    from: id.edPubHex,                 // 副本来自我的另一台设备 → 标成"我的"，UI 右侧气泡天然正确
    to: kind === 'dm' ? conv : undefined,
    groupId: kind === 'group' ? conv : undefined,
    type: (body.type || 'text') as MessageType,
    plaintext: body.text || '',
    media: body.media
      ? { mime: body.media.mime, dataUrl: body.media.dataUrl, durationMs: body.media.durationMs, fileName: body.media.fileName, cipher: p.orig?.content }
      : undefined,
    location: body.location ? { ...body.location } : undefined,
    ciphertext: p.orig?.content || '',
    ts, status: 'sent',
    seq: typeof body.seq === 'number' ? body.seq : undefined,
    clientId: sid,
    replyTo: body.replyTo,
    forwarded: body.forwarded === true ? true : undefined,
    forwardFrom: body.forwardFrom,
    syncedFrom: dTag || undefined
  }
  await putMessage(msg)
  // 立刻把 seq 水位推高：本机后续发送不能落后于从别端同步来的 seq
  if (typeof body.seq === 'number') await bumpSeqFloor(conv, body.seq)
  return msg
}

// ============================================================
// 二、同步包（contact / group / setting / device / snapshot）
// ============================================================

/** 同步队列（内存）：按 op+key 合并，容量 200，超出丢最旧并置 needsSnapshot。 */
let queue: SyncOp[] = []
let needsSnapshot = false
let lastOnlineSnapshotAt = 0
let lastPeerSnapshotAt = 0
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushing = false
let restorePromise: Promise<void> | null = null
const QUEUE_CAP = 200
const DEBOUNCE_MS = 800

/** 同步 key：同一资源的多次变更只发最后一次（防抖）。 */
function opKey(op: SyncOp): string {
  switch (op.op) {
    case 'contact': return 'contact:' + (op.act === 'put' ? op.entry.pubkey : op.pubkey)
    case 'group': return 'group:' + (op.act === 'put' ? op.entry.id : op.id)
    case 'setting': return 'setting:' + op.key
    case 'device': return 'device:' + op.entry.id
    case 'profile': return 'profile'
    default: return 'other'
  }
}

/** 测试用：清空内存队列与标志位。 */
export function _resetSyncQueue() { queue = []; needsSnapshot = false; flushing = false; restorePromise = null; lastOnlineSnapshotAt = 0; lastPeerSnapshotAt = 0; if (flushTimer) { clearTimeout(flushTimer); flushTimer = null } }

/** 进程启动后把持久化的待发同步包恢复到内存队列；与当前队列按 key 去重合并。 */
export async function restoreSyncQueue(): Promise<void> {
  if (!restorePromise) restorePromise = (async () => {
    const stored = await getPendingSyncOps()
    for (const op of stored) {
      const key = opKey(op)
      if (!queue.some(x => opKey(x) === key)) queue.push(op)
    }
  })()
  return restorePromise
}

/** 当前队列快照（测试/调试用）。 */
export function pendingSyncOps(): SyncOp[] { return queue.slice() }

/**
 * 入队一条同步变更。800ms 防抖，同一 key 只发最后一次。
 * 无连接时只入队，连上后 flushSyncQueue 补发（方案 §3.2.4）。
 */
export function enqueueSync(op: SyncOp, opts: { immediate?: boolean } = {}): void {
  void restoreSyncQueue()
  const key = opKey(op)
  queue = queue.filter(x => opKey(x) !== key)
  queue.push(op)
  if (queue.length > QUEUE_CAP) { queue.splice(0, queue.length - QUEUE_CAP); needsSnapshot = true }
  // 崩溃可恢复：落一份到 kv（不 await，失败不影响主流程）
  void savePendingSyncOps(queue).catch(() => {})
  if (opts.immediate) { void flushSyncQueue(); return }
  if (flushTimer) return
  flushTimer = setTimeout(() => { flushTimer = null; void flushSyncQueue() }, DEBOUNCE_MS)
}

/** 组装全量快照（新设备首次接入 / 离线太久补拉）。 */
export async function buildSnapshot(): Promise<SyncSnapshot> {
  const device = await myDeviceId()
  const id = await getIdentity()
  const profile = id ? await getProfile(id.edPubHex) : undefined
  const cover = await getKV<string>('circle-cover').catch(() => '')
  return {
    op: 'snapshot',
    contacts: await listContacts(),
    groups: await listGroups(),
    settings: {
      theme: getThemePref(),
      msgBackupEnabled: await getMsgBackupEnabled(),
      relays: await listRelays(),
      circleCover: typeof cover === 'string' ? cover : ''
    },
    devices: await listDevices(),
    profile,
    rev: await maxSyncRev(),
    device
  }
}

/** 发一个同步包（加密封装成 SELF_SYNC 事件）。离线返回 false，由调用方决定是否重试。 */
export async function publishSyncPacket(packet: SyncOp | SyncSnapshot): Promise<boolean> {
  const id = await getIdentity()
  if (!id) return false
  const deviceId = await myDeviceId()
  const payload = JSON.stringify(packet)
  const content = await encryptFor(id.xPubHex, payload)
  const sid = randomUuid()
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.SELF_SYNC,
    [['p', id.edPubHex], ['v', '1'], ['d', deviceId], ['sid', sid]], content)
  return relay.publish(ev)
}

/**
 * 冲刷队列：无连接时保留队列等下次；needsSnapshot 时直接发一次全量快照。
 * 失败按 RETRY_DELAYS 指数退避重试。
 */
export async function flushSyncQueue(attempt = 0): Promise<boolean> {
  await restoreSyncQueue()
  if (flushing) return false
  if (!queue.length && !needsSnapshot) return true
  if (!relay.hasConnection()) return false // 连上后由 relay 事件/定时器再次触发
  flushing = true
  try {
    if (needsSnapshot) {
      const ok = await publishSyncPacket(await buildSnapshot())
      if (!ok) throw new Error('snapshot publish failed')
      needsSnapshot = false
      queue = []
      await savePendingSyncOps([])
      return true
    }
    const batch = queue.slice()
    for (const op of batch) {
      const ok = await publishSyncPacket(op)
      if (!ok) throw new Error('sync publish failed')
      // 发出去就出队（发送期间同一 key 可能又被追加，用引用比较避免误删新条目）
      queue = queue.filter(x => x !== op)
    }
    await savePendingSyncOps(queue)
    return true
  } catch {
    if (attempt < RETRY_DELAYS.length) {
      setTimeout(() => { void flushSyncQueue(attempt + 1) }, RETRY_DELAYS[attempt])
    }
    return false
  } finally {
    flushing = false
  }
}

/** 本机上线后调用：补发队列 + 发一次全量快照（让新设备一次补齐）。 */
function snapshotHasData(s: SyncSnapshot): boolean {
  return !!((s.contacts && s.contacts.length) || (s.groups && s.groups.length) || s.profile)
}

export async function syncOnOnline(): Promise<void> {
  if (!relay.hasConnection()) return
  await flushSyncQueue()
  if (Date.now() - lastOnlineSnapshotAt < 60_000) return
  const snap = await buildSnapshot()
  // 空设备绝不发布空快照：新装空 PC 的空快照会污染中继历史。
  if (!snapshotHasData(snap)) return
  lastOnlineSnapshotAt = Date.now()
  await publishSyncPacket(snap)
}

/** 收到别的端上线（DEVICE_ANNOUNCE）：发快照给对方（对方按 rev 合并，不会重复发）。 */
export async function syncOnPeerOnline(): Promise<void> {
  if (!relay.hasConnection()) return
  if (Date.now() - lastPeerSnapshotAt < 3000) return
  const snap = await buildSnapshot()
  if (!snapshotHasData(snap)) return
  lastPeerSnapshotAt = Date.now()
  await publishSyncPacket(snap)
}

/**
 * 收到一个同步包 → 合并进本地。返回是否真的改动了本地数据（store 据此决定 refresh）。
 * 消息副本（op:'msg'/'note'）不在这里处理——那是 chat.receiveEvent 的职责。
 */
export async function receiveSyncPacket(packet: SyncPacketLike): Promise<boolean> {
  if (!packet || typeof packet !== 'object') return false
  const myDevice = await myDeviceId()
  switch (packet.op) {
    case 'contact':
      if (packet.device === myDevice) return false
      return mergeContact(packet)
    case 'group':
      if (packet.device === myDevice) return false
      return mergeGroup(packet)
    case 'setting':
      if (packet.device === myDevice) return false
      return mergeSetting(packet)
    case 'device':
      return mergeDevice(packet)
    case 'profile':
      if (packet.device === myDevice) return false
      return mergeProfile(packet)
    case 'snapshot':
      if (packet.device === myDevice) return false
      return applySnapshot(packet)
    default:
      return false
  }
}

type SyncPacketLike = SyncOp | SyncSnapshot

/** 通用 rev 判据：只有 incoming 更新（且不是自己发的）才接受。 */
export async function shouldAcceptSync(key: string, rev: number, device?: string): Promise<boolean> {
  if (!Number.isFinite(rev)) return false
  if (device && device === await myDeviceId()) return false
  return rev > await getSyncRev(key)
}

/**
 * 联系人合并（方案 §3.2.5）：
 *  - remark：rev 大者赢（相等时比 device 字典序，稳定）
 *  - profile：updatedAt 大者赢（资料自带签名与时间戳，不能被"更新"覆盖成旧的）
 *  - 存在性：删除优先于添加——收到 del 且 rev > addedAt 就删；之后 put 且 rev 更大才加回
 */
export async function mergeContact(op: Extract<SyncOp, { op: 'contact' }>): Promise<boolean> {
  if (op.act === 'put') {
    const key = `contact:${op.entry.pubkey}`
    const local = await getContact(op.entry.pubkey)
    const localRev = await getSyncRev(key)
    const incoming = op.entry
    if (!local) {
      // 本地没有：rev 必须比本机见过的都新才采纳（被删过的会在 del 分支写 rev，这里自然挡住）
      if (!(await shouldAcceptSync(key, op.rev, op.device))) return false
      await putContact(incoming)
      await setSyncRev(key, op.rev)
      return true
    }
    // 本地已有：remark 按 rev 大者赢；profile 按 updatedAt 大者赢（资料自带签名，不能被旧值覆盖）
    let changed = false
    if (op.rev > localRev) {
      const remark = typeof incoming.remark === 'string' ? incoming.remark : local.remark
      if (remark !== local.remark) { local.remark = remark; changed = true }
    }
    if (incoming.profile && (!local.profile || (incoming.profile.updatedAt || 0) > (local.profile.updatedAt || 0))) {
      local.profile = incoming.profile; changed = true
    }
    if (changed) await putContact(local)
    if (op.rev > localRev) await setSyncRev(key, op.rev)
    return changed
  }
  // del：删除优先于添加
  const key = `contact:${op.pubkey}`
  const local = await getContact(op.pubkey)
  const localRev = await getSyncRev(key)
  if (!(await shouldAcceptSync(key, op.rev, op.device))) return false
  await setSyncRev(key, op.rev)
  if (!local) return false
  if (op.rev <= (local.addedAt || 0)) return false // 删除比添加还早 → 不理（避免删了又回来/误删）
  await delContact(op.pubkey)
  return true
}

/**
 * 群合并（方案 §3.2.5）：
 *  - name / announcement：rev 大者赢
 *  - members：并集（多人协作，取并集最不丢信息），del/退群用 rev 保护
 *  - key / keyVersion：keyVersion 大者赢（必须同一套群钥匙，否则消息解不开）
 */
export async function mergeGroup(op: Extract<SyncOp, { op: 'group' }>): Promise<boolean> {
  if (op.act === 'put') {
    const key = `group:${op.entry.id}`
    const local = await getGroup(op.entry.id)
    const incoming = op.entry
    if (!local) {
      if (!(await shouldAcceptSync(key, op.rev, op.device))) return false
      await putGroup(incoming)
      await setSyncRev(key, op.rev)
      return true
    }
    let changed = false
    const localRev = await getSyncRev(key)
    if (op.rev > localRev) {
      if ((incoming.name || '') !== (local.name || '')) { local.name = incoming.name; changed = true }
      if ((incoming.announcement || '') !== (local.announcement || '')) { local.announcement = incoming.announcement; changed = true }
    }
    // 成员合并：加入/移出走墓碑裁决，旧快照不能把被踢成员复活。
    type GroupWithMeta = Group & { memberTombstones?: GroupMemberRecord[] }
    const localWithMeta = local as GroupWithMeta
    const incomingWithMeta = incoming as GroupWithMeta
    let merged = (local.members || []) as GroupMemberRecord[]
    let tombstones = (localWithMeta.memberTombstones || []).slice()
    for (const t of incomingWithMeta.memberTombstones || []) {
      const r = applyMemberChange(merged, {
        groupId: incoming.id, pubkey: t.pubkey, action: 'leave',
        rev: Number(t.rev) || op.rev, actor: t.removedBy, ts: t.removedAt, member: t
      }, tombstones)
      if (r.changed) changed = true
      merged = r.members; tombstones = r.tombstones
    }
    for (const m of (incoming.members || []) as GroupMemberRecord[]) {
      // 已存在且没有墓碑的成员不重复裁决，避免仅因 rev 变大被误判为变更。
      if (merged.some(x => x.pubkey === m.pubkey) && !tombstones.some(x => x.pubkey === m.pubkey)) continue
      const r = applyMemberChange(merged, {
        groupId: incoming.id, pubkey: m.pubkey, action: 'join',
        rev: op.rev, actor: op.device, ts: Number(m.joinedAt) || Date.now(), member: m
      }, tombstones)
      if (r.changed) changed = true
      merged = r.members; tombstones = r.tombstones
    }
    local.members = merged as Group['members']
    localWithMeta.memberTombstones = tombstones
    // 群钥匙：版本号大者赢（防旧钥匙重放）
    if (typeof incoming.keyVersion === 'number' && incoming.keyVersion > (local.keyVersion || 0)) {
      local.key = incoming.key; local.keyVersion = incoming.keyVersion; changed = true
    }
    if (changed) await putGroup(local)
    if (op.rev > localRev) await setSyncRev(key, op.rev)
    return changed
  }
  // del：本机视角的"退出/删除这个群"
  const key = `group:${op.id}`
  if (!(await shouldAcceptSync(key, op.rev, op.device))) return false
  await setSyncRev(key, op.rev)
  if (!(await getGroup(op.id))) return false
  await delGroup(op.id)
  await delMessagesByConv(op.id)
  return true
}

/** 设置合并（方案 §3.2.5）：theme / msgBackupEnabled 按 rev；relays 取并集（按 url 去重，enabled 用 rev 大者）。 */
export async function mergeSetting(op: Extract<SyncOp, { op: 'setting' }>): Promise<boolean> {
  const key = `setting:${op.key}`
  if (!(await shouldAcceptSync(key, op.rev, op.device))) return false
  await setSyncRev(key, op.rev)
  if (op.key === 'theme') {
    const v = op.value
    if (v !== 'system' && v !== 'light' && v !== 'dark') return false
    if (getThemePref() === v) return false
    setThemePref(v, false) // 不再回广播，避免回声
    return true
  }
  if (op.key === 'msgBackupEnabled') {
    const v = !!op.value
    if (await getMsgBackupEnabled() === v) return false
    await setMsgBackupEnabled(v)
    return true
  }
  if (op.key === 'relays') {
    const incoming = Array.isArray(op.value) ? op.value : []
    const local = await listRelays()
    const byUrl = new Map(local.map(r => [r.url, r]))
    let changed = false
    for (const r of incoming) {
      if (!r?.url) continue
      const cur = byUrl.get(r.url)
      if (!cur) { await putRelay({ url: r.url, enabled: r.enabled !== false }); byUrl.set(r.url, r); changed = true }
      else if (!!cur.enabled !== !!r.enabled) { await putRelay({ url: r.url, enabled: !!r.enabled }); changed = true }
    }
    return changed
  }
  if (op.key === 'circleCover') {
    const v = typeof op.value === 'string' && op.value.startsWith('data:image/') ? op.value : ''
    if (!v) return false
    const cur = await getKV<string>('circle-cover').catch(() => '')
    if (cur === v) return false
    await setKV('circle-cover', v)
    return true
  }
  return false
}

/** 本人资料合并：验签 + updatedAt 大者赢；让手机改的头像/昵称同步到 PC/平板。 */
export async function mergeProfile(op: Extract<SyncOp, { op: 'profile' }>): Promise<boolean> {
  const entry = op.entry
  if (!entry || typeof entry.pubkey !== 'string' || typeof entry.sig !== 'string') return false
  try {
    if (!(await verify(entry.pubkey, entry.sig, profileCanonical(entry)))) return false
  } catch { return false }
  const local = await getProfile(entry.pubkey)
  if (local && (local.updatedAt || 0) >= (entry.updatedAt || 0)) return false
  if (!(await shouldAcceptSync('profile', op.rev, op.device))) return false
  await putProfile(entry)
  await saveMyProfileSnapshot({ displayName: entry.displayName, avatar: entry.avatar, bio: entry.bio })
  await setSyncRev('profile', op.rev)
  return true
}

/** 设备清单合并：同一设备取 rev 大者的 status（移出不可被旧数据"复活"）。 */
export async function mergeDevice(op: Extract<SyncOp, { op: 'device' }>): Promise<boolean> {
  const key = `device:${op.entry.id}`
  const incoming = op.entry
  const list = await listDevices()
  const idx = list.findIndex(d => d.id === incoming.id)
  if (idx < 0) {
    list.push(incoming)
    await saveDevices(list)
    await setSyncRev(key, op.rev)
    return true
  }
  const local = list[idx]
  const localRev = Math.max(await getSyncRev(key), local.rev || 0)
  if (op.rev <= localRev) return false
  list[idx] = { ...local, ...incoming, rev: op.rev }
  await saveDevices(list)
  await setSyncRev(key, op.rev)
  return true
}

/**
 * 全量快照合并（方案 §3.2.3）：
 *  - 本机为空（没通讯录/群/设备）→ 直接整体采纳，不需要合并
 *  - 否则逐条走 merge*，按 rev 合并，不会重复发
 */
export async function applySnapshot(snap: SyncSnapshot): Promise<boolean> {
  if (!snap || snap.op !== 'snapshot') return false
  const myDevice = await myDeviceId()
  if (snap.device && snap.device === myDevice) return false
  // 空快照直接忽略：不写 KV、不刷界面，避免历史空快照洪泛拖死同步。
  if (!((snap.contacts && snap.contacts.length) || (snap.groups && snap.groups.length) || snap.profile)) return false
  const contacts = await listContacts()
  const groups = await listGroups()
  const devices = await listDevices()
  const empty = contacts.length === 0 && groups.length === 0 && devices.length === 0

  let changed = false
  const dev = snap.device || ''
  if (empty) {
    for (const c of snap.contacts || []) { await putContact(c); await setSyncRev(`contact:${c.pubkey}`, snap.rev || c.addedAt || 0) }
    for (const g of snap.groups || []) { await putGroup(g); await setSyncRev(`group:${g.id}`, snap.rev || g.createdAt || 0) }
    for (const d of snap.devices || []) { if (d.id !== myDevice) { await saveDevices(mergeDeviceList(await listDevices(), d, snap.rev || d.ts)); await setSyncRev(`device:${d.id}`, snap.rev || d.ts) } }
    changed = (snap.contacts || []).length > 0 || (snap.groups || []).length > 0
  } else {
    for (const c of snap.contacts || []) {
      if (await mergeContact({ op: 'contact', act: 'put', entry: c, rev: snap.rev || c.addedAt || 0, device: dev })) changed = true
    }
    for (const g of snap.groups || []) {
      if (await mergeGroup({ op: 'group', act: 'put', entry: g, rev: snap.rev || g.createdAt || 0, device: dev })) changed = true
    }
    for (const d of snap.devices || []) {
      if (d.id === myDevice) continue
      if (await mergeDevice({ op: 'device', entry: d, rev: snap.rev || d.ts, device: dev })) changed = true
    }
  }
  // 设置：快照里带的都是本机权威值，按 rev 合并（theme 用本机偏好即可，不强推）
  const settings = snap.settings || {}
  if (settings.msgBackupEnabled !== undefined) {
    if (await mergeSetting({ op: 'setting', key: 'msgBackupEnabled', value: settings.msgBackupEnabled, rev: snap.rev || Date.now(), device: dev })) changed = true
  }
  if (Array.isArray(settings.relays)) {
    if (await mergeSetting({ op: 'setting', key: 'relays', value: settings.relays, rev: snap.rev || Date.now(), device: dev })) changed = true
  }
  if (typeof settings.circleCover === 'string' && settings.circleCover.startsWith('data:image/')) {
    if (await mergeSetting({ op: 'setting', key: 'circleCover', value: settings.circleCover, rev: snap.rev || Date.now(), device: dev })) changed = true
  }
  if (snap.profile) {
    if (await mergeProfile({ op: 'profile', entry: snap.profile, rev: snap.rev || snap.profile.updatedAt || Date.now(), device: dev })) changed = true
  }
  await setLastSyncAt(Date.now())
  diag('SNAPSHOT_APPLIED', `contacts=${(snap.contacts || []).length} groups=${(snap.groups || []).length} profile=${snap.profile ? 'yes' : 'no'} changed=${changed ? '1' : '0'}`)
  return changed
}

function mergeDeviceList(list: DeviceInfo[], d: DeviceInfo, rev: number): DeviceInfo[] {
  const idx = list.findIndex(x => x.id === d.id)
  if (idx < 0) return [...list, { ...d, rev }]
  if ((list[idx].rev || 0) >= rev) return list
  const next = list.slice(); next[idx] = { ...list[idx], ...d, rev }; return next
}

// ============================================================
// 三、本机写操作 → 自动广播同步包（供 contacts.ts / chat.ts / theme.ts 调用）
// ============================================================

/** 通讯录变更：put/del 都立即入队。 */
export function syncContactPut(entry: Contact): void {
  const rev = Date.now()
  void myDeviceId().then(device => {
    void setSyncRev(`contact:${entry.pubkey}`, rev)
    enqueueSync({ op: 'contact', act: 'put', entry: { ...entry, addedAt: entry.addedAt || rev }, rev, device })
  })
}
export function syncContactDel(pubkey: string): void {
  const rev = Date.now()
  void myDeviceId().then(device => {
    void setSyncRev(`contact:${pubkey}`, rev)
    enqueueSync({ op: 'contact', act: 'del', pubkey, rev, device })
  })
}

/** 群变更：改名/公告/拉人/踢人/换钥匙都走这里。 */
export function syncGroupPut(entry: Group): void {
  const rev = Date.now()
  void myDeviceId().then(device => {
    void setSyncRev(`group:${entry.id}`, rev)
    enqueueSync({ op: 'group', act: 'put', entry, rev, device })
  })
}
export function syncGroupDel(id: string): void {
  const rev = Date.now()
  void myDeviceId().then(device => {
    void setSyncRev(`group:${id}`, rev)
    enqueueSync({ op: 'group', act: 'del', id, rev, device })
  })
}

/** 本人资料变更：同步给同号其他端（手机改头像/昵称，PC 立即跟随）。 */
export function syncProfilePut(entry: Profile): void {
  const rev = Number(entry.updatedAt) || Date.now()
  void myDeviceId().then(device => {
    void setSyncRev('profile', rev)
    enqueueSync({ op: 'profile', entry, rev, device })
  })
}

/** 设置变更（theme / msgBackupEnabled / relays / circleCover）。 */
export function syncSetting(key: SyncSettingKey, value: any): void {
  const rev = Date.now()
  void myDeviceId().then(device => {
    void setSyncRev(`setting:${key}`, rev)
    enqueueSync({ op: 'setting', key, value, rev, device })
  })
}

/** 设备清单变更（添加/改名/移出）。 */
export function syncDevice(entry: DeviceInfo, rev = Date.now()): void {
  void myDeviceId().then(device => {
    void setSyncRev(`device:${entry.id}`, rev)
    enqueueSync({ op: 'device', entry: { ...entry, rev }, rev, device })
  })
}

export { bumpSeqFloor, SELF_CONV }




