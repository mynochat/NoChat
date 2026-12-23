import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, toHex, fromHex, encryptFor, decryptFrom } from '../core/crypto'
import * as db from '../core/db'
import * as sync from '../core/sync'
import * as chat from '../core/chat'
import * as contacts from '../core/contacts'
import { relay } from '../core/relay'
import { EVENT_KIND, PROTOCOL_VERSION } from '../core/types'
import type { Profile, Contact, Group, WireEvent } from '../core/types'

// ============================================================
// T1-T14（方案 §5.2）：多端同步闭环、同步包合并、设备平等
// 单库内验证（module 级单例：db / relay 只能有一个实例），多设备语义用 deviceId 模拟。
// ============================================================

if (!globalThis.crypto) (globalThis as any).crypto = webcrypto
if (!(globalThis as any).btoa) (globalThis as any).btoa = (s: string) => Buffer.from(s, 'binary').toString('base64')
if (!(globalThis as any).atob) (globalThis as any).atob = (s: string) => Buffer.from(s, 'base64').toString('binary')

/** 记录所有发布出去的事件（相当于中继的收件箱） */
let published: WireEvent[] = []
function fakeRelay() {
  published = []
  ;(relay as any).publish = (ev: WireEvent) => { published.push(ev); return true }
  ;(relay as any).publishWithAck = async (ev: WireEvent) => { published.push(ev); return { id: ev.id, status: 'delivered' as const } }
  ;(relay as any).hasConnection = () => true
  ;(relay as any).configure = () => {}
  ;(relay as any).connect = () => {}
  ;(relay as any).closeSubscription = () => {}
  ;(relay as any).openTaggedSubscription = () => {}
  ;(relay as any).requestBackfill = () => {}
}

/**
 * 等异步副作用落地（副本/同步包是 fire-and-forget，真正 app 里由中继事件驱动）。
 * 副本发布链路经过 IndexedDB + webcrypto 多轮异步；5 个 tick 在并行负载下不够，
 * 会出现「同一套代码随机某个 T 断言 copy=[]」的假失败。20 个 tick 仍是零毫秒级等待，
 * 但足以让事件循环把 IDB 回调与 crypto 微任务排空；不改变任何断言语义。
 */
async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> { const started = Date.now(); while (Date.now() - started < timeoutMs) { if (await cond()) return; await new Promise(r => setTimeout(r, 5)) } }

async function settle(minMs = 120, quietTicks = 20, timeoutMs = 8000) { const started = Date.now(); let last = -1; let quiet = 0; while (Date.now() - started < timeoutMs) { const state = published.length * 1000 + sync.pendingSyncOps().length; if (state === last) quiet += 1; else { quiet = 0; last = state } if (quiet >= quietTicks && Date.now() - started >= minMs) return; await new Promise(r => setTimeout(r, 5)) } }
/** 切换到一台全新设备：换 deviceId + 清空本机消息/seq/去重状态（真实新设备本地为空）。 */
async function switchDevice(id: string) {
  await db.saveDeviceId(id)
  sync.resetDeviceIdCache()
  await db.resetLocalStateForTest()
}

const mkProfile = async (k: any, name: string): Promise<Profile> => ({
  pubkey: k.edPubHex, xpub: k.xPubHex, displayName: name, realName: '', avatar: '', bio: '',
  sig: 'sig', updatedAt: Date.now()
})

async function me(seedHex?: string) {
  const id = await deriveIdentity(seedHex ? fromHex(seedHex) : randomSeed())
  await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
  return id
}

