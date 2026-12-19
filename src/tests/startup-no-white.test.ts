import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('启动不阻塞白屏', () => {
  it('默认转话站一次性写库，不逐条 putRelay', () => {
    const src = read('src/core/relay-defaults.ts')
    expect(src).toContain('setRelayVault(next)')
    expect(src).not.toContain('putRelay(')
    expect(read('src/core/db.ts')).toContain('export async function setRelayVault')
  })
  it('默认转话站启用不阻塞 store.init', () => {
    const src = read('src/stores/app.ts')
    expect(src).toContain('void ensureDefaultRelaysEnabled()')
    expect(src).not.toContain('await ensureDefaultRelaysEnabled()')
  })
})
