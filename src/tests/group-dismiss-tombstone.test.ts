import { describe, it, expect } from 'vitest'
import { webcrypto } from 'node:crypto'
import 'fake-indexeddb/auto'
import { isGroupDismissed, markGroupDismissed } from '../core/group'
if (!globalThis.crypto) (globalThis as any).crypto = webcrypto

describe('已解散群不再复活', () => {
  it('解散标记能阻止旧群钥匙重建群', async () => {
    const gid = '00000000-0000-4000-8000-000000000001'
    expect(await isGroupDismissed(gid)).toBe(false)
    await markGroupDismissed(gid)
    expect(await isGroupDismissed(gid)).toBe(true)
  })
})

