import { beforeEach, describe, expect, it } from 'vitest'
import { clearAll } from '../core/db'
import { isP2PRelayEnabled, setP2PRelayEnabled, runP2PRelayPoC } from '../core/p2p-relay-poc'

describe('用户互助转话站（强制开启）', () => {
  beforeEach(async () => { await clearAll() })

  it('默认开启，用户不可关闭；历史关闭值不再生效', async () => {
    expect(await isP2PRelayEnabled()).toBe(true)
    await setP2PRelayEnabled(false)
    expect(await isP2PRelayEnabled()).toBe(true)
    await setP2PRelayEnabled(true)
    expect(await isP2PRelayEnabled()).toBe(true)
  })

  it('无 WebRTC 环境时安全返回 unsupported（不抛错）', async () => {
    const r = await runP2PRelayPoC(50)
    expect(r.ok).toBe(false)
    expect(['unsupported', 'timeout', 'error']).toContain(r.reason)
  })
})
