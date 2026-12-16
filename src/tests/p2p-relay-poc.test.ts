import { beforeEach, describe, expect, it } from 'vitest'
import { clearAll } from '../core/db'
import { isP2PRelayEnabled, setP2PRelayEnabled, runP2PRelayPoC } from '../core/p2p-relay-poc'

describe('P3 用户互助转话站 PoC', () => {
  beforeEach(async () => { await clearAll() })

  it('#1055 默认开启；可手动关闭/再开启', async () => {
    expect(await isP2PRelayEnabled()).toBe(true)
    await setP2PRelayEnabled(false)
    expect(await isP2PRelayEnabled()).toBe(false)
    await setP2PRelayEnabled(true)
    expect(await isP2PRelayEnabled()).toBe(true)
  })

  it('无 WebRTC 环境时安全返回 unsupported（不抛错）', async () => {
    const r = await runP2PRelayPoC(50)
    expect(r.ok).toBe(false)
    expect(['unsupported', 'timeout', 'error']).toContain(r.reason)
  })
})
