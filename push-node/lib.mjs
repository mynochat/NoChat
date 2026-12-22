import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { schnorr } from '@noble/curves/secp256k1.js'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'
import { x25519 } from '@noble/curves/ed25519.js'

// NoChat 用户推送节点核心库。
// 硬边界：节点只接收“谁该被提醒”的零内容提示，不读、不存、不转发消息正文。

const enc = new TextEncoder()
const dec = new TextDecoder()

export const PUSH_HINT_MAX_AGE_SEC = 300

export const KINDS = Object.freeze({
  PUSH_HINT: 1004,
  PUSH_NODE_ANNOUNCE: 1026,
  WAKE_GRANT: 1037,
})

export const HKDF_SALT = 'nochat-identity-v1'
const SECP_N_HEX = 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'
const HEX64 = /^[0-9a-fA-F]{64}$/
const HEX128 = /^[0-9a-fA-F]{128}$/
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/

function toHex(buf) {
  return Buffer.from(buf).toString('hex')
}
export function fromHex(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2) {
    throw new Error('invalid hex')
  }
  return new Uint8Array(Buffer.from(hex, 'hex'))
}
function toB64(buf) {
  return Buffer.from(buf).toString('base64')
}
function fromB64(value) {
  if (typeof value !== 'string' || !value.length) throw new Error('invalid base64')
  const buf = Buffer.from(value, 'base64')
  if (!buf.length) throw new Error('invalid base64')
  return new Uint8Array(buf)
}
function toB64Url(buf) {
  return Buffer.from(buf).toString('base64url')
}
function fromB64Url(value) {
  if (typeof value !== 'string' || !BASE64URL.test(value)) throw new Error('invalid base64url')
  return new Uint8Array(Buffer.from(value, 'base64url'))
}

function hkdf32(ikm, info) {
  const out = crypto.hkdfSync('sha256', ikm, Buffer.from(HKDF_SALT), enc.encode(info), 32)
  return new Uint8Array(out)
}

// 与 src/core/crypto.ts 的 secpScalar 逐字节一致：越界时退回 sha256(seed || 0x01)。
function secpScalar(seedBytes) {
  const h = toHex(seedBytes)
  const outOfRange = h === '00'.repeat(32)
    || Buffer.from(h, 'hex').compare(Buffer.from(SECP_N_HEX, 'hex')) >= 0
  if (!outOfRange) return seedBytes
  return nobleSha256(new Uint8Array([...seedBytes, 1]))
}

/** 严格对齐 src/core/crypto.ts：12B 种子 → HKDF → secp256k1/x25519 身份。 */
export async function deriveIdentity(seedHex) {
  if (typeof seedHex !== 'string' || !/^[0-9a-fA-F]{24}$/.test(seedHex)) {
    throw new Error('seedHex must be 12 bytes (24 hex chars)')
  }
  const seed = fromHex(seedHex)
  const edSeed = secpScalar(hkdf32(seed, 'ed25519'))
  const xSeed = hkdf32(seed, 'x25519')
  const edPub = schnorr.getPublicKey(edSeed)
  const xPub = x25519.getPublicKey(xSeed)
  return {
    seedHex: toHex(seed),
    edSeedHex: toHex(edSeed),
    xSeedHex: toHex(xSeed),
    edPubHex: toHex(edPub),
    xPubHex: toHex(xPub),
  }
}

function eventSerial(ev) {
  return JSON.stringify([0, ev.pub, ev.created_at, ev.kind, ev.tags, ev.content])
}
function eventId(ev) {
  return toHex(crypto.createHash('sha256').update(eventSerial(ev), 'utf8').digest())
}

/** NIP-01 口径：id = sha256([0,pub,created_at,kind,tags,content])，sig 签 32 字节 id。 */
export function buildSignedEvent({ pub, created_at, kind, tags, content }, edSeedHex) {
  if (!HEX64.test(pub || '')) throw new Error('invalid event pubkey')
  if (!Number.isInteger(created_at)) throw new Error('invalid created_at')
  if (!Number.isInteger(kind)) throw new Error('invalid kind')
  if (!Array.isArray(tags) || !tags.every(t => Array.isArray(t) && t.every(v => typeof v === 'string'))) {
    throw new Error('invalid event tags')
  }
  if (typeof content !== 'string') throw new Error('invalid event content')
  const unsigned = { pub, created_at, kind, tags, content }
  const id = eventId(unsigned)
  const sig = toHex(schnorr.sign(fromHex(id), secpScalar(fromHex(edSeedHex))))
  return { id, pub, created_at, kind, tags, content, sig }
}

