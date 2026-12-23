import { describe, it, expect, beforeEach } from 'vitest'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, fromHex } from '../core/crypto'
import { buildSignedEvent } from '../core/events'
import * as db from '../core/db'
import * as sync from '../core/sync'
import * as device from '../core/device'
import { relay } from '../core/relay'
import { EVENT_KIND } from '../core/types'
import type { DeviceInfo, WireEvent } from '../core/types'

// ============================================================
// 设备平等（方案 §3.4）：无主副、无控制密钥，移出=软下线 + rev 防重放。
// 单库单例，用 deviceId 切换模拟多台设备。
// ============================================================

if (!globalThis.crypto) (globalThis as any).crypto = webcrypto

let published: WireEvent[] = []
function fakeRelay() {
  published = []
  ;(relay as any).publish = (ev: WireEvent) => { published.push(ev); return true }
  ;(relay as any).hasConnection = () => true
  ;(relay as any).configure = () => {}
  ;(relay as any).connect = () => {}
  ;(relay as any).closeSubscription = () => {}
  ;(relay as any).openTaggedSubscription = () => {}
}
async function settle(n = 5) { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
async function switchDevice(id: string) {
  await db.saveDeviceId(id)
  sync.resetDeviceIdCache()
}

async function me(seedHex?: string) {
  const id = await deriveIdentity(seedHex ? fromHex(seedHex) : randomSeed())
  await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
  return id
}

describe('设备平等与软下线', () => {
  beforeEach(async () => {
    await db.clearAll()
    sync._resetSyncQueue()
    sync.resetDeviceIdCache()
    fakeRelay()
  })

  it('initMyDevice：分配 deviceId、登记清单，且绝不产生控制密钥', async () => {
    await me()
    const { id } = await device.initMyDevice()
    expect(id).toBeTruthy()
    expect(await db.getDeviceId()).toBe(id)
    const list = await db.listDevices()
    expect(list.some(d => d.id === id)).toBe(true)
    expect(list.find(d => d.id === id)?.status).toBe('active')
    // 三端平等：没有任何控制私钥/控制公钥痕迹
    const keys = await (await openDB('nochat', db.DB_VERSION)).getAllKeys('kv')
    const names = keys.map(String)
    expect(names).not.toContain('device-control')
    expect(names).not.toContain('trusted-control-pub')
    expect(names).not.toContain('login-nonce')
  })

  it('initMyDevice 幂等：重复调用不重复登记', async () => {
    await me()
    const a = await device.initMyDevice()
    const b = await device.initMyDevice()
    expect(b.id).toBe(a.id)
    expect((await db.listDevices()).filter(d => d.id === a.id)).toHaveLength(1)
  })

  it('announceDevice：发布 DEVICE_ANNOUNCE，别端收到后登记并回一份快照', async () => {
    await me()
    await db.saveDeviceId('dev-A')
    sync.resetDeviceIdCache()

    await device.announceDevice()
    await settle()

    const ann = published.find(e => e.kind === EVENT_KIND.DEVICE_ANNOUNCE)
    expect(ann).toBeTruthy()
    expect(ann!.tags.find(t => t[0] === 'd')?.[1]).toBe('dev-A')

    // 模拟一台有通讯录数据的新设备收到广播（空设备不再回空快照，避免污染中继）
    await db.saveDevices([])
    await db.putContact({ pubkey: 'peer-peer-peer', addedAt: 1, displayName: 'Peer' } as any)
    await switchDevice('dev-B')
    expect(await device.handleDeviceEvent(ann!)).toBe('device')
    expect((await db.listDevices()).find(d => d.id === 'dev-A')).toBeTruthy()
    // 别端上线 → 回一份全量快照（含设备清单）
    await settle(40)
    const snap = published.find(e => e.kind === EVENT_KIND.SELF_SYNC)
    expect(snap).toBeTruthy()
  })

  it('revokeDevice：身份签名 + rev 防重放，目标设备软下线（不锁屏、不清数据）', async () => {
    await me()
    await db.saveDeviceId('dev-A')
    sync.resetDeviceIdCache()
    // 清单里有 A、B 两台
    await db.saveDevices([
      { id: 'dev-A', type: 'desktop', name: '电脑', ts: 1, status: 'active', rev: 1 },
      { id: 'dev-B', type: 'phone', name: '手机', ts: 1, status: 'active', rev: 1 }
    ])

    // A 把 B 移出
    expect(await device.revokeDevice('dev-B')).toBe(true)
    await settle()
    const rev = published.find(e => e.kind === EVENT_KIND.DEVICE_REVOKE)!
    expect(rev).toBeTruthy()
    expect(rev.tags.find(t => t[0] === 'd')?.[1]).toBe('dev-B')
    expect((await db.listDevices()).find(d => d.id === 'dev-B')?.status).toBe('removed')

    // 模拟 B 端还没看到这次撤销：把 B 的本地记录恢复成撤销前的样子
    // （单库共享，A 的撤销已写进同一份清单；真实多端里 B 的本地还是旧 rev）
    await db.saveDevices([
      { id: 'dev-A', type: 'desktop', name: '电脑', ts: 1, status: 'active', rev: 1 },
      { id: 'dev-B', type: 'phone', name: '手机', ts: 1, status: 'active', rev: 1 }
    ])
    await switchDevice('dev-B')
    await db.putMessage({ id: 'm1', convId: 'x', kind: 'dm', from: 'me', to: 'x', type: 'text', plaintext: '旧消息', ciphertext: 'c', ts: 1, status: 'sent' })
    expect(await device.handleDeviceEvent(rev)).toBe('removed')
    expect(await device.amIRemoved()).toBe(true)
    expect((await db.listMessages('x')).length).toBe(1) // 软下线不清数据

    // 防重放：比本机记录更旧的撤销被忽略
    const id = (await db.getIdentity())!
    const stale = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.DEVICE_REVOKE,
      [['p', id.edPubHex], ['d', 'dev-B'], ['v', '1']],
      JSON.stringify({ targetDeviceId: 'dev-B', rev: 0, by: 'dev-A', ts: 0 }))
    expect(await device.handleDeviceEvent(stale)).toBeNull()
    expect((await db.listDevices()).find(d => d.id === 'dev-B')?.status).toBe('removed')
  })

  it('revokeDevice：不能移出自己', async () => {
    await me()
    await device.initMyDevice()
    const myId = (await db.getDeviceId())!
    expect(await device.revokeDevice(myId)).toBe(false)
    expect(published.filter(e => e.kind === EVENT_KIND.DEVICE_REVOKE)).toHaveLength(0)
  })

  it('renameDevice：改名写本地并同步，不改变状态', async () => {
    await me()
    await db.saveDeviceId('dev-A')
    sync.resetDeviceIdCache()
    const entry: DeviceInfo = { id: 'dev-A', type: 'desktop', name: '旧名', ts: 1, status: 'active', rev: 1 }
    await db.saveDevices([entry])

    await device.renameDevice('dev-A', '新名字')
    await settle()
    // 改名会入队一个设备同步包；立即冲刷队列让它发出去
    await sync.flushSyncQueue()
    await settle()
    const now = (await db.listDevices()).find(d => d.id === 'dev-A')!
    expect(now.name).toBe('新名字')
    expect(now.status).toBe('active')
    // 改名会入队一个设备同步包
    expect(published.some(e => e.kind === EVENT_KIND.SELF_SYNC)).toBe(true)
  })

  it('pairedDevices：包含已移出项（UI 显示灰字）', async () => {
    await me()
    await db.saveDevices([
      { id: 'd1', type: 'desktop', name: 'a', ts: 1, status: 'active', rev: 1 },
      { id: 'd2', type: 'phone', name: 'b', ts: 1, status: 'removed', rev: 2 }
    ])
    const list = await device.pairedDevices()
    expect(list).toHaveLength(2)
    expect(list.find(d => d.id === 'd2')?.status).toBe('removed')
  })

  it('旧的主副模型事件（DEVICE_GRANT/DEVICE_ROTATE）被忽略', async () => {
    await me()
    await db.saveDeviceId('dev-A')
    sync.resetDeviceIdCache()
    const id = (await db.getIdentity())!
    const grant = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.DEVICE_GRANT,
      [['p', id.edPubHex], ['d', 'dev-A'], ['v', '1']], '{}')
    expect(await device.handleDeviceEvent(grant)).toBeNull()
    expect(await db.isRemoved()).toBe(false)
  })

  it('purgeLegacyControlKeys：清掉历史控制密钥，不产生新数据', async () => {
    await me()
    const d = await openDB('nochat', db.DB_VERSION)
    await d.put('kv', 'device-control', 'x')
    await d.put('kv', 'trusted-control-pub', 'y')
    await d.put('kv', 'login-nonce', 'z')
    d.close()
    await db.purgeLegacyControlKeys()
    const keys = (await (await openDB('nochat', db.DB_VERSION)).getAllKeys('kv')).map(String)
    expect(keys).not.toContain('device-control')
    expect(keys).not.toContain('trusted-control-pub')
    expect(keys).not.toContain('login-nonce')
  })
})
