import { describe, it, expect } from 'vitest'
import { writeFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import * as identity from '../src/core/identity'
import * as ncnum from '../src/core/nc-number'
import * as db from '../src/core/db'
import { relay } from '../src/core/relay'
if (!globalThis.crypto) (globalThis as any).crypto = webcrypto
if (!(globalThis as any).btoa) (globalThis as any).btoa = (s: string) => Buffer.from(s, 'binary').toString('base64')
if (!(globalThis as any).atob) (globalThis as any).atob = (s: string) => Buffer.from(s, 'base64').toString('binary')

describe('生成 A 节点身份', () => {
  it('发布 A 的 NC 声明并写入信息文件', async () => {
    const created = await identity.createIdentity()
    await identity.saveAndPublishProfile({ displayName: 'A 节点', realName: '', avatar: '', bio: '' })
    relay.configure(created.id.edPubHex, await db.listRelays(), [created.id.edPubHex], [], [])
    expect(await relay.waitForConnection(12000)).toBe(true)
    const nc = await ncnum.publishNCNumber()
    writeFileSync('.nochat-agent-a-info.txt', JSON.stringify({ nc, pubkey: created.id.edPubHex, phrase: created.phrase, createdAt: new Date().toISOString() }, null, 2), 'utf8')
    console.log('[AGENT-A] NC=' + nc + ' PUB=' + created.id.edPubHex)
  }, 60000)
})
