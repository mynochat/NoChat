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
const userPub = '0ec3c70a5444e597f6a315f0e5c763f94e3515b69bbe0165d0e47fc50c1726ee'
function query(filters: any[], id: string, ms = 9000): Promise<any[]> {
  return new Promise(resolve => {
    const out: any[] = []
    const off = relay.queryOnce(filters, id, ev => { out.push(ev) }, ms)
    setTimeout(() => { off(); resolve(out) }, ms + 300)
  })
}
describe('NoChat 自我副本匹配诊断', () => {
  it('匹配 DM clientId 与 SELF_SYNC sid，并列出设备号', async () => {
    const id = await identity.restoreFromPhrase(info.phrase)
    const relays = await db.listRelays()
    relay.configure(id.edPubHex, relays, [id.edPubHex], [], [])
    expect(await relay.waitForConnection(12000)).toBe(true)
    const since = Math.floor(Date.now() / 1000) - 1800
    const dms = await query([{ kinds: [EVENT_KIND.DM], '#p': [id.edPubHex], since }], 'diag2-dm-' + Date.now(), 10000)
    const syncs = await query([{ kinds: [EVENT_KIND.SELF_SYNC], '#p': [userPub], since }], 'diag2-sync-' + Date.now(), 10000)
    const announces = await query([{ kinds: [EVENT_KIND.DEVICE_ANNOUNCE], '#p': [userPub], since: since - 86400 }], 'diag2-dev-' + Date.now(), 10000)
    const sids = new Set<string>()
    const devices = new Set<string>()
    for (const ev of syncs) {
      const sid = ev.tags.find((t: string[]) => t[0] === 'sid')?.[1]
      const d = ev.tags.find((t: string[]) => t[0] === 'd')?.[1]
      if (sid) sids.add(sid)
      if (d) devices.add(d)
    }
    console.log('[DIAG2] recentDm=' + dms.length + ' recentSelfSync=' + syncs.length + ' uniqueSid=' + sids.size)
    for (const ev of dms) {
      try {
        const body = JSON.parse(await decryptFrom(id.xSeedHex, ev.content))
        console.log('[DIAG2] DM clientId=' + body.clientId + ' text=' + JSON.stringify(body.text) + ' hasSelfSync=' + sids.has(body.clientId))
      } catch {}
    }
    const annDevs = new Set<string>()
    for (const ev of announces) {
      const d = ev.tags.find((t: string[]) => t[0] === 'd')?.[1]
      if (d) annDevs.add(d)
    }
    console.log('[DIAG2] selfSyncDeviceIds=' + JSON.stringify([...devices]))
    console.log('[DIAG2] announcedDeviceIds=' + JSON.stringify([...annDevs]))
  }, 90000)
})
