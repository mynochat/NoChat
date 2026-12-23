// IndexedDB 本地存储（idb）。所有密钥、通讯录、群、消息密文只存本机。
// 身份码只恢复 identity / contacts / groups / relays；messages 不进身份码。
import { openDB, deleteDB, DBSchema, IDBPDatabase } from 'idb'
import { sha256Hex, encryptSym, decryptSym, toB64 } from './crypto'
import { defaultRelays } from './config'
import { loadRelaySeed } from './relay-seed.generated'
import type { IdentityKeys, Contact, Group, Message, RelayConfig, Profile, FriendRequest, DeviceInfo, SyncOp } from './types'

export interface StoredIdentity extends IdentityKeys {
  recoveryConfirmed: boolean
  createdAt: number
  seedHash?: string   // seedHex 的 SHA-256，读取时校验完整性（老数据没有则首次读取补写）
}

interface NoChatDB extends DBSchema {
  kv: { key: string; value: any }
  contacts: { key: string; value: Contact }
  groups: { key: string; value: Group }
  messages: { key: string; value: Message; indexes: { 'by-conv': string; 'by-ts': number; 'by-clientid': string } }
  relays: { key: string; value: RelayConfig }
  profiles: { key: string; value: Profile }
}

// v3：多端同步（SELF_SYNC）——messages 增加 by-clientid 索引（L2 去重，避免全量扫会话）；
// kv 增加 sync-rev / sync-pending / msg-seq 水位（见 sync.ts）。upgrade 里只做同步建索引，
// 不在 upgrade 事务里异步回填（upgrade 回调同步结束即提交，异步会 TransactionInactiveError）。
export const DB_VERSION = 3

let dbp: Promise<IDBPDatabase<NoChatDB>> | null = null
function openNoChatDb() {
  return openDB<NoChatDB>('nochat', DB_VERSION, {
    upgrade(d, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        d.createObjectStore('kv')
        d.createObjectStore('contacts', { keyPath: 'pubkey' })
        d.createObjectStore('groups', { keyPath: 'id' })
        const m = d.createObjectStore('messages', { keyPath: 'id' })
        m.createIndex('by-conv', 'convId')
        m.createIndex('by-ts', 'ts')
        d.createObjectStore('relays', { keyPath: 'url' })
        d.createObjectStore('profiles', { keyPath: 'pubkey' })
      }
      if (oldVersion < 3) {
        tx.objectStore('messages').createIndex('by-clientid', 'clientId')
      }
    }
  })
}

function db() {
  if (!dbp) {
    dbp = (async () => {
      let d = await openNoChatDb()
      // 自愈（0.8.28）：曾被旧迁移写成「v3 但没有任何表」的坏库 → 删掉重建，避免所有读写永久失败
      if (!d.objectStoreNames.contains('kv') || !d.objectStoreNames.contains('messages')) {
        try { d.close() } catch { /* ignore */ }
        try { await deleteDB('nochat') } catch { /* ignore */ }
        d = await openNoChatDb()
      }
      return d
    })()
    dbp.catch(() => { dbp = null })
  }
  return dbp
}

