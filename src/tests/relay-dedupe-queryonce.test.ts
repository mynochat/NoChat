// V080-relay-01 / V080-relay-02 行为回归（DSH 补，Codex #727 指派；静态字符串断言之外的运行时证明）
// ① 常驻订阅：同 ev.id 重复投递只投 handler 一次（9a3b13c 全局去重）
// ② queryOnce 走 rawHandlers：实时已收过的事件重查仍回调，且常驻 handler 不再重复（d65b1f9）
// ③ configure 过滤器变化 → 对已开 socket 同 subId CLOSE+REQ 刷新，不新建 socket；同签名不重发（00d5cfd）
// ④ 真实场景：live 收过 GROUP_META 后 fetchGroupMeta() 仍能取到群角色（Codex 要求的场景单测）
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { RelayClient, relay } from '../core/relay'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity } from '../core/crypto'
import { buildSignedEvent, dmTags, groupMetaTags } from '../core/events'
import { EVENT_KIND, type IdentityKeys, type WireEvent } from '../core/types'
import * as db from '../core/db'
import { createGroup } from '../core/chat'
import { fetchGroupMeta } from '../core/group'

class FakeWS {
  static OPEN = 1; static CONNECTING = 0; static CLOSED = 3
  static instances: FakeWS[] = []
  url: string
  readyState = FakeWS.CONNECTING
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((m: { data: string }) => void) | null = null
  sent: string[] = []
  constructor(url: string) { this.url = url; FakeWS.instances.push(this) }
  send(msg: string) { this.sent.push(msg) }
  close() { this.readyState = FakeWS.CLOSED; this.onclose?.() }
  open() { this.readyState = FakeWS.OPEN; this.onopen?.() }
  /** 模拟中继下发一帧（线上形状：pubkey 而非 pub） */
  push(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }) }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
/** 线上 NIP-01 形状：`pubkey`（客户端内部归一为 `pub`） */
function wire(ev: WireEvent) { return { ...ev, pubkey: ev.pub } }

describe('relay 去重 / queryOnce 旁路 / 订阅刷新（V080-relay-01/02 行为回归）', () => {
  let A: IdentityKeys

  beforeEach(async () => {
    Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true })
    FakeWS.instances = []
    ;(globalThis as any).WebSocket = FakeWS
    await db.clearAll()
    A = await deriveIdentity(randomSeed())
    await db.saveIdentity({ ...A, recoveryConfirmed: true, createdAt: Date.now() })
  })

  afterEach(() => {
    try { relay.disconnect() } catch { /* ignore */ }
    vi.restoreAllMocks()
  })

  it('① 同 ev.id 重复投递：常驻 handler 只收到一次；② 之后 queryOnce 重查仍回调（rawHandlers 旁路）', async () => {
    const r = new RelayClient()
    r.configure(A.edPubHex, [{ url: 'wss://r0', enabled: true }], [])
    r.connect()
    const ws = FakeWS.instances[0]
    ws.open()
    const live: string[] = []
    r.onEvent(ev => { live.push(ev.id) })
    const ev = await buildSignedEvent(A.edSeedHex, A.edPubHex, EVENT_KIND.DM, dmTags('peerX'), 'cipher')

    ws.push(['EVENT', 'nochat-sub', wire(ev)])
    await sleep(200)
    expect(live).toEqual([ev.id])

    // 中继重放 / 多中继重复投递同一事件 → 常驻 handler 不再收到
    ws.push(['EVENT', 'nochat-sub', wire(ev)])
    await sleep(200)
    expect(live).toEqual([ev.id])

    // queryOnce 重查同一事件（它已被 live 收过）：raw 回调仍必须收到
    const got: string[] = []
    const off = r.queryOnce([{ kinds: [EVENT_KIND.DM] }], 'q-recheck', e => { got.push(e.id) }, 400)
    ws.push(['EVENT', 'q-recheck', wire(ev)])
    await sleep(200)
    expect(got).toEqual([ev.id])
    expect(live).toEqual([ev.id]) // 常驻 handler 不被 queryOnce 重查重复触发
    off()
    r.disconnect()
  })

  it('③ configure 过滤器变化 → 已开 socket 同 subId CLOSE+REQ 刷新（不新建 socket）；同签名不重发', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1765800000000)
    const r = new RelayClient()
    r.configure(A.edPubHex, [{ url: 'wss://r0', enabled: true }], [])
    r.connect()
    const ws = FakeWS.instances[0]
    ws.open()
    expect(ws.sent.some(s => s.startsWith('["REQ","nochat-sub"'))).toBe(true)

    const before = ws.sent.length
    r.configure(A.edPubHex, [{ url: 'wss://r0', enabled: true }], ['authorX']) // 新增联系人 → authors 变化
    const added = ws.sent.slice(before)
    expect(added).toContain('["CLOSE","nochat-sub"]')
    const req = added.find(s => s.startsWith('["REQ","nochat-sub"'))
    expect(req).toBeTruthy()
    expect(req!).toContain('"authors":["authorX"]')
    expect(FakeWS.instances.length).toBe(1) // 没有新建 socket

    // 同签名（同一时刻、过滤器未变）再次 configure → 不重发
    const n = ws.sent.length
    r.configure(A.edPubHex, [{ url: 'wss://r0', enabled: true }], ['authorX'])
    expect(ws.sent.length).toBe(n)
    r.disconnect()
  })

  it('④ live 已收 GROUP_META 后 fetchGroupMeta 仍能取到角色（ev.id 去重不吞 queryOnce 重查）', async () => {
    const gid = await createGroup()
    relay.configure(A.edPubHex, [{ url: 'wss://r0', enabled: true }], [])
    relay.connect()
    const ws = FakeWS.instances[0]
    ws.open()
    expect(relay.hasConnection()).toBe(true)

    const live: string[] = []
    const off = relay.onEvent(ev => { live.push(ev.id) })

    // 群主（本机）发 GROUP_META(rev=1)：改名「群改名测试」
    const body = {
      g: gid, rev: 1, owner: A.edPubHex, admins: [], joinPolicy: 'confirm',
      name: '群改名测试', announcement: '', by: A.edPubHex, ts: Date.now()
    }
    const ev = await buildSignedEvent(
      A.edSeedHex, A.edPubHex, EVENT_KIND.GROUP_META, groupMetaTags(gid, 1, A.edPubHex), JSON.stringify(body)
    )

    // 1) 实时订阅先收到（进入全局去重表）
    ws.push(['EVENT', 'nochat-sub', wire(ev)])
    await sleep(200)
    expect(live).toEqual([ev.id])

    // 2) 之后 fetchGroupMeta 用 queryOnce 重查同一事件：rawHandlers 旁路应仍能回调 → receiveGroupMeta 落库
    const p = fetchGroupMeta(gid, 200)
    await sleep(60)
    ws.push(['EVENT', 'group-meta-test', wire(ev)])
    const roles = await p
    expect(roles).not.toBeNull()
    expect(roles!.owner).toBe(A.edPubHex)
    expect(roles!.rev).toBe(1)
    expect((await db.getGroup(gid))?.name).toBe('群改名测试')
    expect(live).toEqual([ev.id]) // 常驻 handler 未因重查重复触发
    off()
  })
})
