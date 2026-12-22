import { describe, it, expect } from 'vitest'
import { writeFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import QRCode from 'qrcode'
import 'fake-indexeddb/auto'
import * as db from '../src/core/db'
import * as identity from '../src/core/identity'
import * as ncnum from '../src/core/nc-number'
import * as friendReq from '../src/core/friend-request'
import * as chat from '../src/core/chat'
import { relay } from '../src/core/relay'
import { EVENT_KIND } from '../src/core/types'
import { installUrl } from '../src/core/config'
import { makeShortQrUrl } from '../src/core/spread'

if (!globalThis.crypto) (globalThis as any).crypto = webcrypto
if (!(globalThis as any).btoa) (globalThis as any).btoa = (s: string) => Buffer.from(s, 'binary').toString('base64')
if (!(globalThis as any).atob) (globalThis as any).atob = (s: string) => Buffer.from(s, 'base64').toString('binary')

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('NoChat 真人联调节点', () => {
  it('保持在线，自动通过好友并回消息', async () => {
    const created = await identity.createIdentity()
    const id = created.id
    await identity.saveAndPublishProfile({ displayName: 'NoChat 联调机器人', realName: '', avatar: '', bio: '真人通讯对测节点' })

    const relays = await db.listRelays()
    relay.configure(id.edPubHex, relays, [id.edPubHex], [], [])
    relay.onEvent(async ev => {
      try {
        if (ev.kind === EVENT_KIND.FRIEND_REQUEST) {
          const ok = await friendReq.receiveFriendRequest(ev)
          console.log('[LIVE] friend-request', ev.pub.slice(0, 12), 'stored=', ok)
          if (ok) {
            const accepted = await friendReq.acceptRequest(ev.pub).catch(() => false)
            console.log('[LIVE] auto-accept', accepted)
          }
          return
        }
        if (ev.kind === EVENT_KIND.FRIEND_ACCEPT) {
          const ok = await friendReq.receiveFriendAccept(ev)
          console.log('[LIVE] friend-accept', ev.pub.slice(0, 12), 'added=', ok)
          return
        }
        if (ev.kind === EVENT_KIND.DM || ev.kind === EVENT_KIND.GROUP) {
          const msg = await chat.receiveEvent(ev)
          if (!msg) return
          console.log('[LIVE] message', msg.convId.slice(0, 12), JSON.stringify(msg.plaintext).slice(0, 120))
          if (msg.plaintext && msg.from !== id.edPubHex) {
            await chat.sendDM(msg.from, { type: 'text', text: `收到：${msg.plaintext}` })
          }
          return
        }
      } catch (e) {
        console.log('[LIVE] handler-error', String(e?.stack || e))
      }
    })

    let nc = ''
    for (let i = 0; i < 5 && !nc; i++) {
      try { nc = await ncnum.publishNCNumber() } catch (e) { console.log('[LIVE] publish-nc retry', i + 1, String(e?.message || e)); await sleep(2000) }
    }
    expect(nc).toMatch(/^[0-9A-Z]{6,20}$/)
    const link = makeShortQrUrl(installUrl(), nc)
    const qrPath = 'F:\\软件开发\\NoChat.worktrees\\release-0.8.2\\.nochat-live-peer-qr.png'
    await QRCode.toFile(qrPath, link, { width: 520, margin: 4, errorCorrectionLevel: 'M' })
    writeFileSync('F:\\软件开发\\NoChat.worktrees\\release-0.8.2\\.nochat-live-peer-info.txt', JSON.stringify({
      nc, link, qrPath, pubkey: id.edPubHex, phrase: created.phrase, startedAt: new Date().toISOString()
    }, null, 2), 'utf8')

    console.log('=== NOCHAT LIVE PEER READY ===')
    console.log('NC=' + nc)
    console.log('LINK=' + link)
    console.log('QR=' + qrPath)
    console.log('PUBKEY=' + id.edPubHex)
    console.log('PHRASE=' + created.phrase)
    console.log('==============================')

    const health = setInterval(() => {
      try { console.log('[LIVE] health', JSON.stringify(relay.getStatusCounts()), 'connected=', relay.hasConnection()) } catch {}
    }, 15000)
    const republish = setInterval(() => { void ncnum.publishNCNumber().catch(() => {}) }, 30000)

    await sleep(30 * 60 * 1000)
    clearInterval(health)
    clearInterval(republish)
  }, 31 * 60 * 1000)
})
