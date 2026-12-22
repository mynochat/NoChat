import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
describe('两处扫一扫即时反馈', () => {
  it('好友扫码与登录码扫码都立即显示状态，并覆盖全部语言', () => {
    const friend = readFileSync('src/views/FriendScanView.vue', 'utf8')
    const device = readFileSync('src/views/AddDeviceView.vue', 'utf8')
    expect(friend).toContain("phase.value = 'working'")
    expect(friend).toContain("t('friend.scan.working')")
    expect(device).toContain('scanWorking.value = true')
    expect(device).toContain("t('pair.cam.working')")
    for (const n of ['de','en','es','fr','ja','ko','pt','ru','zh-CN','zh-TW']) {
      const s = readFileSync(`src/i18n/locales/${n}.ts`, 'utf8')
      expect(s, n).toContain("'friend.scan.working':")
      expect(s, n).toContain("'pair.cam.working':")
    }
  })
})
