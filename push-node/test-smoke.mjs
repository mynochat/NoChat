import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as lib from './lib.mjs'

const NODE_SEED = '000102030405060708090a0b'
const OWNER_SEED = '0b0a09080706050403020100'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nochat-push-node-smoke-'))
let checks = 0
function ok(label) {
  checks += 1
  console.log(`ok ${checks} - ${label}`)
}

try {
  const identity = await lib.deriveIdentity(NODE_SEED)
  assert.equal(identity.edSeedHex, '1426a253985746ee583a804d20077226befab098257151e45938be59a63c50b1')
  assert.equal(identity.xSeedHex, '9ade89daf096843574199f5e1aa28b8737d8cf1e88f8ee4650b7f15e3e564245')
  assert.equal(identity.edPubHex, 'f37f6b998d010009d09bc9afdb6f5fbfec883a35aae7c7d787f88e7b1d26734f')
  assert.equal(identity.xPubHex, '304950854aca19182e13776e02b29ea3c80ac76142dbe213a63f51349adc7538')
  assert.deepEqual(await lib.deriveIdentity(NODE_SEED), identity)
  ok('12 字节种子派生与 src/core/crypto.ts 基线一致')

  const vapid = lib.ensureVapid(tmp)
  assert.equal(Buffer.from(vapid.publicKey, 'base64url').length, 65)
  assert.equal(Buffer.from(vapid.publicKey, 'base64url')[0], 4)
  assert.equal(Buffer.from(vapid.privateKey, 'base64url').length, 32)
  assert.deepEqual(lib.ensureVapid(tmp), vapid)
  ok('P-256 VAPID 私钥只存本地且公钥为 uncompressed base64url')

  const expSec = Math.floor(Date.now() / 1000) + 300
  const endpoint = 'https://example.invalid/push/smoke'
  const keys = {
    p256dh: Buffer.from('smoke-p256dh').toString('base64url'),
    auth: Buffer.from('smoke-auth').toString('base64url'),
  }
  const grantEvent = await lib.createGrantEvent({
    ownerSeedHex: OWNER_SEED,
    nodeXPubHex: identity.xPubHex,
    nodePub: identity.edPubHex,
    deviceId: 'smoke-device',
    endpoint,
    keys,
    expiresAtSec: expSec,
  })
  assert.equal(lib.verifyWireEvent(grantEvent), true)
  assert.equal(lib.verifyWireEvent({ ...grantEvent, content: `${grantEvent.content}x` }), false)
  const grants = { version: 1, grants: {} }
  const accepted = lib.acceptGrantEvent(grantEvent, {
    nodePub: identity.edPubHex,
    xSeedHex: identity.xSeedHex,
    grants,
  })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.grant.ownerPub, grantEvent.pub)
  assert.equal(accepted.grant.endpoint, endpoint)
  ok('WAKE_GRANT 验签、X25519 + AES-GCM 解密、授权落盘')

  const eventId = 'a'.repeat(64)
  const payload = lib.buildPushPayload('call', eventId, 30)
  assert.deepEqual(Object.keys(payload).sort(), ['eventIds', 'ttl', 'type', 'v'])
  assert.equal(payload.ttl, 30)
  const raw = JSON.stringify(payload)
  for (const banned of ['content', 'nickname', 'displayName', 'groupName', 'fromName', 'text', 'message', 'cipher', 'endpoint', 'keys']) {
    assert.equal(raw.toLowerCase().includes(banned.toLowerCase()), false, `payload leaked ${banned}`)
  }
  ok('推送负载只有 v/type/eventIds/ttl，无消息内容与身份元数据')

  const owner = await lib.deriveIdentity(OWNER_SEED)
  const hint = lib.buildSignedEvent({
    pub: owner.edPubHex,
    created_at: Math.floor(Date.now() / 1000),
    kind: lib.KINDS.PUSH_HINT,
    tags: [
      ['p', owner.edPubHex],
      ['e', eventId],
      ['t', 'call'],
      ['x', '60'],
      ['v', '1'],
    ],
    content: '',
  }, owner.edSeedHex)
  const seen = new Map()
  const sent = []
  const send = async ({ grant, payload: out }) => { sent.push({ grant, payload: out }) }
  const delivered = await lib.handlePushHintEvent(hint, { grants, seen, send })
  assert.equal(delivered.delivered, 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].payload.type, 'call')
  assert.equal(sent[0].payload.ttl, 30)
  const duplicate = await lib.handlePushHintEvent(hint, { grants, seen, send })
  assert.equal(duplicate.duplicate, true)
  assert.equal(sent.length, 1)
  ok('PUSH_HINT 验签、来电 30 秒 TTL、事件 ID 去重')

  const staleHint = lib.buildSignedEvent({
    pub: owner.edPubHex,
    created_at: Math.floor(Date.now() / 1000) - 900,
    kind: lib.KINDS.PUSH_HINT,
    tags: [['p', owner.edPubHex], ['e', 'c'.repeat(64)], ['t', 'dm'], ['x', '30'], ['v', '1']],
    content: '',
  }, owner.edSeedHex)
  assert.equal(lib.parsePushHint(staleHint), null)
  ok('过期 PUSH_HINT 被拒绝，昨天事件不会今天弹通知')

  const goneHint = lib.buildSignedEvent({
    pub: owner.edPubHex,
    created_at: Math.floor(Date.now() / 1000),
    kind: lib.KINDS.PUSH_HINT,
    tags: [
      ['p', owner.edPubHex],
      ['e', 'b'.repeat(64)],
      ['t', 'dm'],
      ['x', '30'],
      ['v', '1'],
    ],
    content: '',
  }, owner.edSeedHex)
  const gone = Object.assign(new Error('subscription gone'), { statusCode: 410 })
  const goneResult = await lib.handlePushHintEvent(goneHint, {
    grants,
    seen,
    send: async () => { throw gone },
  })
  assert.equal(goneResult.invalidSubscriptions.length, 1)
  assert.equal(Object.keys(grants.grants).length, 0)
  ok('404/410 失效订阅自动清理')

  const freshEvent = await lib.createGrantEvent({
    ownerSeedHex: OWNER_SEED,
    nodeXPubHex: identity.xPubHex,
    nodePub: identity.edPubHex,
    deviceId: 'expire-device',
    endpoint,
    keys,
    expiresAtSec: expSec,
  })
  const fresh = lib.acceptGrantEvent(freshEvent, {
    nodePub: identity.edPubHex,
    xSeedHex: identity.xSeedHex,
    grants,
  })
  assert.equal(fresh.ok, true)
  grants.grants[fresh.key].expiresAt = Date.now() - 1
  assert.deepEqual(lib.pruneGrants(grants, Date.now()), [fresh.key])
  const expiredEvent = await lib.createGrantEvent({
    ownerSeedHex: OWNER_SEED,
    nodeXPubHex: identity.xPubHex,
    nodePub: identity.edPubHex,
    deviceId: 'old-device',
    endpoint,
    keys,
    expiresAtSec: Math.floor(Date.now() / 1000) - 10,
  })
  const expired = lib.acceptGrantEvent(expiredEvent, {
    nodePub: identity.edPubHex,
    xSeedHex: identity.xSeedHex,
    grants,
  })
  assert.equal(expired.ok, false)
  assert.equal(expired.reason, 'expired')
  ok('过期 grant 不接收且定期清理生效')

  console.log(`smoke passed: ${checks} checks`)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}