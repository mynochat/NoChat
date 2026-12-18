// 持久化出站队列：把未确认的签名事件/自同步包写入本地 kv，进程重启后可恢复。
// 只存"已经构造并签名"的任务，重试必须复用原事件 ID 与签名，避免重复消息。
import { getKV, setKV } from './db'
import type { Message, WireEvent } from './types'

const OUTBOX_KEY = 'nochat:outbox:v1'
const OUTBOX_CAP = 300

export type OutboxKind = 'event' | 'control' | 'self-sync'

export interface OutboxRecord {
  key: string
  kind: OutboxKind
  ev?: WireEvent
  packet?: unknown
  msg?: Message
  attempts: number
  nextAttemptAt: number
  token: string
  updatedAt: number
}

export async function loadOutbox(): Promise<OutboxRecord[]> {
  try {
    const raw = await getKV<OutboxRecord[]>(OUTBOX_KEY)
    return Array.isArray(raw) ? raw.filter(r => r && typeof r.key === 'string' && typeof r.kind === 'string') : []
  } catch {
    return []
  }
}

export async function saveOutbox(records: OutboxRecord[]): Promise<void> {
  try {
    await setKV(OUTBOX_KEY, records.slice(-OUTBOX_CAP))
  } catch {
    // 隐私模式/配额不足时只退化为内存队列，不影响当前发送。
  }
}
