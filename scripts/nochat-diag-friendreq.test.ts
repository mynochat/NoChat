import { describe, it, expect } from 'vitest'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import * as db from '../src/core/db'
import * as ncnum from '../src/core/nc-number'
import { relay } from '../src/core/relay'
import { EVENT_KIND } from '../src/core/types'
if (!globalThis.crypto) (globalThis as any).crypto = webcrypto
if (!(globalThis as any).btoa) (globalThis as any).btoa = (s: string) => Buffer.from(s, 'binary').toString('base64')
if (!(globalThis as any).atob) (globalThis as any).atob = (s: string) => Buffer.from(s, 'base64').toString('binary')

function query(filters: any[], id: string, ms = 9000): Promise<any[]> {
  return new Promise(resolve => {
    const out: any[] = []
    const off = relay.queryOnce(filters, id, ev => { out.push(ev) }, ms)
    setTimeout(() => { off(); resolve(out) }, ms + 300)
  })
}

describe('好友请求中继诊断', () => {
  it('反查用户 NC 与好友请求', async () => {
    relay.configure('57734c5a5298c57f599e7e92429a9ed2f582abac7878c52cb6bac37dd6a25edf', await db.listRelays(), [], [], [])
    expect(await relay.waitForConnection(12000)).toBe(true)
    const resolved = await ncnum.resolveNCNumber('1SGN41RBA0', 10000)
    console.log('[FREQ] resolved=' + JSON.stringify(resolved && { nc: resolved.number, pub: resolved.pub, name: resolved.card.displayName }))
    if (!resolved) return
    const since = Math.floor(Date.now() / 1000) - 3600
    const reqs = await query([{ kinds: [EVENT_KIND.FRIEND_REQUEST], '#p': [resolved.pub], since }], 'diag-freq-' + Date.now())
    const accepts = await query([{ kinds: [EVENT_KIND.FRIEND_ACCEPT], '#p': ['57734c5a5298c57f599e7e92429a9ed2f582abac7878c52cb6bac37dd6a25edf','4c78ad3e79341113f061160858208621c10460701ec832af7ae0d3013e335843'], since }], 'diag-facc-' + Date.now())
    console.log('[FREQ] friendRequests=' + reqs.length + ' accepts=' + accepts.length)
    const byPub = new Map<string, number>()
    for (const ev of reqs) byPub.set(ev.pub, (byPub.get(ev.pub) || 0) + 1)
    console.log('[FREQ] requestsByPub=' + JSON.stringify([...byPub.entries()]))
    console.log('[FREQ] knownA=57734c5a5298c57f599e7e92429a9ed2f582abac7878c52cb6bac37dd6a25edf knownB=4c78ad3e79341113f061160858208621c10460701ec832af7ae0d3013e335843')
  }, 90000)
})
