import { describe, it, expect, beforeEach } from 'vitest'
import {
  RELAY_PRESETS, defaultRelays, nextRelay, hasDomesticRelay,
  relayPoolGap, MIN_RELAY_POOL, DOMESTIC_RELAY
} from '../core/config'
import { DEFAULT_RELAYS, listRelays, putRelay, clearAll, setRelayVault } from '../core/db'
import { ensureDefaultRelaysEnabled } from '../core/relay-defaults'

// 2026-12-19 实测：默认池只保留真实通过「握手 + EVENT OK + 离线可取回」三测的转话站。
// 旧池 8 条里有 3 条直接拒收 NoChat 事件（coinos/nostr.info/highlighter），
// 1 条从不回执也不落库（nostr.net）；已全部移出，避免客户端把一半时间浪费在死站上。
describe('默认中继池 · 实测可用节点', () => {
  const pool = defaultRelays()
  const REQUIRED = [
    'wss://relay.siamstr.com',
    'wss://relay.nostr.wirednet.jp',
    'wss://relay.ditto.pub',
    'wss://relay.minibolt.info'
  ]
  const REJECTED = [
    'wss://relay.coinos.io',
    'wss://relay.nostr.info',
    'wss://relay.nostr.net',
    'wss://relay.highlighter.com'
  ]

  it('总数不少于 MIN_RELAY_POOL，且全部 enabled', () => {
    expect(RELAY_PRESETS.length).toBeGreaterThanOrEqual(MIN_RELAY_POOL)
    expect(RELAY_PRESETS.length).toBeLessThanOrEqual(30)
    expect(pool.length).toBe(RELAY_PRESETS.length)
    for (const r of pool) expect(r.enabled).toBe(true)
  })

  it('每条 url 均为 wss://，无重复、无空白', () => {
    for (const r of RELAY_PRESETS) {
      expect(r.url.startsWith('wss://')).toBe(true)
      expect(r.url).toMatch(/^wss:\/\/[A-Za-z0-9.-]+/)
      expect(r.url).not.toMatch(/\s/)
    }
    expect(new Set(RELAY_PRESETS.map(r => r.url)).size).toBe(RELAY_PRESETS.length)
  })

  it('字段合法：region / icp / verified / enabled / priority', () => {
    for (const r of RELAY_PRESETS) {
      expect(['cn', 'global']).toContain(r.region)
      expect(typeof r.icp).toBe('string')
      expect(typeof r.verified).toBe('boolean')
      expect(typeof r.enabled).toBe('boolean')
      expect(Number.isInteger(r.priority)).toBe(true)
      expect(r.priority).toBeGreaterThanOrEqual(0)
    }
  })

  it('只保留实测通过三测的节点，已知拒收/不回执节点全部出池', () => {
    const urls = RELAY_PRESETS.map(r => r.url)
    for (const url of REQUIRED) expect(urls).toContain(url)
    for (const url of REJECTED) expect(urls).not.toContain(url)
    expect(RELAY_PRESETS.every(r => r.verified)).toBe(true)
    expect(RELAY_PRESETS.every(r => !r.url.includes('.example'))).toBe(true)
  })

  it('国内优先 + 全球兜底：两种 region 都有，cn 排在最前', () => {
    expect(hasDomesticRelay()).toBe(true)
    const cnCount = RELAY_PRESETS.filter(r => r.region === 'cn').length
    const globalCount = RELAY_PRESETS.filter(r => r.region === 'global').length
    expect(cnCount).toBeGreaterThanOrEqual(1)
    expect(globalCount).toBeGreaterThanOrEqual(1)
    expect(RELAY_PRESETS[0].region).toBe('cn')
  })

  it('priority 非递减，failover 顺序确定', () => {
    for (let i = 1; i < RELAY_PRESETS.length; i++) {
      expect(RELAY_PRESETS[i].priority).toBeGreaterThanOrEqual(RELAY_PRESETS[i - 1].priority)
    }
  })

  it('nextRelay 依次遍历所有节点后返回 null（连接失败自动切下一个）', () => {
    const all = pool.map(r => r.url).filter(u => !u.includes('.example'))
    const tried: string[] = []
    const seen = new Set<string>()
    let current = all[0]
    for (let i = 0; i < all.length; i++) {
      const next = nextRelay(current, tried)
      if (!next) break
      expect(seen.has(next.url)).toBe(false)
      seen.add(next.url)
      tried.push(current)
      current = next.url
    }
    expect(seen.size).toBe(all.length - 1)
    expect(nextRelay(current, tried)).toBeNull()
  })

  it('发版体检无缺口', () => {
    expect(relayPoolGap()).toEqual([])
  })
})

describe('运行时连接池 · 真实连接 = UI 展示池同源', () => {
  beforeEach(async () => { await clearAll() })

  it('DEFAULT_RELAYS 从 config 派生，全部 wss:// 且无 .example 占位', () => {
    const real = defaultRelays().filter(r => !r.url.includes('.example'))
    expect(DEFAULT_RELAYS).toEqual(real.map(r => ({ url: r.url, enabled: r.enabled })))
    expect(DEFAULT_RELAYS.length).toBeGreaterThanOrEqual(MIN_RELAY_POOL)
    for (const r of DEFAULT_RELAYS) {
      expect(r.url.startsWith('wss://')).toBe(true)
      expect(r.url).not.toContain('.example')
    }
  })

  it('新用户（空库）listRelays() 返回最新默认池', async () => {
    const list = await listRelays()
    expect(list.map(r => r.url).sort()).toEqual(DEFAULT_RELAYS.map(r => r.url).sort())
  })

  it('老用户旧默认库自动补入新线路，并清掉已失效旧默认站', async () => {
    for (const url of [
      'wss://relay.nostr.info', 'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.nostr.band'
    ]) await putRelay({ url, enabled: true })

    const list = await listRelays()
    for (const d of DEFAULT_RELAYS) expect(list.some(r => r.url === d.url)).toBe(true)
    // 老用户库里可能混着已失效的旧默认站；启动清理后必须移除
    await ensureDefaultRelaysEnabled()
    const cleaned = await listRelays()
    expect(cleaned.some(r => r.url === 'wss://relay.nostr.info')).toBe(false)
    for (const d of DEFAULT_RELAYS) expect(cleaned.some(r => r.url === d.url && r.enabled)).toBe(true)
    // 用户自己保留的其它站不能误删
    expect(cleaned.some(r => r.url === 'wss://relay.damus.io')).toBe(true)
  })

  it('用户自定义中继优先保留，不会被默认池覆盖', async () => {
    await putRelay({ url: 'wss://my.nas.example/relay', enabled: true })
    const list = await listRelays()
    expect(list.some(r => r.url === 'wss://my.nas.example/relay')).toBe(true)
  })

  it('setRelayVault 可一次性写入并在 listRelays 读回', async () => {
    await setRelayVault([{ url: 'wss://relay.siamstr.com', enabled: true }])
    const list = await listRelays()
    expect(list).toEqual([{ url: 'wss://relay.siamstr.com', enabled: true }])
  })
})
