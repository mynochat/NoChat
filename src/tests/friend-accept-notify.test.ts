import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('好友通过提示不误报', () => {
  it('只有本机发出过请求才提示，文案改为已添加为好友', () => {
    const store = readFileSync('src/stores/app.ts', 'utf8')
    expect(store).toContain('consumeSentRequest(ev.pub)')
    expect(store).toMatch(/if \(mine\) await notifyNewMessage/)
    const zh = readFileSync('src/i18n/locales/zh-CN.ts', 'utf8')
    expect(zh).toContain("'notify.accepted': \"已添加为好友\"")
    const sw = readFileSync('src/sw.ts', 'utf8')
    expect(sw).toContain("body: '已添加为好友'")
  })
})
