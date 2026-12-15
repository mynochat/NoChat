// DSH 独立复验（Codex #723 / #727）：V080-relay-01（00d5cfd）+ V080-relay-02（d65b1f9）
// 为什么另起一份：Codex 的 src/tests/relay-sub-refresh.test.ts 是 readFileSync 的**字符串断言**
// （只证明源码里有这些字样），不验证运行行为。本文件用 FakeWebSocket 真跑 RelayClient，
// 断言「同签名 configure 不发新 REQ」「过滤器变更恰好 1 次 CLOSE+REQ」「4 中继同 ev.id 只投一次」
// 「实时收过的事件 queryOnce 仍能取到」。断言写的是**应有行为**，跑红即表示缺陷仍在。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { RelayClient, toWireEvent } from '../src/core/relay'
import { buildSignedEvent } from '../src/core/events'
import { EVENT_KIND } from '../src/core/types'
import { deriveIdentity } from '../src/core/crypto'
import { randomSeed } from '../src/core/mnemonic'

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
  push(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }) }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const frames = (ws: FakeWS, op: string) => ws.sent.map(s => JSON.parse(s)).filter((a: any[]) => a[0] === op)
const reqs = (ws: FakeWS) => frames(ws, 'REQ')

let rc: RelayClient

beforeEach(() => {
  FakeWS.instances = []
  ;(globalThis as any).WebSocket = FakeWS
  rc = new RelayClient()
})
afterEach(() => { try { rc.disconnect() } catch { /* ignore */ } })

describe('V080-relay-01 · configure 过滤器签名（00d5cfd）', () => {
  it('同签名重复 configure（跨秒）→ 不新 socket、不发新 REQ', async () => {
    rc.configure('me', [{ url: 'wss://a', enabled: true }], ['authorA'])
    const ws = FakeWS.instances[0]
    ws.open()
    expect(reqs(ws).length).toBe(1)

    await sleep(1100) // 跨过 1 秒：since 是 configure 里按 Date.now() 重算的
    rc.configure('me', [{ url: 'wss://a', enabled: true }], ['authorA'])

    expect(FakeWS.instances.length).toBe(1)
    // 现状：subscriptionSig 里含 since → 跨秒即视为「变了」→ 又发 CLOSE+REQ，重放 7 天历史
    expect(reqs(ws).length).toBe(1)
  })

  it('过滤器真变更 → 不新 socket、恰好 1 次 CLOSE+REQ，且新作者进 filters', () => {
    rc.configure('me', [{ url: 'wss://a', enabled: true }], ['authorA'])
    const ws = FakeWS.instances[0]
    ws.open()
    const before = ws.sent.length

    rc.configure('me', [{ url: 'wss://a', enabled: true }], ['authorA', 'authorB'])

    const added = ws.sent.slice(before).map(s => JSON.parse(s))
    expect(FakeWS.instances.length).toBe(1)
    expect(added.filter((a: any[]) => a[0] === 'REQ').length).toBe(1)
    expect(added[0][0]).toBe('CLOSE')
    expect(added[0][1]).toBe('nochat-sub')
    const req = added.find((a: any[]) => a[0] === 'REQ')
    expect(JSON.stringify(req)).toContain('authorB')
  })
})

describe('V080-relay-02 · accept 去重 + queryOnce 旁路（d65b1f9 / 9a3b13c）', () => {
  it('4 中继投同一 ev.id → 常驻 handler 只收 1 次；queryOnce 仍能取到同事件', async () => {
    const keys = await deriveIdentity(randomSeed())
    const ev = await buildSignedEvent(keys.edSeedHex, keys.edPubHex, EVENT_KIND.DM, [['p', 'me'], ['v', '1']], 'cipher')
    const wire = toWireEvent(ev)

    rc.configure('me', [0, 1, 2, 3].map(i => ({ url: `wss://r${i}`, enabled: true })), ['authorA'])
    FakeWS.instances.forEach(w => w.open())
    expect(FakeWS.instances.length).toBe(4)

    const got: string[] = []
    rc.onEvent(e => got.push(e.id))
    // 4 个中继各下发同一条（模拟多中继 + 重放）
    FakeWS.instances.forEach(w => w.push(['EVENT', 'nochat-sub', wire]))
    await sleep(120)
    expect(got.length).toBe(1)

    // 再走 queryOnce 查同一事件：rawHandlers 不受 ev.id 去重影响
    const queried: string[] = []
    const off = rc.queryOnce([{ kinds: [EVENT_KIND.DM] }], 'group-meta-x', e => queried.push(e.id), 500)
    FakeWS.instances[0].push(['EVENT', 'group-meta-x', wire])
    await sleep(80)
    expect(queried.length).toBe(1)
    expect(got.length).toBe(1) // 常驻 handler 不会因旁路再收一次
    off()
  })
})
