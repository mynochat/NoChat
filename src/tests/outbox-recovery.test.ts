import { describe, it, expect, beforeEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import * as db from '../core/db'
import { loadOutbox, saveOutbox, type OutboxRecord } from '../core/outbox'
import * as chat from '../core/chat'
import * as sync from '../core/sync'
import { EVENT_KIND, type Message, type WireEvent } from '../core/types'
import { deriveIdentity } from '../core/crypto'
import { randomSeed } from '../core/mnemonic'

const PUB = 'a'.repeat(64)
const PEER = 'b'.repeat(64)

function ev(): WireEvent {
  return { id: 'ev-1', pub: PUB, created_at: 1, kind: EVENT_KIND.DM, tags: [['p', PEER], ['v', '1']], content: 'cipher', sig: 'sig' }
}
function msg(): Message {
  return { id: 'm-1', convId: PEER, kind: 'dm', from: PUB, to: PEER, type: 'text', plaintext: 'hi', ciphertext: 'cipher', ts: 1000, status: 'sending' }
}
function rec(): OutboxRecord {
  return { key: 'event:test', kind: 'event', ev: ev(), msg: msg(), attempts: 0, nextAttemptAt: 0, token: 'tok-1', updatedAt: 1 }
}

describe('出站队列与同步队列的崩溃恢复', () => {
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn() }, configurable: true })
    await db.clearAll()
    chat._resetSendQueue()
    sync._resetSyncQueue()
  })

  it('outbox 保存后可重新读取', async () => {
    await saveOutbox([rec()])
    const rows = await loadOutbox()
    expect(rows.length).toBe(1)
    expect(rows[0].key).toBe('event:test')
    expect(rows[0].ev?.id).toBe('ev-1')
  })

  it('启动后恢复未确认出站任务', async () => {
    await saveOutbox([rec()])
    await chat.restoreSendQueue()
    expect(chat.pendingSendTasks().some(t => t.key === 'event:test')).toBe(true)
  })

  it('重试复用已恢复的原签名事件，不生成新事件 ID', async () => {
    const id = await deriveIdentity(randomSeed())
    await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    await db.putMessage(msg())
    await db.putContact({ pubkey: PEER, remark: '', addedAt: 1 })
    await saveOutbox([rec()])
    await chat.restoreSendQueue()
    expect(await chat.retryMessage('m-1')).toBe(true)
    const pending = chat.pendingSendTasks().find(t => t.kind === 'event' && t.msg?.id === 'm-1')
    expect(pending && pending.kind === 'event' && pending.ev.id).toBe('ev-1')
  })

  it('启动后恢复持久化的待发同步包', async () => {
    const op = { op: 'setting' as const, key: 'theme' as const, value: 'dark', rev: 1, device: 'd1' }
    await db.savePendingSyncOps([op])
    await sync.restoreSyncQueue()
    expect(sync.pendingSyncOps()).toContainEqual(op)
  })
})

