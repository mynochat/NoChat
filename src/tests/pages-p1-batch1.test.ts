import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('页面审查 P1 第一批（Codex lead）', () => {
  it('隐私预览开关真实覆盖消息列表自聊摘要与聊天搜索结果', () => {
    const prefs = read('src/core/privacy-prefs.ts')
    expect(prefs).toContain('PRIVACY_PREFS_EVENT')
    expect(prefs).toContain('dispatchEvent(new Event(PRIVACY_PREFS_EVENT))')
    const msg = read('src/views/MessagesView.vue')
    expect(msg).toContain('PRIVACY_PREFS_EVENT')
    expect(msg).toContain('refreshPreview')
    expect(msg).toMatch(/if \(!q\.value \|\| !previewEnabled\.value\) return \[\]/)
    expect(msg).toContain('preview: previewEnabled.value')
    const core = read('src/core/attachment.ts')
    expect(core).toContain('if (draft) return options.preview === false ? MESSAGE_SUMMARY.draft')
    const search = read('src/views/SearchView.vue')
    expect(search).toContain('PRIVACY_PREFS_EVENT')
    expect(search).toContain('refreshPreview')
    expect(search).toMatch(/if \(!hasQuery\.value \|\| !previewEnabled\.value\) return \[\]/)
  })

  it('ChatDetail 删除免打扰/置顶假入口，保留查找/清空/删除真实动作', () => {
    const v = read('src/views/ChatDetailView.vue')
    expect(v).not.toContain('nochat-chat-prefs')
    expect(v).not.toContain('localStorage.setItem')
    expect(v).not.toContain('暂未开放')
    expect(v).toContain("t('chatDetail.mute')")
    expect(v).toContain("t('chatDetail.pin')")
    expect(v).not.toContain(':disabled="true"')
    expect(v).toContain("t('chatDetail.findHistory')")
    expect(v).toContain("t('chatDetail.clear')")
    expect(v).toContain("t('chatDetail.deleteExit')")
  })

  it('好友资料的「介绍给朋友」直达 /introduce/:pubkey，不再保留禁用按钮', () => {
    const v = read('src/views/FriendProfileView.vue')
    expect(v).toContain('function introduce()')
    expect(v).toContain('router.push(`/introduce/${pubkey.value}`)')
    const line = v.split('\n').find(l => l.includes("t('mutual.introduce')")) || ''
    expect(line).toContain('@click="introduce"')
    expect(line).not.toContain('disabled')
  })

  it('GroupNotice 群角色改读 core getGroupRoles，不读 localStorage 假群主表', () => {
    const v = read('src/views/GroupNoticeView.vue')
    expect(v).not.toContain('nochat-group-roles')
    expect(v).toContain("import { getGroupRoles } from '../core/group'")
    expect(v).toContain('await getGroupRoles(gid.value, store.myPub)')
  })
})
