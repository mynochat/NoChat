// 持久化出站队列：把未确认的签名事件/自同步包写入本地 kv，进程重启后可恢复。
// 只存"已经构造并签名"的任务，重试必须复用原事件 ID 与签名，避免重复消息。
import { getKV, setKV } from './db'
import type { Message, WireEvent } from './types'

const OUTBOX_KEY = 'nochat:outbox:v1'
const OUTBOX_CAP = 300

export type OutboxKind = 'event' | 'control' | 'self-sync'

/** 已完成中继收下但等目标设备投递回执的消息，保持原事件 ID 定时重投。 */
export const MAILBOX_REPUBLISH_MS = 30_000
/** 中继已收下后最多补投几次（覆盖迟到的其他转话站）；之后由离线端上线补拉，不再长时间反复重发。 */
export const MAILBOX_MAX_REPUBLISH = 2
export const MAILBOX_MAX_AGE_MS = 30 * 60 * 1000

export interface OutboxRecord {
  key: string
  kind: OutboxKind
  ev?: WireEvent
  packet?: unknown
  msg?: Message
  attempts: number
  nextAttemptAt: number
  token: string
  /** 已收到至少一台设备的投递回执；仍继续低频重投，让同号其他设备补齐。 */
  deliveredAt?: number
  republishCount?: number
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
