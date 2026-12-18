import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import WebSocket from 'ws'
import webpush from 'web-push'
import { verifyEvent } from 'nostr-tools'

function loadEnv() {
  const file = path.resolve('.env')
  if (!fs.existsSync(file)) return
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
loadEnv()

const PORT = Number(process.env.PORT || 8787)
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@example.com'
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || ''
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || ''
const RELAYS = String(process.env.RELAYS || '').split(',').map(s => s.trim()).filter(Boolean)
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data')
fs.mkdirSync(DATA_DIR, { recursive: true })
const STORE_FILE = path.join(DATA_DIR, 'subscriptions.json')
if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)

let subscriptions = {}
try { subscriptions = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) } catch { subscriptions = {} }
function save() { fs.writeFileSync(STORE_FILE, JSON.stringify(subscriptions, null, 2)) }

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}) } catch (e) { reject(e) } })
    req.on('error', reject)
  })
}
function tag(ev, name) { return ev.tags?.find(t => Array.isArray(t) && t[0] === name)?.[1] }
async function authorized(req, pubkey, method, url) {
  const header = String(req.headers.authorization || '')
  if (!header.startsWith('Nostr ')) return false
  let ev
  try { ev = JSON.parse(Buffer.from(header.slice(6), 'base64url').toString('utf8')) } catch { return false }
  if (!ev || ev.pub !== pubkey || ev.kind !== 27235) return false
  if (tag(ev, 'event') !== url || tag(ev, 'method') !== method) return false
  if (!Number.isFinite(Number(tag(ev, 'exp'))) || Number(tag(ev, 'exp')) <= Date.now()) return false
  try { return await verifyEvent(ev) } catch { return false }
}

async function pushTo(pubkey, payload) {
  const rows = subscriptions[pubkey] || []
  const body = JSON.stringify(payload)
  await Promise.all(rows.map(async row => {
    if (row.expiresAt && row.expiresAt <= Date.now()) return
    try {
      await webpush.sendNotification({ endpoint: row.endpoint, keys: row.keys }, body, {
        TTL: Number(payload.ttl || 30),
        urgency: payload.type === 'call' ? 'high' : 'normal'
      })
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        subscriptions[pubkey] = rows.filter(x => x.endpoint !== row.endpoint)
        save()
      }
    }
  }))
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost')
    const pathname = url.pathname
    if (req.method === 'GET' && pathname === '/info') {
      if (!VAPID_PUBLIC_KEY) return json(res, 500, { error: 'vapid-not-configured' })
      return json(res, 200, { vapid_public_key: VAPID_PUBLIC_KEY, version: '1' })
    }
    if (req.method === 'GET' && pathname === '/healthz') {
      return json(res, 200, { ok: true, pubkeys: Object.keys(subscriptions).length, relays: RELAYS.length })
    }
    const subMatch = pathname.match(/^\/subscription\/([0-9a-fA-F]{64})$/)
    if (subMatch) {
      const pubkey = subMatch[1]
      const fullUrl = `http://localhost:${PORT}${pathname}`
      if (req.method === 'PUT') {
        if (!(await authorized(req, pubkey, 'PUT', fullUrl))) return json(res, 401, { error: 'unauthorized' })
        const body = await readBody(req)
        if (!body.endpoint || !body.keys?.p256dh || !body.keys?.auth) return json(res, 400, { error: 'invalid-subscription' })
        if (!Array.isArray(body.relays) || !body.relays.length || !body.relays.every(r => String(r).startsWith('wss://'))) {
          return json(res, 400, { error: 'relays-empty' })
        }
        const rows = subscriptions[pubkey] || []
        const next = { ...body, pubkey, updatedAt: Date.now() }
        subscriptions[pubkey] = [...rows.filter(r => r.endpoint !== next.endpoint), next]
        save()
        return json(res, 200, { ok: true })
      }
      if (req.method === 'DELETE') {
        if (!(await authorized(req, pubkey, 'DELETE', fullUrl))) return json(res, 401, { error: 'unauthorized' })
        const body = await readBody(req)
        subscriptions[pubkey] = (subscriptions[pubkey] || []).filter(r => r.endpoint !== body.endpoint)
        save()
        return json(res, 200, { ok: true })
      }
    }
    if (req.method === 'POST' && pathname === '/test') {
      const body = await readBody(req)
      const pubkey = String(body.pubkey || '')
      if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) return json(res, 400, { error: 'invalid-pubkey' })
      if (!(await authorized(req, pubkey, 'POST', `http://localhost:${PORT}/test`))) return json(res, 401, { error: 'unauthorized' })
      await pushTo(pubkey, { v: 1, type: 'test', eventIds: [crypto.randomUUID()], ttl: 30 })
      return json(res, 200, { ok: true, sent: (subscriptions[pubkey] || []).length })
    }
    return json(res, 404, { error: 'not-found' })
  } catch (e) {
    return json(res, 500, { error: 'internal', message: String(e?.message || e) })
  }
})

server.listen(PORT, () => console.log(`NoChat push gateway listening on :${PORT}`))

const seen = new Map()
function remember(id) {
  const now = Date.now()
  for (const [k, ts] of seen) if (now - ts > 10 * 60 * 1000) seen.delete(k)
  if (seen.has(id)) return false
  seen.set(id, now)
  return true
}
function connectRelay(url) {
  try {
    const ws = new WebSocket(url)
    ws.on('open', () => {
      const pubkeys = Object.keys(subscriptions)
      const filters = [{ kinds: [1004], since: Math.floor(Date.now() / 1000) - 600 }]
      if (pubkeys.length) filters.unshift({ kinds: [1004], '#p': pubkeys, since: Math.floor(Date.now() / 1000) - 600 })
      ws.send(JSON.stringify(['REQ', 'nochat-push', ...filters]))
    })
    ws.on('message', async raw => {
      try {
        const msg = JSON.parse(raw.toString())
        if (!Array.isArray(msg) || msg[0] !== 'EVENT') return
        const ev = msg[1]
        if (!ev || ev.kind !== 1004 || !(await verifyEvent(ev)) || !remember(ev.id)) return
        const to = tag(ev, 'p')
        const type = tag(ev, 't') || 'dm'
        const ttl = Number(tag(ev, 'x') || 30)
        if (to) await pushTo(to, { v: 1, type, eventIds: [tag(ev, 'e') || ev.id], ttl })
      } catch { /* 坏事件忽略 */ }
    })
    ws.on('close', () => setTimeout(() => connectRelay(url), 5000))
    ws.on('error', () => { try { ws.close() } catch {} })
  } catch { /* 坏 URL 忽略 */ }
}
for (const url of RELAYS) connectRelay(url)