export function verifyWireEvent(ev) {
  try {
    if (!ev || typeof ev !== 'object') return false
    if (!HEX64.test(ev.pub || '') || !HEX64.test(ev.id || '') || !HEX128.test(ev.sig || '')) return false
    if (!Number.isInteger(ev.created_at) || !Number.isInteger(ev.kind)) return false
    if (!Array.isArray(ev.tags) || !ev.tags.every(t => Array.isArray(t) && t.every(v => typeof v === 'string'))) return false
    if (typeof ev.content !== 'string') return false
    if (eventId(ev) !== ev.id.toLowerCase()) return false
    return schnorr.verify(fromHex(ev.sig), fromHex(ev.id), fromHex(ev.pub))
  } catch {
    return false
  }
}

export function tag(ev, name) {
  return ev?.tags?.find(t => Array.isArray(t) && t[0] === name)?.[1]
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}
function writeJson(file, value) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
}
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function loadConfig(configPath) {
  const cfg = readJson(configPath, null)
  if (!cfg || typeof cfg !== 'object') throw new Error(`config not found: ${configPath}`)
  if (!/^[0-9a-fA-F]{24}$/.test(cfg.seedHex || '')) throw new Error('config.seedHex must be 12 bytes (24 hex chars)')
  if (!Array.isArray(cfg.relays) || !cfg.relays.length || !cfg.relays.every(r => typeof r === 'string' && r.startsWith('wss://'))) {
    throw new Error('config.relays must contain at least one wss:// relay')
  }
  if (cfg.name !== undefined && typeof cfg.name !== 'string') throw new Error('config.name must be a string')
  if (cfg.deviceId !== undefined && typeof cfg.deviceId !== 'string') throw new Error('config.deviceId must be a string')
  const base = path.dirname(path.resolve(configPath))
  return {
    ...cfg,
    name: cfg.name || 'NoChat 推送节点',
    deviceId: cfg.deviceId || 'push-node',
    dataDir: path.resolve(base, cfg.dataDir || './data'),
    sinceSeconds: Number.isFinite(cfg.sinceSeconds) ? Number(cfg.sinceSeconds) : 7 * 24 * 3600,
    publishTimeoutMs: Number.isFinite(cfg.publishTimeoutMs) ? Number(cfg.publishTimeoutMs) : 10000,
  }
}

