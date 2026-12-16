// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { correctEntryAfterInit } from '../router'

const read = (p: string) => readFileSync(p, 'utf8')

describe('页面审查 P0 第一批修复守卫（2026-12-15）', () => {
  it('P0-1 游客公开视频：无身份守卫放行 /v（correctEntryAfterInit 行为回归）', () => {
    // #947 后 App.vue 的守卫已重构为 correctEntryAfterInit(...)，旧源码字面量断言改为行为断言。
    const app = read('src/App.vue')
    expect(app).toContain('correctEntryAfterInit(')
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148'
    for (const path of ['/v', '/v/publish', '/v/abc123']) {
      expect(correctEntryAfterInit({ path, hasIdentity: false, deviceRemoved: false, hasGrantQuery: false, ua })).toBeNull()
    }
    // 非白名单主壳路径：无身份仍回入口
    expect(correctEntryAfterInit({ path: '/messages', hasIdentity: false, deviceRemoved: false, hasGrantQuery: false, ua })).toBe('/install')
  })

  it('P0-2 新建身份后启动监听与设备上线广播', () => {
    const v = read('src/views/IdentityCreateView.vue')
    expect(v).toMatch(/store\.startListening\(\)/)
    expect(v).toMatch(/store\.announceDevice\(\)/)
  })

  it('P0-3 动态详情：远端 core 动态按 id 查找，去掉 DEMO 假数据兜底，缺省显示「动态不存在」', () => {
    const v = read('src/views/CircleDetailView.vue')
    expect(v).toMatch(/loadCirclePosts/)
    expect(v).toMatch(/`core-\$\{p\.q\}` === postId\.value/)
    expect(v).not.toMatch(/DEMO/)
    expect(v).not.toMatch(/demo-lizhou/)
    expect(v).toMatch(/动态不存在/)
    expect(v).toMatch(/addCircleComment/)
    expect(v).toMatch(/setCircleLike/)
  })

  it('说法与行为一致：聊天空态不写消息同步（自聊除外）；退群/邀请文案按真实行为', () => {
    const zh = read('src/i18n/locales/zh-CN.ts')
    expect(zh).not.toMatch(/'chat\.empty\.desc': "[^"]*同步到你自己的其他设备/)
    expect(zh).toContain("'group.leave.desc2': '本机的群聊记录会一并清除。'")
    expect(zh).toContain("'group.chat.leaveConfirm': '退出这个群？退出后不再收到该群消息，本机的群聊记录会一并清除。'")
    expect(zh).not.toMatch(/'group\.invite\.hint': '需群主或管理员确认后才入群/)
    expect(zh).toMatch(/'group\.invite\.hint': '邀请后对方会直接加入群聊/)
  })
})
