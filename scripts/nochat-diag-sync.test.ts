import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import * as db from '../src/core/db'
import * as identity from '../src/core/identity'
import { decryptFrom } from '../src/core/crypto'
import { relay } from '../src/core/relay'
import { EVENT_KIND } from '../src/core/types'
if (!globalThis.crypto) (globalThis as any).crypto = webcrypto
if (!(globalThis as any).btoa) (globalThis as any).btoa = (s: string) => Buffer.from(s, 'binary').toString('base64')
if (!(globalThis as any).atob) (globalThis as any).atob = (s: string) => Buffer.from(s, 'base64').toString('binary')
const info = JSON.parse(readFileSync('.nochat-live-peer-info.txt', 'utf8'))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
function query(filters: any[], id: string, ms = 9000): Promise<any[]> {
  return new Promise(resolve => {
    const out: any[] = []
    const off = relay.queryOnce(filters, id, ev => { out.push(ev) }, ms)
    setTimeout(() => { off(); resolve(out) }, ms + 300)
  })
}
describe('NoChat 现场同步诊断', () => {
  it('反查中继上的好友请求、DM、自我副本', async () => {
    const id = await identity.restoreFromPhrase(info.phrase)
    const relays = await db.listRelays()
    relay.configure(id.edPubHex, relays, [id.edPubHex], [], [])
    expect(await relay.waitForConnection(12000)).toBe(true)
    const since = Math.floor(Date.now() / 1000) - 3600
    const reqs = await query([{ kinds: [EVENT_KIND.FRIEND_REQUEST], '#p': [id.edPubHex], since }], 'diag-fr-' + Date.now())
    let userPub = ''
    for (const ev of reqs) {
      try {
        const payload = JSON.parse(await decryptFrom(id.xSeedHex, ev.content))
        if (payload?.card?.pubkey) { userPub = payload.card.pubkey; break }
      } catch {}
    }
    console.log('[DIAG] botPub=' + id.edPubHex)
    console.log('[DIAG] friendRequests=' + reqs.length + ' userPub=' + (userPub || 'not-found'))
    if (!userPub) return
    const dms = await query([{ kinds: [EVENT_KIND.DM], '#p': [userPub], since }], 'diag-dm-' + Date.now())
    const syncs = await query([{ kinds: [EVENT_KIND.SELF_SYNC], '#p': [userPub], since }], 'diag-sync-' + Date.now())
    console.log('[DIAG] dmToUser=' + dms.length + ' selfSyncToUser=' + syncs.length)
    for (const ev of dms.slice(0, 8)) console.log('[DIAG] DM', ev.id.slice(0, 12), ev.pub.slice(0, 12), ev.created_at)
    for (const ev of syncs.slice(0, 8)) console.log('[DIAG] SYNC', ev.id.slice(0, 12), ev.pub.slice(0, 12), ev.created_at, JSON.stringify(ev.tags))
  }, 90000)
})
