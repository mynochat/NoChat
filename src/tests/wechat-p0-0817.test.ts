import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('0.8.17 微信式 P0 习惯', () => {
  it('消息页标题/搜索/加号菜单按 FigCraft NC-001 收敛（0.8.21：搜索常驻 + 新的朋友入口）', () => {
    const s = read('src/views/MessagesView.vue')
    expect(s).toContain("{{ t('home.tab.chats') }}")
    expect(s).toContain('async function focusSearch()')
    expect(s).not.toContain('v-if="searchOpen || q"')
    expect(s).toContain("router.push('/add-friend/scan')")
    expect(s).toContain("router.push('/requests')")
    expect(s).toContain("t('msg.self.label')")
    expect(s).toContain("t('msg.newFriends.desc')")
    expect(s).toContain("router.push('/add-friend/no')")
    expect(s).toContain('createGroup')
  })
  it('聊天详情支持置顶与免打扰', () => {
    const s = read('src/views/ChatDetailView.vue')
    expect(s).toContain('conversation-prefs')
    expect(s).toContain('async function togglePin()')
    expect(s).toContain('async function toggleMute()')
    expect(s).toContain("t('chatDetail.pin')")
    expect(s).toContain("t('chatDetail.mute')")
  })
  it('设置页隐藏离线提醒开关', () => {
    const s = read('src/views/SettingsView.vue')
    expect(s).not.toContain('开启离线提醒')
  })
  it('会话偏好只存本机', () => {
    const s = read('src/core/conversation-prefs.ts')
    expect(s).toContain("const KEY = 'nochat:conversation-prefs'")
    expect(s).toContain("import { getKV, setKV } from './db'")
  })
})

  it('单聊不显示已读状态，群聊保留', () => {
    const s = read('src/views/ChatView.vue')
    expect(s).toContain('v-if="isGroup && m.from === store.myPub && lastOwn && m.id === lastOwn.id"')
  })