/** 数据迁移：在 app 启动、db 打开后调用。幂等，可重复执行。 */
export async function runMigrations(): Promise<{ groups: number; messages: number }> {
  const d = await db()
  let g0 = 0, m0 = 0

  // 群：补 name / announcement 默认字段（老数据没有）
  const groupsTx = d.transaction('groups', 'readwrite')
  const allGroups = await groupsTx.store.getAll()
  for (const g of allGroups as any[]) {
    let changed = false
    if (typeof g.name !== 'string') { g.name = '群聊'; changed = true }
    if (typeof g.announcement !== 'string') { g.announcement = ''; changed = true }
    if (changed) { await groupsTx.store.put(g); g0++ }
  }
  await groupsTx.done

  // 消息：补 clientId（用旧 id 兜底）/ seq（按会话递增）
  const msgsTx = d.transaction('messages', 'readwrite')
  const allMsgs = await msgsTx.store.getAll()
  const seqByConv: Record<string, number> = {}
  for (const m of allMsgs as any[]) {
    let changed = false
    if (!m.clientId) { m.clientId = m.id; changed = true }
    if (typeof m.seq !== 'number') {
      seqByConv[m.convId] = (seqByConv[m.convId] || 0) + 1
      m.seq = seqByConv[m.convId]; changed = true
    }
    if (changed) { await msgsTx.store.put(m); m0++ }
  }
  await msgsTx.done

  // 同步水位：老数据从没写过 sync-rev，用本地数据的时间戳初始化一次，避免首次 snapshot 把
  // 别端更旧的数据当成"更新"覆盖回来（只补缺失的 key，已有水位不动，幂等）。
  const revMap = await getSyncRevMap()
  let revChanged = false
  for (const c of await listContacts()) {
    const k = `contact:${c.pubkey}`
    if (revMap[k] === undefined) { revMap[k] = c.addedAt || 0; revChanged = true }
  }
  for (const g of await listGroups()) {
    const k = `group:${g.id}`
    if (revMap[k] === undefined) { revMap[k] = g.createdAt || 0; revChanged = true }
  }
  if (revChanged) await (await db()).put('kv', revMap, 'sync-rev')

  return { groups: g0, messages: m0 }
}

// 通用 kv 读写（circle 等 L6 模块用；不升级 DB schema、不进身份码）。
export async function getKV<T>(key: string): Promise<T | undefined> {
  return (await db()).get('kv', key) as T | undefined
}
export async function setKV<T>(key: string, value: T): Promise<void> {
  await (await db()).put('kv', value, key)
}
export async function delKV(key: string): Promise<void> {
  await (await db()).delete('kv', key)
}
/** 列出指定前缀的全部 kv 项（遇见临时对话等按前缀分组的本地数据用）。 */
export async function listKVEntries<T>(prefix: string): Promise<Array<{ key: string; value: T }>> {
  const d = await db()
  const keys = await d.getAllKeys('kv')
  const out: Array<{ key: string; value: T }> = []
  for (const key of keys) {
    if (!String(key).startsWith(prefix)) continue
    const value = await d.get('kv', key) as T | undefined
    if (value !== undefined) out.push({ key: String(key), value })
  }
  return out
}

// 聊天记录备份默认开启且不可关闭（老板口径：默认都是要备份的）。
// 保留 setMsgBackupEnabled 以兼容既有调用方，但读取恒为 true。
export async function setMsgBackupEnabled(_enabled: boolean): Promise<void> { void _enabled }
export async function getMsgBackupEnabled(): Promise<boolean> { return true }

// 清理旧版主副设备模型留下的控制密钥类数据（三端平等后不再需要）。
// 只删 kv 里的遗留键，不动身份/通讯录/消息；幂等，可每次启动调用。
export async function purgeLegacyControlKeys(): Promise<void> {
  const d = await db()
  for (const k of ['device-control', 'trusted-control-pub', 'login-nonce']) await d.delete('kv', k)
  // 旧的「已撤销」标记语义已变（全屏锁死 → 软下线），读一次迁移到新键后删掉
  const legacyRevoked = await d.get('kv', 'device-revoked')
  if (legacyRevoked) await d.put('kv', true, 'device-removed')
  await d.delete('kv', 'device-revoked')
}

