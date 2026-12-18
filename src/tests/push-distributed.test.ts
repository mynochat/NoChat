import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import * as db from '../core/db'
import { relay } from '../core/relay'
import { deriveIdentity, decryptFrom } from '../core/crypto'
import { randomSeed } from '../core/mnemonic'
import { verifyEvent } from '../core/events'
import {
  announcePushNode,
  buildPushHint,
  discoverPushNodes,
  getPushGateway,
  isPushEnabled,
  pushDiagnostics,
  setPushGateway,
  setPushNodeVapidPublicKey,
  subscribePush,
  testPushDetailed
} from '../core/push'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from '../core/types'

async function saveIdentity(identity: Awaited<ReturnType<typeof deriveIdentity>>): Promise<void> {
  await db.saveIdentity({ ...identity, recoveryConfirmed: true, createdAt: Date.now() })
}

function makeVapidPublicKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(65))
  bytes[0] = 4
  return Buffer.from(bytes).toString('base64url')
}

async function setOneRelay(): Promise<void> {
  await db.clearRelayVault()
  await db.putRelay({ url: 'wss://relay.test', enabled: true })
}

function mockPublish(captured: WireEvent[]): void {
  vi.spyOn(relay, 'publish').mockImplementation((event: WireEvent) => {
    captured.push(event)
    return true
  })
}

function mockQuery(events: WireEvent[]): void {
  vi.spyOn(relay, 'queryOnce').mockImplementation(((filters: unknown, _subId: string, cb: (ev: WireEvent) => void) => {
    for (const event of events) cb(event)
    return () => {}
  }) as any)
}

function installPushEnv(subscribed = false): void {
  const endpoint = 'https://push.example/subscription'
  const subscription = {
    endpoint,
    toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh', auth: 'auth' } }),
    unsubscribe: vi.fn(async () => true)
  } as unknown as PushSubscription

  class FakeNotification {
    static permission: NotificationPermission = 'granted'
    static requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted')
  }
  vi.stubGlobal('Notification', FakeNotification)
  vi.stubGlobal('PushManager', class PushManagerStub {})
  vi.stubGlobal('navigator', {
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: {
          getSubscription: vi.fn(async () => subscribed ? subscription : null),
          subscribe: vi.fn(async () => subscription)
        }
      }),
      getRegistrations: vi.fn(async () => [{ active: true }])
    }
  })
}

