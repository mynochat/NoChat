// 通讯录自备份 + 恢复事件（1031 RECOVER_REQ / 1032 RECOVER_RES）。
// 中继只看到密文；换设备凭 12 词身份码还原身份 → 1031 广播 → 持有者 1032 自动回传 → 合并关系。
// 裁决①（2026-12-15）：聊天记录不同步、不备份、不参与找回；找回只恢复身份与关系（联系人/群）。
// 恢复备份（本地/中继自备份）= 用最新备份覆盖本机联系人/群，本机旧会话消息清空且不并入。
import {
  getIdentity, putContact, putGroup, listContacts, listGroups, setSyncRev,
  clearContacts, clearGroups, clearMessages
} from './db'
import { encryptFor, decryptFrom } from './crypto'
import { buildSignedEvent } from './events'
import { EVENT_KIND } from './types'
import type { WireEvent, Contact, Group } from './types'
import { DIST_EVENT_KIND, tag } from './distributed-constants'
import { applyBackupPayload, type BackupPayload } from './recovery'
import { relay } from './relay'
import { diag } from './diag'

export type { BackupPayload } from './recovery'
export { applyBackupPayload } from './recovery'

/** 1031 RECOVER_REQ：标签 ep=身份代数（非 e），o=归属身份；只要身份/关系，不要消息。 */
export async function publishRecoveryRequest(ownerPub: string, edSeedHex: string, epoch = 1, want: string[] = ['contacts', 'groups']): Promise<WireEvent> {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return buildSignedEvent(edSeedHex, ownerPub, DIST_EVENT_KIND.RECOVER_REQ,
    [['o', ownerPub], ['ep', String(epoch)], ['v', '1'], ['n', nonce], ['t', String(Math.floor(Date.now() / 1000))]],
    JSON.stringify({ v: 1, want, page: 0, bloomHint: '', sigProof: 'event-signature' }))
}

/**
 * 持有者侧：收到 1031 → 自动回传 1032（只发给请求者，不广播）。
 * 只回传联系人/群（关系），不含任何消息。
 */
export async function publishRecoveryResponse(req: WireEvent, payload: BackupPayload, toXPubHex: string, edSeedHex: string, edPubHex: string): Promise<WireEvent | null> {
  if (req.kind !== DIST_EVENT_KIND.RECOVER_REQ) return null
  const ownerPub = tag(req.tags, 'o')
  if (!ownerPub) return null
  const content = await encryptFor(toXPubHex, JSON.stringify(payload))
  return buildSignedEvent(edSeedHex, edPubHex, DIST_EVENT_KIND.RECOVER_RES,
    [['o', ownerPub], ['p', ownerPub], ['v', '1'], ['n', tag(req.tags, 'n') || req.id],
     ['ep', tag(req.tags, 'ep') || '1'], ['h', tag(req.tags, 'h') || ''], ['r', 'author']],
    content)
}

// 生成并发布一份自备份：只有联系人/群；聊天记录留在原设备，不进备份。
export async function publishBackup(): Promise<void> {
  const id = await getIdentity()
  if (!id || !relay.hasConnection()) return
  const payload: BackupPayload = {
    v: 1,
    contacts: await listContacts(),
    groups: await listGroups(),
    ts: Date.now()
  }
  const content = await encryptFor(id.xPubHex, JSON.stringify(payload))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.BACKUP,
    [['p', id.edPubHex], ['o', id.edPubHex], ['ep', '1'], ['v', '1']], content)
  relayedPublish(ev)
}

function relayedPublish(ev: WireEvent): void { relay.publish(ev) }

/**
 * 恢复备份：取 ts 最新的一份自备份，用其覆盖本机联系人/群；旧会话消息清空且不并入。
 * 旧 v2 备份里的 messages 字段兼容忽略（不再恢复历史消息）。
 */
async function replaceWithBackupPayload(payload: BackupPayload): Promise<{ contacts: number; groups: number; messages: number }> {
  await clearMessages()
  await clearContacts()
  await clearGroups()
  let c = 0, g = 0
  for (const entry of payload.contacts || []) {
    if (!entry?.pubkey) continue
    await putContact(entry)
    await setSyncRev(`contact:${entry.pubkey}`, entry.addedAt || Date.now())
    c++
  }
  for (const entry of payload.groups || []) {
    if (!entry?.id) continue
    await putGroup(entry)
    await setSyncRev(`group:${entry.id}`, entry.createdAt || Date.now())
    g++
  }
  return { contacts: c, groups: g, messages: 0 }
}

/**
 * 从中继取回自备份：解密所有来源，取 ts 最新一份执行「恢复备份」覆盖本机。
 * 不再并集合并、不再恢复历史消息。
 */
export async function restoreBackupFromRelay(): Promise<{ contacts: number; groups: number; messages: number } | null> {
  const id = await getIdentity()
  if (!id) return null
  // 0.8.23：先等中继真连上（最多 4s）。原来只等 2.4s，没连上也会 requestBackfill（发空）再死等 2s，
  // 新装 PC 首次登录常在这窗口里连不上，直接同步不到通讯录。
  for (let i = 0; i < 20 && !relay.hasConnection(); i++) await new Promise(r => setTimeout(r, 200))
  if (!relay.hasConnection()) return null
  const seen: WireEvent[] = []
  const off = relay.onEvent((ev) => {
    if (ev.kind === EVENT_KIND.BACKUP && ev.pub === id.edPubHex) seen.push(ev)
  })
  relay.requestBackfill(0)
  // 事件驱动等待：一旦收到备份，再给 200ms 收齐同批，立刻解密合并（快路径 ~几十毫秒）；最长等 4s。
  const deadline = Date.now() + 4000
  while (!seen.length && Date.now() < deadline) await new Promise(r => setTimeout(r, 50))
  if (seen.length) await new Promise(r => setTimeout(r, 200))
  off()
  diag('BACKUP_RECV', String(seen.length))
  const applied = await applyLatest(seen, id.xSeedHex)
  if (applied) diag('BACKUP_APPLIED', `contacts=${applied.contacts} groups=${applied.groups}`)
  return applied
}

/** 恢复备份（兼容旧名）：取最新备份覆盖本机关系数据；旧会话消息不并入。 */
export async function applyLatest(events: WireEvent[], xSeedHex: string): Promise<{ contacts: number; groups: number; messages: number } | null> {
  if (!events.length) return null
  const payloads: BackupPayload[] = []
  for (const ev of events) {
    try {
      const p = JSON.parse(await decryptFrom(xSeedHex, ev.content)) as BackupPayload
      if (Array.isArray(p.contacts)) payloads.push(p)
    } catch { /* 单个损坏包不影响其他来源 */ }
  }
  if (!payloads.length) return null
  const latest = payloads.reduce((a, b) => ((b.ts || 0) > (a.ts || 0) ? b : a))
  return replaceWithBackupPayload(latest)
}

/** 收到 1032：验签 → 解密 → 只合并联系人/群（委托 recovery.handleRecoverRes）。 */
export async function handleRecoveryResponse(ev: WireEvent): Promise<boolean> {
  const { verifyEvent } = await import('./events')
  if (ev.kind !== DIST_EVENT_KIND.RECOVER_RES || !(await verifyEvent(ev))) return false
  const id = await getIdentity()
  if (!id) return false
  const to = tag(ev.tags, 'p')
  if (to && to !== id.edPubHex) return false
  let payload: BackupPayload
  try { payload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content)) } catch { return false }
  if (!Array.isArray(payload.contacts)) return false
  await applyBackupPayload(payload)
  return true
}
