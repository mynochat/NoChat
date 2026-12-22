import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import * as identity from '../src/core/identity'
import * as db from '../src/core/db'
import { relay } from '../src/core/relay'
import { buildSignedEvent, groupDismissTags } from '../src/core/events'
import { EVENT_KIND } from '../src/core/types'
if (!globalThis.crypto) (globalThis as any).crypto = webcrypto
if (!(globalThis as any).btoa) (globalThis as any).btoa = (s: string) => Buffer.from(s, 'binary').toString('base64')
if (!(globalThis as any).atob) (globalThis as any).atob = (s: string) => Buffer.from(s, 'base64').toString('binary')

const info = JSON.parse(readFileSync('.nochat-agent-a-info.txt', 'utf8'))
const userPub = '0ec3c70a5444e597f6a315f0e5c763f94e3515b69bbe0165d0e47fc50c1726ee'
const groups = [
  '90d0226b-c7e6-4cdd-a4ef-4c525eae4cfa',
  '5f5df7db-7b8d-42bb-8d8c-a6ef0967b68d'
]

describe('清理联调测试群', () => {
  it('对两个测试群发送群主解散事件', async () => {
    const id = await identity.restoreFromPhrase(info.phrase)
    relay.configure(id.edPubHex, await db.listRelays(), [id.edPubHex], [], [])
    expect(await relay.waitForConnection(12000)).toBe(true)
    for (const gid of groups) {
      const now = Date.now()
      const body = { g: gid, rev: now, by: id.edPubHex, ts: now }
      const ev = await buildSignedEvent(
        id.edSeedHex, id.edPubHex, EVENT_KIND.GROUP_DISMISS,
        groupDismissTags(gid, userPub), JSON.stringify(body)
      )
      const ack = await relay.publishWithAck(ev, 5000)
      console.log(`[CLEAN] group=${gid} event=${ev.id} ack=${ack.status}`)
      expect(ack.status).not.toBe('failed')
    }
  }, 60000)
})