/** 本地生成/保存 P-256 VAPID；私钥只写 data/vapid.json。 */
export function ensureVapid(dataDir, subject = 'mailto:push-node@localhost') {
  const file = path.join(dataDir, 'vapid.json')
  const existing = readJson(file, null)
  if (existing) {
    if (!existing.publicKey || !existing.privateKey) throw new Error('invalid vapid.json')
    return existing
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const rawPublic = new Uint8Array(spki.subarray(-65))
  if (rawPublic.length !== 65 || rawPublic[0] !== 4) throw new Error('unexpected VAPID public key')
  const jwk = privateKey.export({ format: 'jwk' })
  if (!jwk.d) throw new Error('unexpected VAPID private key')
  const vapid = {
    version: 1,
    publicKey: toB64Url(rawPublic),
    privateKey: jwk.d,
    keyId: toHex(crypto.createHash('sha256').update(toB64Url(rawPublic), 'utf8').digest()).slice(0, 16),
    subject,
    createdAt: Date.now(),
  }
  writeJson(file, vapid)
  return vapid
}

export function loadGrants(dataDir) {
  const file = path.join(dataDir, 'grants.json')
  const stored = readJson(file, null)
  if (!stored) return { version: 1, grants: {} }
  if (!stored || typeof stored !== 'object' || !stored.grants || typeof stored.grants !== 'object') {
    throw new Error('invalid grants.json')
  }
  return { version: 1, grants: stored.grants }
}
export function saveGrants(dataDir, store) {
  writeJson(path.join(dataDir, 'grants.json'), store)
}
function grantKey(grant) {
  return [grant.ownerPub, grant.deviceId, grant.endpoint].join('|')
}

function validEndpoint(endpoint) {
  try {
    const u = new URL(endpoint)
    return u.protocol === 'https:' && !!u.hostname
  } catch {
    return false
  }
}
function validPushKeys(keys) {
  return !!keys && typeof keys.p256dh === 'string' && BASE64URL.test(keys.p256dh)
    && typeof keys.auth === 'string' && BASE64URL.test(keys.auth)
}

/** content = base64(ephPub) : base64(iv) : base64(cipher||tag)，与 crypto.ts encryptFor 一致。 */
export function encryptGrant({ nodeXPubHex, ownerPub, deviceId, endpoint, keys, expiresAt, createdAt, nodePub }) {
  const ephPriv = new Uint8Array(crypto.randomBytes(32))
  const ephPub = x25519.getPublicKey(ephPriv)
  const shared = x25519.scalarMult(ephPriv, fromHex(nodeXPubHex))
  if (!shared.length || shared.every(b => b === 0)) throw new Error('invalid x25519 shared secret')
  const plaintext = JSON.stringify({
    v: 1,
    ownerPub,
    nodePub,
    deviceId,
    endpoint,
    keys,
    expiresAt,
    createdAt,
  })
  const iv = new Uint8Array(crypto.randomBytes(12))
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(shared), Buffer.from(iv), { authTagLength: 16 })
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(plaintext, 'utf8')),
    cipher.final(),
    cipher.getAuthTag(),
  ])
  return `${toB64(ephPub)}:${toB64(iv)}:${toB64(encrypted)}`
}

export function decryptGrantContent(xSeedHex, content) {
  if (typeof content !== 'string') throw new Error('bad ciphertext envelope')
  const parts = content.split(':')
  if (parts.length !== 3 || parts.some(p => !p)) throw new Error('bad ciphertext envelope')
  const [ephB64, ivB64, cipherB64] = parts
  const shared = x25519.scalarMult(fromHex(xSeedHex), fromB64(ephB64))
  if (!shared.length || shared.every(b => b === 0)) throw new Error('invalid x25519 shared secret')
  const raw = fromB64(cipherB64)
  if (raw.length < 17) throw new Error('bad ciphertext')
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(shared), Buffer.from(fromB64(ivB64)), { authTagLength: 16 })
  decipher.setAuthTag(Buffer.from(raw.subarray(raw.length - 16)))
  const plain = Buffer.concat([decipher.update(Buffer.from(raw.subarray(0, raw.length - 16))), decipher.final()])
  return JSON.parse(dec.decode(plain))
}

/** 生成 WAKE_GRANT 事件，主要用于客户端对接参考和离线 smoke。 */
export function createGrantEvent({
  ownerSeedHex,
  nodeSeedHex,
  nodeXPubHex,
  nodePub,
  deviceId,
  endpoint,
  keys,
  expiresAtSec,
  createdAtSec = Math.floor(Date.now() / 1000),
}) {
  const owner = nodeSeedHex ? nodeSeedHex : null
  void owner
  return (async () => {
    const identity = await deriveIdentity(ownerSeedHex)
    const expiresAt = expiresAtSec * 1000
    const content = encryptGrant({
      nodeXPubHex,
      ownerPub: identity.edPubHex,
      nodePub,
      deviceId,
      endpoint,
      keys,
      expiresAt,
      createdAt: createdAtSec * 1000,
    })
    const tags = [
      ['p', nodePub],
      ['o', identity.edPubHex],
      ['x', String(expiresAtSec)],
      ['v', '1'],
    ]
    return buildSignedEvent({
      pub: identity.edPubHex,
      created_at: createdAtSec,
      kind: KINDS.WAKE_GRANT,
      tags,
      content,
    }, identity.edSeedHex)
  })()
}