describe('多端同步 T1-T14', () => {
  beforeEach(async () => {
    // 关键：先排空上一个用例遗留的 fire-and-forget 任务，再重置 published。
    // 否则上一用例的后台 publishSelfSync 会落到本用例新建的 published 数组里，
    // 让 T8/T9 随机拿到别的事件（跨用例污染，不是产品缺陷）。
    await settle(600, 10, 6000)
    await db.clearAll()
    sync._resetSyncQueue()
    sync.resetDeviceIdCache()
    fakeRelay()
  })

  // 每个用例结束后把 fire-and-forget 的后台副本/同步包任务排空，
  // 避免上一个测试未落地的异步任务泄漏到下一个测试，造成随机断言失败。
  afterEach(async () => { await settle(600) })

  // ---------- 消息副本 ----------

  it('T1 发消息会自动投一份 SELF_SYNC 副本（kind=1017，标签 p/d/sid 齐全）', async () => {
    const id = await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))

    const sent = await chat.sendDM(friend.edPubHex, { type: 'text', text: '你好' })
    // 只认这条消息自己的副本：addContact 会另发通讯录同步包（同样带 sid 标签），
    // 并行负载超过 800ms 防抖窗口时不能被误算成第二条消息副本。
    const isSentCopy = (e: WireEvent) => e.kind === EVENT_KIND.SELF_SYNC
      && e.tags.find(t => t[0] === 'sid')?.[1] === sent.clientId
    await waitFor(() => published.some(isSentCopy))
    await settle()

    const dm = published.filter(e => e.kind === EVENT_KIND.DM)
    const copy = published.filter(isSentCopy)
    expect(dm).toHaveLength(1)
    expect(copy).toHaveLength(1)
    // 副本只发给我自己，且带设备标签（用来判断"自己发的自己别吃"）
    expect(copy[0].tags.find(t => t[0] === 'p')?.[1]).toBe(id.edPubHex)
    expect(copy[0].tags.find(t => t[0] === 'd')?.[1]).toBe('dev-phone')
    expect(copy[0].tags.find(t => t[0] === 'sid')?.[1]).toBeTruthy()
    // 中继只看到密文：副本里不含明文
    expect(copy[0].content).not.toContain('你好')
    // 解开来是 op:'msg'，body 与原始 DM 一致
    const packet = await sync.openSelfSync(copy[0])
    expect(packet?.op).toBe('msg')
    expect((packet as any).body.text).toBe('你好')
    expect((packet as any).orig.content).toBe(dm[0].content)
  })

  it('T2 同一份身份的另一台设备收到副本后能看到这条消息（chat.ts:151 自发丢弃不再影响副本）', async () => {
    const id = await me()
    // 发送端是本机 device-phone
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))
    await chat.sendDM(friend.edPubHex, { type: 'text', text: '三端同号' })
    await waitFor(() => published.some(e => e.kind === EVENT_KIND.SELF_SYNC))
    await settle()
    const copy = published.find(e => e.kind === EVENT_KIND.SELF_SYNC)!
    await settle() // 等后台副本落库结束（L2 全局查会扫到 phone 刚写的行）

    // 换成另一台设备（PC）：本机 deviceId 变了，副本对它来说不是"自己发的"
    await switchDevice('dev-pc')
    const got = await chat.receiveEvent(copy)
    expect(got).not.toBeNull()
    expect(got!.plaintext).toBe('三端同号')
    expect(got!.convId).toBe(friend.edPubHex)
    expect(got!.from).toBe(id.edPubHex) // 标成"我的"，UI 右侧气泡
    expect(got!.status).toBe('sent')
    const list = await db.listMessages(friend.edPubHex)
    expect(list).toHaveLength(1)
  })

  it('T3 三重去重：同一副本重复投递 / 原始消息与副本并存，都只留一条气泡', async () => {
    const id = await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))
    await chat.sendDM(friend.edPubHex, { type: 'text', text: '只一条' })
    await settle()
    const dm = published.find(e => e.kind === EVENT_KIND.DM)!
    const copy = published.find(e => e.kind === EVENT_KIND.SELF_SYNC)!

    // 设备 PC：先收到副本，再收到原始 DM（顺序无关，clientId 兜住）
    await switchDevice('dev-pc')
    expect(await chat.receiveEvent(copy)).not.toBeNull()   // 副本落库
    expect(await chat.receiveEvent(copy)).toBeNull()       // L1/L3：同一副本再来 → 丢
    expect(await chat.receiveEvent(dm)).toBeNull()         // L2：原始消息的 clientId 已存在 → 丢
    const list = await db.listMessages(friend.edPubHex)
    expect(list).toHaveLength(1)
    expect(list[0].plaintext).toBe('只一条')
    void id
  })

  it('T4 发送端自己不吃自己的副本（d 标签 = 本机 deviceId 时丢弃）', async () => {
    await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))
    await chat.sendDM(friend.edPubHex, { type: 'text', text: '自己别重复' })
    await settle()
    const copy = published.find(e => e.kind === EVENT_KIND.SELF_SYNC)!
    // 仍是 dev-phone：副本是自己发的
    expect(await chat.receiveEvent(copy)).toBeNull()
    expect(await db.listMessages(friend.edPubHex)).toHaveLength(1)
  })

  it('T5 群消息同样投副本，别端收到后进同一个群会话', async () => {
    const id = await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const gid = await chat.createGroup()
    await chat.sendGroup(gid, { type: 'text', text: '群里说一句' })
    await settle()
    const copy = published.find(e => e.kind === EVENT_KIND.SELF_SYNC && e.tags.some(t => t[0] === 'sid'))!
    await switchDevice('dev-pc')
    const got = await chat.receiveEvent(copy)
    expect(got).not.toBeNull()
    expect(got!.convId).toBe(gid)
    expect(got!.kind).toBe('group')
    expect(got!.from).toBe(id.edPubHex)
    const list = await db.listMessages(gid)
    expect(list.filter(m => m.clientId === got!.clientId)).toHaveLength(1)
  })

  it('T6 自我副本：发送端发出的就是 op:note 副本，别端收到进 self 会话', async () => {
    await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    await chat.sendSelfNote({ type: 'text', text: '给自己留一句' })
    await settle()
    const note = published.find(e => e.kind === EVENT_KIND.SELF_SYNC)!
    await settle() // 等所有后台写入结束再切设备
    await switchDevice('dev-pc')
    const got = await chat.receiveEvent(note)
    expect(got).not.toBeNull()
    expect(got!.convId).toBe(chat.SELF_CONV)
    expect(got!.plaintext).toBe('给自己留一句')
  })

  it('T7 旧版 SELF_NOTE(1013) 仍能收（向后兼容），且与新版不重复', async () => {
    const id = await me()
    await switchDevice('dev-pc')
    const body = { v: '1', type: 'text' as const, text: '老版本笔记', clientId: 'legacy-1', seq: 1 }
    const content = await encryptFor(id.xPubHex, JSON.stringify(body))
    const { buildSignedEvent } = await import('../core/events')
    const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.SELF_NOTE, [['p', id.edPubHex], ['v', '1']], content)
    const got = await chat.receiveEvent(ev)
    expect(got).not.toBeNull()
    expect(got!.plaintext).toBe('老版本笔记')
    expect(await chat.receiveEvent(ev)).toBeNull() // 重复投递被去重
  })

  it('T8 seq 单发送端语义：同步到别端的 seq 会推高本机水位，本机后续不撞号', async () => {
    await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))
    for (let i = 0; i < 3; i++) await chat.sendDM(friend.edPubHex, { type: 'text', text: `第${i}条` })
    await waitFor(async () => {
      let n = 0
      for (const ev of published) {
        if (ev.kind !== EVENT_KIND.SELF_SYNC) continue
        const pkt = await sync.openSelfSync(ev)
        if (pkt && (pkt.op === 'msg' || pkt.op === 'note')) n += 1
      }
      return n >= 3
    })
    await settle()
    // 只取消息副本（op:'msg'），别把通讯录同步包（op:'contact'）当成副本。
    const msgCopies = []
    for (const ev of published) {
      if (ev.kind !== EVENT_KIND.SELF_SYNC) continue
      const pkt = await sync.openSelfSync(ev)
      if (pkt && (pkt.op === 'msg' || pkt.op === 'note')) msgCopies.push(ev)
    }
    const copy = msgCopies.pop()!
    expect(await db.getMaxSeq(friend.edPubHex)).toBe(3)
    await settle() // 等后台副本投递结束再切设备

    // PC 端收到 phone 的副本（seq=3），本地水位应被推到 3
    await switchDevice('dev-pc')
    expect(await db.getMaxSeq(friend.edPubHex)).toBe(0)
    await chat.receiveEvent(copy)
    expect(await db.getMaxSeq(friend.edPubHex)).toBe(3)
    expect(await db.nextSeq(friend.edPubHex)).toBe(4)
  })

  // ---------- 同步包 ----------

  it('T9 通讯录改动自动入队一条 op:contact，并带 rev/device', async () => {
    await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'), '老王备注')
    await settle()
    const ops = sync.pendingSyncOps()
    expect(ops).toHaveLength(1)
    expect(ops[0].op).toBe('contact')
    expect((ops[0] as any).act).toBe('put')
    expect((ops[0] as any).entry.pubkey).toBe(friend.edPubHex)
    expect((ops[0] as any).device).toBe('dev-phone')
    expect((ops[0] as any).rev).toBeGreaterThan(0)
    // 备注改名 / 删除各自入队（同一 key 合并成最后一次）
    await contacts.setRemark(friend.edPubHex, '新备注')
    expect(sync.pendingSyncOps()).toHaveLength(1)
    await contacts.removeContact(friend.edPubHex)
    const ops2 = sync.pendingSyncOps()
    expect(ops2).toHaveLength(1)
    expect((ops2[0] as any).act).toBe('del')
  })

  it('T10 离线时同步包不丢：无连接只入队，连上后 flush 一次发出', async () => {
    await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    ;(relay as any).hasConnection = () => false
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))
    await settle()
    expect(await sync.flushSyncQueue()).toBe(false)
    expect(published.filter(e => e.kind === EVENT_KIND.SELF_SYNC)).toHaveLength(0)
    expect(sync.pendingSyncOps()).toHaveLength(1)
    ;(relay as any).hasConnection = () => true
    expect(await sync.flushSyncQueue()).toBe(true)
    const sent = published.filter(e => e.kind === EVENT_KIND.SELF_SYNC)
    expect(sent).toHaveLength(1)
    expect(await sync.openSelfSync(sent[0])).toMatchObject({ op: 'contact' })
    expect(sync.pendingSyncOps()).toHaveLength(0)
  })

  it('T11 快照：新设备一次补齐通讯录/群/设备清单', async () => {
    const id = await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'))
    const gid = await chat.createGroup()
    await db.saveDevices([{ id: 'dev-phone', type: 'phone', name: '我的手机', ts: Date.now(), status: 'active', rev: 1 }])
    const snap = await sync.buildSnapshot()
    expect(snap.op).toBe('snapshot')
    expect(snap.contacts.map(c => c.pubkey)).toContain(friend.edPubHex)
    expect(snap.groups.map(g => g.id)).toContain(gid)
    expect(snap.devices.map(d => d.id)).toContain('dev-phone')
    expect(snap.device).toBe('dev-phone')

    // 新设备（空库，同号）应用快照 → 补齐
    await db.clearAll()
    await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    await switchDevice('dev-pc')
    expect(await sync.applySnapshot(snap)).toBe(true)
    expect((await db.listContacts()).map(c => c.pubkey)).toContain(friend.edPubHex)
    expect((await db.listGroups()).map(g => g.id)).toContain(gid)
    expect((await db.listDevices()).map(d => d.id)).toContain('dev-phone')
  })

  it('T12 别端上线广播会触发一份 snapshot（DEVICE_ANNOUNCE → 回快照）', async () => {
    await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const { buildSignedEvent } = await import('../core/events')
    const announce = await buildSignedEvent('00'.repeat(32), '00'.repeat(32), EVENT_KIND.DEVICE_ANNOUNCE, [['d', 'dev-pc']], '{}')
    // 设备事件只认本号签发：换个真身份重签
    const id = await db.getIdentity()
    const real = await buildSignedEvent(id!.edSeedHex, id!.edPubHex, EVENT_KIND.DEVICE_ANNOUNCE,
      [['p', id!.edPubHex], ['d', 'dev-pc'], ['v', '1']],
      JSON.stringify({ deviceId: 'dev-pc', type: 'desktop', name: '我的电脑', rev: Date.now() }))
    const devMod = await import('../core/device')
    await db.putContact({ pubkey: 'peer-peer-peer', addedAt: 1, displayName: 'Peer' } as any)
    const r = await devMod.handleDeviceEvent(real)
    expect(r).toBe('device')
    expect(await devMod.handleDeviceEvent(announce)).toBeNull() // 伪造/异号 → 忽略
    await new Promise(r2 => setTimeout(r2, 50)) // 回快照是异步的
    const snaps = published.filter(e => e.kind === EVENT_KIND.SELF_SYNC)
    expect(snaps.length).toBeGreaterThan(0)
    const packets = await Promise.all(snaps.map(e => sync.openSelfSync(e)))
    expect(packets.some(p => p?.op === 'snapshot')).toBe(true)
  })

  // ---------- 同步包应用 ----------

  it('T13 收到别端的 contact/group/setting 同步包后本地生效', async () => {
    await me()
    await switchDevice('dev-pc')
    const friend = await deriveIdentity(randomSeed())
    const card = await mkProfile(friend, '老王')
    const rev = Date.now()
    expect(await sync.receiveSyncPacket({ op: 'contact', act: 'put', entry: { pubkey: friend.edPubHex, remark: '老王', profile: card, addedAt: rev }, rev, device: 'dev-phone' })).toBe(true)
    expect((await db.getContact(friend.edPubHex))?.remark).toBe('老王')

    const g: Group = { id: 'g-sync', name: '同步来的群', announcement: '', key: 'k', keyVersion: 1, members: [{ pubkey: friend.edPubHex, invitedBy: friend.edPubHex }], createdAt: rev }
    expect(await sync.receiveSyncPacket({ op: 'group', act: 'put', entry: g, rev, device: 'dev-phone' })).toBe(true)
    expect((await db.getGroup('g-sync'))?.name).toBe('同步来的群')

    // 备份恒开：别端「关闭」包会被接收并消费水位，但本地读取仍恒为 true
    expect(await sync.receiveSyncPacket({ op: 'setting', key: 'msgBackupEnabled', value: false, rev, device: 'dev-phone' })).toBe(true)
    expect(await db.getMsgBackupEnabled()).toBe(true)

    // 自己发的包不会被自己应用（防回环）
    expect(await sync.receiveSyncPacket({ op: 'contact', act: 'put', entry: { pubkey: 'x', remark: '', addedAt: rev }, rev: rev + 1, device: 'dev-pc' })).toBe(false)
  })

  it('T14 端到端：A 端加好友 → 广播包 → B 端应用后通讯录一致', async () => {
    const id = await me()
    await db.saveDeviceId('dev-phone')
    sync.resetDeviceIdCache()
    const friend = await deriveIdentity(randomSeed())
    await contacts.addContact(await mkProfile(friend, '老王'), '同事')
    await settle()
    await sync.flushSyncQueue()
    const pktEv = published.find(e => e.kind === EVENT_KIND.SELF_SYNC)!
    const packet = await sync.openSelfSync(pktEv)
    expect(packet).not.toBeNull()

    // PC 端：换 deviceId，清空通讯录，只保留身份
    await db.clearAll()
    await db.saveIdentity({ ...id, recoveryConfirmed: true, createdAt: Date.now() })
    await switchDevice('dev-pc')
    expect(await db.listContacts()).toHaveLength(0)
    // receiveSyncPacket 只处理同步包（contact/group/setting/device/snapshot）；
    // 消息副本（op:'msg'/'note'）走 chat.receiveEvent，这里断言拿到的是同步包。
    const p = packet!
    if (p.op === 'msg' || p.op === 'note') throw new Error('expected a sync packet, got a message copy')
    expect(await sync.receiveSyncPacket(p)).toBe(true)
    const list = await db.listContacts()
    expect(list).toHaveLength(1)
    expect(list[0].pubkey).toBe(friend.edPubHex)
    expect(list[0].remark).toBe('同事')
    // protocol 不变：包本身仍是 v1 协议事件（老版本丢弃不报错）
    expect(pktEv.tags.find(t => t[0] === 'v')?.[1]).toBe(PROTOCOL_VERSION)
  })

  // ---------- 附带：契约 / 兼容 ----------

  it('SELF_SYNC 的 kind 值是 1017（协议常量冻结）', () => {
    expect(EVENT_KIND.SELF_SYNC).toBe(1017)
    expect(EVENT_KIND.SELF_NOTE).toBe(1013) // 老值不变，向后兼容
  })

  it('别人的事件解不开、伪造的副本不认', async () => {
    const id = await me()
    await switchDevice('dev-pc')
    const stranger = await deriveIdentity(randomSeed())
    const body = { v: '1', type: 'text', text: '我是冒牌的', clientId: 'evil', seq: 1 }
    const content = await encryptFor(stranger.xPubHex, JSON.stringify({ op: 'msg', sid: 'evil', conv: 'x', kind: 'dm', from: stranger.edPubHex, body, ts: Date.now() }))
    const { buildSignedEvent } = await import('../core/events')
    // 签名者不是本号 → 不认
    const forged = await buildSignedEvent(stranger.edSeedHex, stranger.edPubHex, EVENT_KIND.SELF_SYNC, [['p', id.edPubHex], ['d', 'dev-phone']], content)
    expect(await sync.openSelfSync(forged)).toBeNull()
    expect(await chat.receiveEvent(forged)).toBeNull()
    // 本号签名但密文是别人的公钥加密的 → 解不开 → 丢
    const badCipher = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.SELF_SYNC, [['p', id.edPubHex], ['d', 'dev-phone']], content)
    expect(await sync.openSelfSync(badCipher)).toBeNull()
  })

  it('Contact/Group 同步不改变本地消息（同步包只带通讯录/群元数据）', async () => {
    await me()
    await switchDevice('dev-pc')
    const rev = Date.now()
    await sync.receiveSyncPacket({ op: 'group', act: 'del', id: 'g-none', rev, device: 'dev-phone' })
    expect(await db.listMessages('g-none')).toHaveLength(0)
    void toHex
  })
})