// --- identity ---
// #986 P2：同步身份提示（localStorage），供 router 在 store.init() 完成前判断「已登录」——
// 已装 PWA 冷启直接落主壳，不再先跳 /add-device?role=new 再纠回。真值仍以 IndexedDB 为准。
const IDENTITY_HINT_KEY = 'nochat:has-identity'
function setIdentityHint(on: boolean) {
  try {
    if (typeof localStorage === 'undefined') return
    if (on) localStorage.setItem(IDENTITY_HINT_KEY, '1')
    else localStorage.removeItem(IDENTITY_HINT_KEY)
  } catch { /* 隐私模式等忽略 */ }
}
export function readIdentityHint(): boolean {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(IDENTITY_HINT_KEY) === '1' } catch { return false }
}
export async function saveIdentity(id: StoredIdentity) {
  const full = { ...id, seedHash: await sha256Hex(id.seedHex) }
  ;(await db()).put('kv', full, 'identity')
  setIdentityHint(true)
}
export async function getIdentity(): Promise<StoredIdentity | undefined> {
  const id = await (await db()).get('kv', 'identity')
  if (!id) { setIdentityHint(false); return undefined }
  // 老数据没有摘要 → 补写一个；有摘要但校验不过 → 身份被篡改，拒绝使用
  if (!id.seedHash) { id.seedHash = await sha256Hex(id.seedHex); await (await db()).put('kv', id, 'identity') }
  else if (id.seedHash !== await sha256Hex(id.seedHex)) throw new Error('身份数据校验失败，可能被篡改')
  setIdentityHint(true)
  return id
}
/** 显式校验种子完整性（UI 在展示身份码前调用）。 */
export async function verifyIdentityIntegrity(): Promise<boolean> {
  const id = await (await db()).get('kv', 'identity')
  if (!id?.seedHex) return false
  const expect = id.seedHash || await sha256Hex(id.seedHex)
  return expect === await sha256Hex(id.seedHex)
}
export async function setRecoveryConfirmed(v: boolean) {
  const d = await db(); const id = await d.get('kv', 'identity'); if (id) { id.recoveryConfirmed = v; await d.put('kv', id, 'identity') }
}
/** 测试专用：关掉单例连接（migration 测试要以 v2 重建旧库）。生产代码别调。 */
export async function closeForTest(): Promise<void> {
  if (dbp) { const d = await dbp; d.close(); dbp = null }
}

export async function clearAll() { const d = await db(); for (const s of ['kv','contacts','groups','messages','relays','profiles'] as const) await d.clear(s); setIdentityHint(false) }

// --- contacts ---
export async function putContact(c: Contact) { (await db()).put('contacts', c) }
export async function getContact(pubkey: string) { return (await db()).get('contacts', pubkey) }
export async function listContacts(): Promise<Contact[]> { return (await db()).getAll('contacts') }
export async function delContact(pubkey: string) { (await db()).delete('contacts', pubkey) }
export async function clearContacts(): Promise<void> { await (await db()).clear('contacts') }

// --- groups ---
export async function putGroup(g: Group) { (await db()).put('groups', g) }
export async function getGroup(id: string) { return (await db()).get('groups', id) }
export async function listGroups(): Promise<Group[]> { return (await db()).getAll('groups') }
export async function delGroup(id: string) { (await db()).delete('groups', id) }
export async function clearGroups(): Promise<void> { await (await db()).clear('groups') }

// --- messages ---
export async function putMessage(m: Message) { (await db()).put('messages', m) }
export async function getMessage(id: string) { return (await db()).get('messages', id) }
// 排序口径（方案 §3.3）：ts 为唯一排序依据；同 ts 时按 clientId 字典序稳定排序，
// 避免两台设备同一秒发消息时顺序抖动。
export async function listMessages(convId: string): Promise<Message[]> {
  const d = await db()
  const all = await d.getAllFromIndex('messages', 'by-conv', convId)
  return all.sort((a, b) => a.ts - b.ts || String(a.clientId || a.id).localeCompare(String(b.clientId || b.id)))
}
/** 按 clientId 查消息（L2 去重：同一件事的原始投递与跨端副本要认成同一条）。 */
export async function listMessagesByClientId(clientId: string): Promise<Message[]> {
  if (!clientId) return []
  const d = await db()
  return d.getAllFromIndex('messages', 'by-clientid', clientId)
}
export async function delMessage(id: string) { (await db()).delete('messages', id) }
export async function clearMessages(): Promise<void> { await (await db()).clear('messages') }
export async function delMessagesByConv(convId: string): Promise<void> {
  const d = await db()
  const tx = d.transaction('messages', 'readwrite')
  const items = await tx.store.index('by-conv').getAllKeys(convId)
  for (const k of items) await tx.store.delete(k)
  await tx.done
}
/**
 * 测试专用：模拟切换到一台**全新的空设备**——本机消息、seq 水位、去重集合全部清空。
 * 单库测试里切换 deviceId 时必须显式调用：真实场景下新设备本地什么都没有，
 * 否则上一台设备的行会被 L1/L2/L3 误判成"本端已有"，副本永远进不去。生产代码别调。
 */
