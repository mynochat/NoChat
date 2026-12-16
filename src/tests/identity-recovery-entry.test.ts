import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// #1022：手机上「我已有身份」直接去输入 12 词身份码，不再先进「等待旧设备扫码交接」页。
describe('我已有身份直达输入身份码（#1022）', () => {
  it('IdentityView 的 existing() 与 InstallView 的 goRecover() 都指向 /identity/input', () => {
    const identity = readFileSync('src/views/IdentityView.vue', 'utf8')
    expect(identity).toMatch(/function existing\(\) \{ router\.push\('\/identity\/input'\) \}/)
    expect(identity).not.toContain("router.push('/recovery')")
    const install = readFileSync('src/views/InstallView.vue', 'utf8')
    expect(install).toMatch(/function goRecover\(\) \{ router\.push\('\/identity\/input'\) \}/)
  })
})