describe('客户端分布式推送协议', () => {
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear()
      },
      configurable: true
    })
    await db.clearAll()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('节点公告：签名有效，标签和公开内容对齐', async () => {
    const nodeIdentity = await deriveIdentity(randomSeed())
    await saveIdentity(nodeIdentity)
    await db.saveDeviceId('node-device')
    await setOneRelay()
    const vapid = makeVapidPublicKey()
    await setPushNodeVapidPublicKey(vapid)
    const published: WireEvent[] = []
    mockPublish(published)

    const event = await announcePushNode('我的节点')
    const content = JSON.parse(event.content)

    expect(published).toHaveLength(1)
    expect(event.kind).toBe(EVENT_KIND.PUSH_NODE_ANNOUNCE)
    expect(await verifyEvent(event)).toBe(true)
    expect(firstTag(event.tags, TAGS.recipient)).toBe(nodeIdentity.edPubHex)
    expect(firstTag(event.tags, TAGS.device)).toBe('node-device')
    expect(firstTag(event.tags, TAGS.topic)).toBe('我的节点')
    expect(firstTag(event.tags, TAGS.version)).toBe('1')
    expect(content).toEqual({
      v: 1,
      pubkey: nodeIdentity.edPubHex,
      xpub: nodeIdentity.xPubHex,
      vapidPublicKey: vapid,
      name: '我的节点',
      ts: expect.any(Number),
      relays: expect.arrayContaining(['wss://relay.test'])
    })
  })

  it('节点发现：只返回 7 天内、验签且公钥对齐的公告', async () => {
    const nodeIdentity = await deriveIdentity(randomSeed())
    await saveIdentity(nodeIdentity)
    await db.saveDeviceId('node-device')
    await setOneRelay()
    const vapid = makeVapidPublicKey()
    await setPushNodeVapidPublicKey(vapid)
    mockPublish([])
    const announcement = await announcePushNode('friend-node')

    await db.saveDeviceId('subscriber-device')
    mockQuery([announcement])
    const nodes = await discoverPushNodes(20)

    expect(nodes).toHaveLength(1)
    expect(nodes[0].pubkey).toBe(nodeIdentity.edPubHex)
    expect(nodes[0].xpub).toBe(nodeIdentity.xPubHex)
    expect(nodes[0].vapidPublicKey).toBe(vapid)
    expect(nodes[0].deviceId).toBe('node-device')
    expect(nodes[0].eventId).toBe(announcement.id)
  })

  it('没有授权节点时明确失败，不退回中心网关', async () => {
    const identity = await deriveIdentity(randomSeed())
    await saveIdentity(identity)
    await db.saveDeviceId('device-a')
    await setOneRelay()
    installPushEnv()
    mockQuery([])

    await expect(subscribePush()).resolves.toEqual({ ok: false, reason: 'no-push-node' })
    await expect(getPushGateway()).resolves.toBe('')
  })

  it('订阅：生成加密 WAKE_GRANT，并保存节点公钥与过期时间', async () => {
    const identity = await deriveIdentity(randomSeed())
    await saveIdentity(identity)
    await db.saveDeviceId('node-device')
    await setOneRelay()
    const vapid = makeVapidPublicKey()
    await setPushNodeVapidPublicKey(vapid)
    const published: WireEvent[] = []
    mockPublish(published)
    const announcement = await announcePushNode('own-node')

    await db.saveDeviceId('subscriber-device')
    installPushEnv()
    mockQuery([announcement])
    published.length = 0

    const result = await subscribePush()
    expect(result).toEqual({ ok: true })

    const grant = published.find(event => event.kind === EVENT_KIND.WAKE_GRANT)
    expect(grant).toBeDefined()
    if (!grant) throw new Error('WAKE_GRANT 未发布')
    expect(await verifyEvent(grant)).toBe(true)
    expect(firstTag(grant.tags, TAGS.recipient)).toBe(identity.edPubHex)
    expect(firstTag(grant.tags, TAGS.owner)).toBe(identity.edPubHex)
    expect(firstTag(grant.tags, TAGS.device)).toBe('subscriber-device')
    expect(Number(firstTag(grant.tags, TAGS.expire))).toBeGreaterThan(Date.now() / 1000)
    expect(firstTag(grant.tags, TAGS.version)).toBe('1')
    expect(grant.content).not.toContain('endpoint')

    const envelope = JSON.parse(await decryptFrom(identity.xSeedHex, grant.content))
    expect(envelope).toMatchObject({
      endpoint: 'https://push.example/subscription',
      keys: { p256dh: 'p256dh', auth: 'auth' },
      ownerPub: identity.edPubHex,
      deviceId: 'subscriber-device',
      vapidPublicKey: vapid,
      relays: expect.arrayContaining(['wss://relay.test'])
    })
    expect(envelope.expiresAt).toBeGreaterThan(Date.now())
    expect(envelope.createdAt).toBeGreaterThan(0)

    const saved = await db.getKV<{ nodePubkey?: string; expiresAt?: number }>('push-subscription')
    expect(saved?.nodePubkey).toBe(identity.edPubHex)
    expect(saved?.expiresAt).toBeGreaterThan(Date.now())
  })

  it('PUSH_HINT 保持零内容，携带 p/e/t/x/d/v', async () => {
    const identity = await deriveIdentity(randomSeed())
    await saveIdentity(identity)
    await db.saveDeviceId('sender-device')

    const hint = await buildPushHint('b'.repeat(64), 'event-1', 'dm', 30)

    expect(hint.kind).toBe(EVENT_KIND.PUSH_HINT)
    expect(hint.content).toBe('')
    expect(await verifyEvent(hint)).toBe(true)
    expect(hint.tags).toContainEqual([TAGS.recipient, 'b'.repeat(64)])
    expect(hint.tags).toContainEqual([TAGS.event, 'event-1'])
    expect(hint.tags).toContainEqual([TAGS.topic, 'dm'])
    expect(hint.tags).toContainEqual([TAGS.expire, '30'])
    expect(hint.tags).toContainEqual([TAGS.device, 'sender-device'])
    expect(hint.tags).toContainEqual([TAGS.version, '1'])
  })

  it('订阅过期后 isPushEnabled 返回 false', async () => {
    const identity = await deriveIdentity(randomSeed())
    await saveIdentity(identity)
    await db.saveDeviceId('device-a')
    installPushEnv(true)
    const endpoint = 'https://push.example/subscription'
    await db.setKV('push-subscription', {
      endpoint,
      keys: { p256dh: 'p256dh', auth: 'auth' },
      relays: ['wss://relay.test'],
      pubkey: identity.edPubHex,
      deviceId: 'device-a',
      vapidPublicKey: makeVapidPublicKey(),
      expiresAt: Date.now() - 1000,
      nodePubkey: 'c'.repeat(64),
      createdAt: Date.now() - 10000
    })

    await expect(isPushEnabled()).resolves.toBe(false)
  })

  it('诊断返回节点、浏览器订阅、SW、relay、过期时间和平台说明', async () => {
    const identity = await deriveIdentity(randomSeed())
    await saveIdentity(identity)
    await db.saveDeviceId('device-a')
    await setOneRelay()
    installPushEnv(true)
    const nodePubkey = 'd'.repeat(64)
    await setPushGateway(`${nodePubkey},${'e'.repeat(64)}`)
    const endpoint = 'https://push.example/subscription'
    await db.setKV('push-subscription', {
      endpoint,
      keys: { p256dh: 'p256dh', auth: 'auth' },
      relays: ['wss://relay.test'],
      pubkey: identity.edPubHex,
      deviceId: 'device-a',
      vapidPublicKey: makeVapidPublicKey(),
      expiresAt: Date.now() + 60000,
      nodePubkey,
      createdAt: Date.now()
    })
    mockPublish([])

    const tested = await testPushDetailed()
    const diagnostics = await pushDiagnostics()

    expect(tested).toMatchObject({ ok: true, reason: 'hint-published' })
    expect(diagnostics.available).toBe(true)
    expect(diagnostics.permission).toBe('granted')
    expect(diagnostics.browserSubscribed).toBe(true)
    expect(diagnostics.swRegistered).toBe(true)
    expect(diagnostics.nodeCount).toBe(2)
    expect(diagnostics.primaryNode).toBe(nodePubkey)
    expect(diagnostics.relayCount).toBeGreaterThanOrEqual(1)
    expect(diagnostics.subscriptionExpiresAt).toBeGreaterThan(Date.now())
    expect(diagnostics.lastTest?.reason).toBe('hint-published')
    expect(diagnostics.platformNotes.length).toBeGreaterThan(0)
    expect(diagnostics.gateways).toEqual(diagnostics.nodes)
  })
})