/** 校验并保存 WAKE_GRANT；只接受指向本节点、签名者自证、未过期的授权。 */
export function acceptGrantEvent(ev, { nodePub, xSeedHex, grants, now = Date.now() }) {
  if (!ev || ev.kind !== KINDS.WAKE_GRANT) return { ok: false, reason: 'wrong-kind' }
  if (!verifyWireEvent(ev)) return { ok: false, reason: 'bad-signature' }
  if (tag(ev, 'p') !== nodePub) return { ok: false, reason: 'wrong-node' }
  if (tag(ev, 'o') !== ev.pub) return { ok: false, reason: 'owner-mismatch' }
  const expSec = Number(tag(ev, 'x'))
  if (!Number.isInteger(expSec) || expSec <= 0) return { ok: false, reason: 'bad-expiry' }
  if (expSec * 1000 <= now) return { ok: false, reason: 'expired' }

  let payload
  try {
    payload = decryptGrantContent(xSeedHex, ev.content)
  } catch {
    return { ok: false, reason: 'bad-ciphertext' }
  }
  if (!payload || payload.v !== 1) return { ok: false, reason: 'bad-payload' }
  if (payload.ownerPub !== ev.pub) return { ok: false, reason: 'owner-mismatch' }
  if (payload.nodePub && payload.nodePub !== nodePub) return { ok: false, reason: 'wrong-node' }
  if (typeof payload.deviceId !== 'string' || !payload.deviceId.trim()) return { ok: false, reason: 'bad-device' }
  if (!validEndpoint(payload.endpoint)) return { ok: false, reason: 'bad-endpoint' }
  if (!validPushKeys(payload.keys)) return { ok: false, reason: 'bad-keys' }
  const expiresAt = Number(payload.expiresAt)
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return { ok: false, reason: 'expired' }

  const grant = {
    ownerPub: ev.pub,
    deviceId: payload.deviceId,
    endpoint: payload.endpoint,
    keys: { p256dh: payload.keys.p256dh, auth: payload.keys.auth },
    expiresAt: Math.min(expSec * 1000, expiresAt),
    createdAt: Number(payload.createdAt) || now,
    sourceEventId: ev.id,
  }
  const key = grantKey(grant)
  grants.grants[key] = grant
  return { ok: true, key, grant }
}

export function pruneGrants(store, now = Date.now()) {
  const removed = []
  for (const [key, grant] of Object.entries(store.grants || {})) {
    if (!grant || !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now) {
      delete store.grants[key]
      removed.push(key)
    }
  }
  return removed
}

export function authorizedOwners(store, now = Date.now()) {
  return [...new Set(Object.values(store.grants || {})
    .filter(g => g && g.expiresAt > now)
    .map(g => g.ownerPub))]
}

/** 推送负载白名单：只有版本、类型、事件 ID、TTL。 */
export function buildPushPayload(type, eventId, ttl) {
  return { v: 1, type, eventIds: [eventId], ttl }
}

export function parsePushHint(ev, now = Date.now()) {
  if (!ev || ev.kind !== KINDS.PUSH_HINT || !verifyWireEvent(ev)) return null
  const ageSec = Math.floor(now / 1000) - Number(ev.created_at || 0)
  if (!Number.isFinite(ageSec) || ageSec > PUSH_HINT_MAX_AGE_SEC || ageSec < -30) return null
  const ownerPub = tag(ev, 'p')
  const eventId = tag(ev, 'e')
  const type = tag(ev, 't')
  const rawTtl = tag(ev, 'x')
  if (!HEX64.test(ownerPub || '') || !HEX64.test(eventId || '')) return null
  if (!type || !/^[a-zA-Z0-9_-]{1,32}$/.test(type)) return null
  if (rawTtl === undefined || rawTtl === '') return null
  let ttl = Number(rawTtl)
  if (!Number.isFinite(ttl)) return null
  ttl = Math.min(86400, Math.max(1, Math.floor(ttl)))
  if (type === 'call') ttl = 30
  return { ownerPub, eventId, type, ttl }
}

export function markSeen(seen, key, ttl, now = Date.now()) {
  const expiry = now + Math.max(60, ttl) * 1000
  const previous = seen.get(key)
  if (previous && previous > now) return false
  seen.set(key, expiry)
  return true
}
export function pruneSeen(seen, now = Date.now()) {
  for (const [key, expiry] of seen) if (expiry <= now) seen.delete(key)
}