export async function resetLocalStateForTest(): Promise<void> {
  const d = await db()
  await d.clear('messages')
  for (const k of await d.getAllKeys('kv')) {
    const s = String(k)
    if (s.startsWith('msg-seq:') || s.startsWith('msg-dedup:')) await d.delete('kv', k)
  }
}

// --- 消息序号（发送端本地单调计数，防重放/乱序；存 kv，不进身份码）---
const SEQ_PREFIX = 'msg-seq:'
export async function nextSeq(convId: string): Promise<number> {
  const d = await db()
  const key = SEQ_PREFIX + convId
  const cur = (await d.get('kv', key)) as number | undefined
  const next = (typeof cur === 'number' ? cur : 0) + 1
  await d.put('kv', next, key)
  return next
}
export async function getMaxSeq(convId: string): Promise<number> {
  return ((await (await db()).get('kv', SEQ_PREFIX + convId)) as number | undefined) || 0
}
export async function getSeqFloor(convId: string): Promise<number> {
  return getMaxSeq(convId)
}
/**
 * 把本机某会话的 seq 水位推到 seq（只升不降）。
 * 收到任何「发自我的消息」（原始回环或跨端副本）时调用：B 端同步了 A 端 seq=12 的消息后，
 * B 端下一条从 13 开始，避免同一会话里出现两条相同 seq。
 */
export async function bumpSeqFloor(convId: string, seq?: number): Promise<number> {
  const cur = await getMaxSeq(convId)
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return cur
  const next = Math.max(cur, Math.floor(seq))
  if (next !== cur) await (await db()).put('kv', next, SEQ_PREFIX + convId)
  return next
}

// 去重：记录已接收的事件 id / clientId（会话内），防止重放。存 kv，不进身份码。
const DEDUP_PREFIX = 'msg-dedup:'
export async function markSeen(convId: string, key: string): Promise<boolean> {
  // 返回 true 表示首次见到，false 表示已见过
  const d = await db()
  const k = DEDUP_PREFIX + convId
  const set = new Set<string>((await d.get('kv', k)) as string[] | undefined || [])
  if (set.has(key)) return false
  set.add(key)
  // 控制体积：只留最近 500 条
  if (set.size > 500) { const arr = Array.from(set); for (const x of arr.slice(0, set.size - 500)) set.delete(x) }
  await d.put('kv', Array.from(set), k)
  return true
}

// --- relays ---
// 国内默认可用铁律：默认列表全部是真实、公开、免费的公共中继，含多条独立备用线路。
// 单一真源：与 UI「转话站」展示池同源（core/config.ts 的 defaultRelays()），
// 避免"界面显示 14 条、实际只连 4 条"的假修复。
// .example 是"人人可自建"的占位模板，不是能连的节点，不放进真实连接池（也避免死 socket 反复重试）。
export const DEFAULT_RELAYS: RelayConfig[] = defaultRelays()
  .filter(r => !r.url.includes('.example'))
  .map(r => ({ url: r.url, enabled: r.enabled }))

// 历史默认节点——老用户库里若只有这些，视为"没更新过默认"，需要补入新线路。
// 注意必须包含 db 旧默认里的 relay.nostr.info（早期漏在集合外，导致老用户迁移不触发）。
// 2026-12-13 补全：把 12-11 版 13 条默认池（net/f7z/offchain/bitcoiner/snort/primal/mom/bg）也并入，
// 否则那批老用户不会被迁移，拿不到新前置的国内可达节点（siamstr 等）。
const LEGACY_DEFAULTS = new Set(loadRelaySeed().legacy)

// --- 加密中继库（P1：所有中继地址 AES-GCM 加密存 kv，不落明文） ---
// 密钥首启生成，存同库不同键（kv），对外 UI 只暴露条数。
const RELAY_VAULT_KEY = 'relay-vault-key'
const RELAY_VAULT_DATA = 'relay-vault'

async function relayVaultKey(): Promise<string> {
  const d = await db()
  const saved = await d.get('kv', RELAY_VAULT_KEY)
  if (typeof saved === 'string' && saved) return saved
  const key = toB64(crypto.getRandomValues(new Uint8Array(32)))
  await d.put('kv', key, RELAY_VAULT_KEY)
  return key
}

