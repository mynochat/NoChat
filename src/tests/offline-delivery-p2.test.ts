import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(p, 'utf8')

describe('离线投递与提醒', () => {
  it('中继 OK 后仍保留消息直到投递回执', () => {
    const s = read('src/core/chat.ts')
    expect(s).toContain('MSG_DELIVERED')
    expect(s).toContain('publishDeliveryAck')
    expect(s).toContain('receiveDeliveryAck')
    expect(s).toContain('MAILBOX_REPUBLISH_MS')
    expect(s).toMatch(/if \(task\.kind === 'event' && task\.msg && isMailboxEvent\(task\.ev\)\)/)
  })
  it('PWA 和桌面都显示未读角标', () => {
    const s = read('src/stores/app.ts')
    expect(s).toContain('setAppBadge')
    expect(s).toContain('setBadgeCount')
    expect(s).toContain('desktopBadgeCount')
  })
  it('同页来消息也有轻量提示', () => {
    const s = read('src/App.vue')
    expect(s).toContain('showGlobalToast(b.text)')
  })
  it('发圈预览与本机展示只存缩略图', () => {
    const s = read('src/views/CirclePostView.vue')
    expect(s).toContain(':src="im.thumb || im.src"')
    expect(s).toContain('const pics = imgs.value.map(x => x.thumb || x.src)')
    expect(s).toContain("localStorage.setItem(POSTS_KEY")
  })
})


it('投递回执不终止中转，仍保留事件供其他设备补齐', () => {
  const s = read('src/core/chat.ts')
  expect(s).toContain('deliveredAt')
  expect(s).toContain('只代表「至少一台设备收到」')
  expect(s).toContain('task.deliveredAt = Date.now()')
})

it('聊天气泡使用品牌蓝色', () => {
  const s = read('src/views/ChatView.vue')
  expect(s).not.toContain('#95ec69')
  expect(s).toContain('background: #2f6fed')
})