function goneStatus(err) {
  const code = Number(err?.statusCode ?? err?.status)
  return code === 404 || code === 410
}

/**
 * 处理 PUSH_HINT。send 可注入，便于离线 smoke；生产由 sendWebPush 提供。
 * 任何失败都只影响提醒，不接触消息内容。
 */
export async function handlePushHintEvent(ev, ctx) {
  const now = ctx.now ?? Date.now()
  const hint = parsePushHint(ev, now)
  if (!authorizedOwners(ctx.grants, now).includes(hint.ownerPub)) {
    return { ok: false, reason: 'unauthorized-owner', delivered: 0 }
  }
  if (!markSeen(ctx.seen, `${hint.ownerPub}:${hint.eventId}`, hint.ttl, now)) {
    return { ok: true, duplicate: true, delivered: 0 }
  }
  const payload = buildPushPayload(hint.type, hint.eventId, hint.ttl)
  const rows = Object.values(ctx.grants.grants || {}).filter(g => g && g.ownerPub === hint.ownerPub && g.expiresAt > now)
  let delivered = 0
  const invalidSubscriptions = []
  const errors = []
  for (const grant of rows) {
    try {
      await ctx.send({ grant, payload })
      delivered += 1
    } catch (err) {
      if (goneStatus(err)) {
        for (const [key, row] of Object.entries(ctx.grants.grants || {})) {
          if (row === grant) delete ctx.grants.grants[key]
        }
        invalidSubscriptions.push({ deviceId: grant.deviceId, status: Number(err.statusCode ?? err.status) })
      } else {
        errors.push({ deviceId: grant.deviceId, message: String(err?.message || err) })
      }
    }
  }
  return { ok: true, delivered, payload, invalidSubscriptions, errors }
}

export async function sendWebPush({ grant, payload, vapid, subject }) {
  const mod = await import('web-push')
  const webpush = mod.default || mod
  webpush.setVapidDetails(subject || vapid.subject, vapid.publicKey, vapid.privateKey)
  await webpush.sendNotification(
    { endpoint: grant.endpoint, keys: grant.keys },
    JSON.stringify(payload),
    { TTL: payload.ttl, urgency: payload.type === 'call' ? 'high' : 'normal' },
  )
}

export async function createAnnounceEvent({ config, identity, vapid, createdAtSec = Math.floor(Date.now() / 1000) }) {
  const content = JSON.stringify({
    pubkey: identity.edPubHex,
    xpub: identity.xPubHex,
    vapidPublicKey: vapid.publicKey,
    name: config.name,
    ts: Date.now(),
    relays: config.relays,
  })
  const tags = [
    ['p', identity.edPubHex],
    ['d', config.deviceId],
    ['t', config.name],
    ['v', '1'],
  ]
  return buildSignedEvent({
    pub: identity.edPubHex,
    created_at: createdAtSec,
    kind: KINDS.PUSH_NODE_ANNOUNCE,
    tags,
    content,
  }, identity.edSeedHex)
}

export async function publishEvent(relayUrls, ev, { timeoutMs = 10000, log = () => {} } = {}) {
  const { default: WebSocket } = await import('ws')
  return Promise.all(relayUrls.map(url => new Promise(resolve => {
    let ws
    let timer
    let done = false
    const finish = (ok, detail) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { ws?.close() } catch {}
      resolve({ url, ok, detail })
    }
    try {
      ws = new WebSocket(url, { handshakeTimeout: timeoutMs })
      timer = setTimeout(() => finish(false, 'timeout'), timeoutMs)
      ws.on('open', () => ws.send(JSON.stringify(['EVENT', ev])))
      ws.on('message', raw => {
        try {
          const msg = JSON.parse(raw.toString())
          if (Array.isArray(msg) && msg[0] === 'OK' && msg[1] === ev.id) finish(!!msg[2], msg[3] || '')
        } catch {}
      })
      ws.on('error', err => finish(false, String(err?.message || err)))
      ws.on('close', () => finish(false, 'closed'))
    } catch (err) {
      finish(false, String(err?.message || err))
    }
  })))
}