async function readRelayVault(): Promise<RelayConfig[] | null> {
  const d = await db()
  const cipher = await d.get('kv', RELAY_VAULT_DATA)
  if (typeof cipher !== 'string' || !cipher) return null
  try {
    const json = await decryptSym(await relayVaultKey(), cipher)
    const list = JSON.parse(json) as RelayConfig[]
    if (!Array.isArray(list)) return null
    return list.filter(r => r && typeof r.url === 'string' && /^wss?:\/\//.test(r.url))
      .map(r => ({ url: r.url, enabled: r.enabled !== false }))
  } catch { return null }
}

async function writeRelayVault(list: RelayConfig[]): Promise<void> {
  const d = await db()
  const cipher = await encryptSym(await relayVaultKey(), JSON.stringify(list))
  await d.put('kv', cipher, RELAY_VAULT_DATA)
  // 删掉旧明文 store（迁移后不再使用）
  const tx = d.transaction('relays', 'readwrite')
  await tx.store.clear()
  await tx.done
}

/**
 * 首次迁移：旧明文 relays store → 加密 vault，然后清明文。
 * 库里全是旧默认（用户没手动改过）→ 合并进新的可达默认，确保老用户也能连上。
 */
export async function migrateRelaysToVault(): Promise<RelayConfig[]> {
  const existing = await readRelayVault()
  if (existing && existing.length) return existing
  const d = await db()
  const plain = await d.getAll('relays')
  let list: RelayConfig[]
  if (!plain.length) {
    list = DEFAULT_RELAYS.map(r => ({ ...r }))
  } else {
    const urls = new Set(plain.map(r => r.url))
    const onlyLegacy = plain.every(r => LEGACY_DEFAULTS.has(r.url))
    list = plain.map(r => ({ url: r.url, enabled: r.enabled !== false }))
    if (onlyLegacy) {
      for (const r of DEFAULT_RELAYS) if (!urls.has(r.url)) list.push({ ...r })
    }
  }
  await writeRelayVault(list)
  return list
}

export async function listRelays(): Promise<RelayConfig[]> {
  return (await readRelayVault()) || (await migrateRelaysToVault())
}

export async function putRelay(r: RelayConfig) {
  const list = await listRelays()
  const next = list.filter(x => x.url !== r.url)
  next.push({ url: r.url, enabled: r.enabled !== false })
  await writeRelayVault(next)
}

export async function delRelay(url: string) {
  const list = await listRelays()
  await writeRelayVault(list.filter(x => x.url !== url))
}

/** 批量写回转话站库（一次加密/一次事务，启动迁移用，避免逐条写导致首屏卡顿）。 */
export async function setRelayVault(list: RelayConfig[]): Promise<void> {
  await writeRelayVault(list)
}

/** UI 只读：已配置转话站条数（不解密暴露地址）。 */
export async function relayVaultCount(): Promise<number> {
  return (await listRelays()).filter(r => r.enabled).length
}

/** 彻底清空加密中继库（测试/恢复默认用）。下次 listRelays 会重新迁移默认池。 */
export async function clearRelayVault(): Promise<void> {
  const d = await db()
  await d.delete('kv', RELAY_VAULT_DATA)
  const tx = d.transaction('relays', 'readwrite')
  await tx.store.clear()
  await tx.done
}

// --- friend requests (收件箱，存 kv，不进身份码) ---
const REQ_KEY = 'friend-requests'
export async function listRequests(): Promise<FriendRequest[]> {
  return (await (await db()).get('kv', REQ_KEY)) || []
}
export async function saveRequests(list: FriendRequest[]) { (await db()).put('kv', list, REQ_KEY) }
export async function addRequest(r: FriendRequest) {
  const list = await listRequests()
  if (list.some(x => x.pub === r.pub)) return // 同一人只留一条（最新覆盖在 putRequestIfNewer 处理）
  list.push(r)
  await saveRequests(list)
}
export async function replaceRequest(r: FriendRequest) {
  const list = (await listRequests()).filter(x => x.pub !== r.pub)
  list.push(r)
  await saveRequests(list)
}
export async function delRequest(pub: string) {
  await saveRequests((await listRequests()).filter(x => x.pub !== pub))
}

// --- devices（三端平等，存 kv，不进身份码）---
const DEVICE_ID_KEY = 'device-id'      // 本机设备标识
const DEVICES_KEY = 'devices'          // DeviceInfo[] —— 本号下的设备清单（各端同步）

export async function getDeviceId(): Promise<string | undefined> { return (await db()).get('kv', DEVICE_ID_KEY) }
export async function saveDeviceId(id: string) { (await db()).put('kv', id, DEVICE_ID_KEY) }
export async function listDevices(): Promise<DeviceInfo[]> { return (await (await db()).get('kv', DEVICES_KEY)) || [] }
export async function saveDevices(list: DeviceInfo[]) { (await db()).put('kv', list, DEVICES_KEY) }

// 本机是否已被移出（软下线：不再同步，但本地旧数据仍在——无中心做不到远程销毁）
const REMOVED_KEY = 'device-removed'
export async function isRemoved(): Promise<boolean> { return !!(await (await db()).get('kv', REMOVED_KEY)) }
export async function setRemoved(v: boolean) { (await db()).put('kv', v, REMOVED_KEY) }

// --- 多端同步水位（方案 §3.2.6）---
const SYNC_REV_KEY = 'sync-rev'        // Record<'contact:<pub>'|'group:<id>'|'setting:<key>'|'device:<id>', number>
const SYNC_PENDING_KEY = 'sync-pending' // SyncOp[] —— 崩溃后可恢复
const SYNC_LAST_KEY = 'sync-last-at'   // 最近一次成功应用同步包的时间

export async function getSyncRevMap(): Promise<Record<string, number>> {
  return ((await (await db()).get('kv', SYNC_REV_KEY)) as Record<string, number>) || {}
}
/** 读某个同步 key 的 rev 水位（本机见过/写过的最大值）。 */
export async function getSyncRev(key: string): Promise<number> {
  return (await getSyncRevMap())[key] || 0
}
/** 写 rev 水位（只升不降，返回写入后的值）。 */
export async function setSyncRev(key: string, rev: number): Promise<number> {
  const map = await getSyncRevMap()
  const next = Math.max(map[key] || 0, Number.isFinite(rev) ? rev : 0)
  if (next !== map[key]) { map[key] = next; await (await db()).put('kv', map, SYNC_REV_KEY) }
  return next
}
/** 本机所有同步水位里的最大值（snapshot 的 rev 用）。 */
export async function maxSyncRev(): Promise<number> {
  const map = await getSyncRevMap()
  return Object.values(map).reduce((a, b) => Math.max(a, b), 0)
}
export async function getPendingSyncOps(): Promise<SyncOp[]> {
  return ((await (await db()).get('kv', SYNC_PENDING_KEY)) as SyncOp[]) || []
}
export async function savePendingSyncOps(ops: SyncOp[]) { (await db()).put('kv', ops.slice(-200), SYNC_PENDING_KEY) }
export async function getLastSyncAt(): Promise<number> { return ((await (await db()).get('kv', SYNC_LAST_KEY)) as number) || 0 }
export async function setLastSyncAt(ts: number) { (await db()).put('kv', ts, SYNC_LAST_KEY) }

// --- profiles ---
export async function putProfile(p: Profile) { (await db()).put('profiles', p) }
export async function getProfile(pubkey: string) { return (await db()).get('profiles', pubkey) }

// 导出为恢复数据（不含 messages）
export async function exportRecovery(identity: StoredIdentity) {
  return {
    v: 1,
    identity,
    contacts: await listContacts(),
    groups: await listGroups(),
    relays: await listRelays()
  }
}
export async function importRecovery(data: any) {
  if (data?.v !== 1 || !data.identity?.seedHex) throw new Error('bad recovery data')
  await clearAll()
  await saveIdentity({ ...data.identity, recoveryConfirmed: true })
  for (const c of data.contacts || []) await putContact(c)
  for (const g of data.groups || []) await putGroup(g)
  for (const r of data.relays || []) await putRelay(r)
}

