import { describe, it, expect, beforeEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as db from '../core/db'
import { buildPushHint } from '../core/push'
import { purgeCaches } from '../core/cache-guard'
import { deriveIdentity } from '../core/crypto'
import { randomSeed } from '../core/mnemonic'
import { EVENT_KIND, TAGS } from '../core/types'

describe('推送客户端最小闭环', () => {
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() },
      configurable: true
    })
    await db.clearAll()
  })

  it('PUSH_HINT 是零内容事件，携带接收人与原事件 ID', async () => {
    const id = await deriveIdentity(randomSeed())
    await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    const hint = await buildPushHint('b'.repeat(64), 'ev-1', 'dm', 30)
    expect(hint.kind).toBe(EVENT_KIND.PUSH_HINT)
    expect(hint.content).toBe('')
    expect(hint.tags).toContainEqual([TAGS.recipient, 'b'.repeat(64)])
    expect(hint.tags).toContainEqual([TAGS.event, 'ev-1'])
  })

  it('清缓存不注销 Service Worker，避免杀死 Web Push', async () => {
    const unregister = vi.fn(async () => true)
    vi.stubGlobal('caches', { keys: async () => ['old'], delete: async () => true })
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => [{ unregister }] } })
    await purgeCaches()
    expect(unregister).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('Service Worker 推送 payload 不含任何正文/昵称字段', () => {
    const src = readFileSync(fileURLToPath(new URL('../sw.ts', import.meta.url)), 'utf8')
    expect(src).not.toContain('fromName')
    expect(src).not.toContain('payload.content')
    expect(src).not.toContain('groupName')
  })
})