/** 长连接：监听 WAKE_GRANT(1037) 与已授权 owner 的 PUSH_HINT(1004)。 */
export function createRelayListener({ config, identity, vapid, grants, log = () => {} }) {
  const sockets = new Set()
  const timers = new Set()
  const seen = new Map()
  let stopping = false
  let WebSocketImpl = null

  function filters() {
    const since = Math.max(0, Math.floor(Date.now() / 1000) - config.sinceSeconds)
    const all = [{ kinds: [KINDS.WAKE_GRANT], '#p': [identity.edPubHex], since }]
    const owners = authorizedOwners(grants)
    const hintSince = Math.max(0, Math.floor(Date.now() / 1000) - PUSH_HINT_MAX_AGE_SEC)
    if (owners.length) all.push({ kinds: [KINDS.PUSH_HINT], '#p': owners, since: hintSince })
    return all
  }
  function refreshSubscriptions() {
    const req = JSON.stringify(['REQ', 'nochat-push-node', ...filters()])
    for (const ws of sockets) {
      if (ws.readyState === 1) ws.send(req)
    }
  }
  async function handleEvent(ev) {
    if (ev?.kind === KINDS.WAKE_GRANT) {
      const res = acceptGrantEvent(ev, {
        nodePub: identity.edPubHex,
        xSeedHex: identity.xSeedHex,
        grants,
      })
      if (res.ok) {
        saveGrants(config.dataDir, grants)
        log(`grant accepted owner=${res.grant.ownerPub} device=${res.grant.deviceId}`)
        refreshSubscriptions()
      } else {
        log(`grant rejected reason=${res.reason}`)
      }
      return
    }
    if (ev?.kind === KINDS.PUSH_HINT) {
      const res = await handlePushHintEvent(ev, {
        grants,
        seen,
        subject: vapid.subject,
        send: ({ grant, payload }) => sendWebPush({ grant, payload, vapid }),
      })
      if (res.ok) {
        if (res.invalidSubscriptions?.length) saveGrants(config.dataDir, grants)
        log(`hint type=${res.payload?.type || '?'} delivered=${res.delivered || 0} duplicate=${!!res.duplicate}`)
      } else {
        log(`hint rejected reason=${res.reason}`)
      }
    }
  }
  function schedule(fn, delay) {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, delay)
    timer.unref?.()
    timers.add(timer)
  }
  async function connect(url) {
    if (stopping) return
    try {
      if (!WebSocketImpl) {
        const mod = await import('ws')
        WebSocketImpl = mod.default || mod.WebSocket || mod
      }
      if (stopping) return
      const ws = new WebSocketImpl(url, { handshakeTimeout: 10000 })
      let attempt = 0
      sockets.add(ws)
      ws.on('open', () => {
        attempt = 0
        log(`relay connected ${url}`)
        refreshSubscriptions()
      })
      ws.on('message', raw => {
        let msg
        try { msg = JSON.parse(raw.toString()) } catch { return }
        if (!Array.isArray(msg)) return
        if (msg[0] === 'EVENT' && msg[1]) {
          void handleEvent(msg[1]).catch(err => log(`handler error ${String(err?.message || err)}`))
        } else if (msg[0] === 'NOTICE') {
          log(`relay notice ${String(msg[1] || '')}`)
        }
      })
      ws.on('error', err => log(`relay error ${url} ${String(err?.message || err)}`))
      ws.on('close', () => {
        sockets.delete(ws)
        if (stopping) return
        const delay = Math.min(30000, 1000 * (2 ** attempt++))
        schedule(() => connect(url), delay)
      })
    } catch (err) {
      log(`relay connect failed ${url} ${String(err?.message || err)}`)
      schedule(() => connect(url), 5000)
    }
  }
  function start() {
    stopPrune = setInterval(() => {
      const removed = pruneGrants(grants)
      if (removed.length) saveGrants(config.dataDir, grants)
      pruneSeen(seen)
    }, 60000)
    stopPrune.unref?.()
    for (const url of config.relays) void connect(url)
  }
  function stop() {
    stopping = true
    if (stopPrune) clearInterval(stopPrune)
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const ws of sockets) {
      try { ws.close() } catch {}
    }
    sockets.clear()
  }
  let stopPrune = null
  return { start, stop, refreshSubscriptions, seen }
}
