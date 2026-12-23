import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearAll, getKV } from '../core/db'
import { getRelayCount, loadRelayVault, addRelay, removeRelay, clearRelayVault } from '../core/relay-vault'

describe('P1 转话站加密库', () => {
  beforeEach(async () => { await clearAll() })
  afterEach(async () => { await clearAll() })

  it('首次读取自动迁移默认池，kv 存密文且不含 wss:// 明文', async () => {
    const list = await loadRelayVault()
    expect(list.length).toBeGreaterThanOrEqual(3)
    const cipher = await getKV<string>('relay-vault')
    expect(typeof cipher).toBe('string')
    expect(cipher).not.toContain('wss://')
    // 明文 store 已清空
    const keys = await getKV('relay-vault-key')
    expect(typeof keys).toBe('string')
  })

  it('getRelayCount 只返回条数', async () => {
    const n = await getRelayCount()
    expect(n).toBeGreaterThanOrEqual(3)
  })

  it('手动添加中继：入库但不暴露明文；可删除', async () => {
    await loadRelayVault()
    const before = await getRelayCount()
    expect(await addRelay('wss://example-relay.test')).toBe(true)
    expect(await getRelayCount()).toBe(before + 1)
    const cipher = await getKV<string>('relay-vault')
    expect(cipher).not.toContain('example-relay.test')
    await removeRelay('wss://example-relay.test')
    expect(await getRelayCount()).toBe(before)
  })

  it('非法地址拒绝', async () => {
    expect(await addRelay('http://not-ws.test')).toBe(false)
    expect(await addRelay('javascript:alert(1)')).toBe(false)
    expect(await addRelay('')).toBe(false)
  })

  it('清空后重新读取会恢复默认池', async () => {
    await clearRelayVault()
    const list = await loadRelayVault()
    expect(list.length).toBeGreaterThanOrEqual(3)
  })
})
