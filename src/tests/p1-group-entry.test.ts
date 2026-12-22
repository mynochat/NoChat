// @vitest-environment jsdom
// W3 契约：①GroupView 群聊页补齐群资料/群公告/群成员/群管理四入口，跳 /group/:gid/{info,notice,members,manage}；
// ②GRP-18 口径校准——群主可移出任何其他成员、普通成员仅可移出自己邀请的非管理员，去掉"只能移出自己邀请的成员"误导；
// ③成员名继续优先 groupNick。纯 views，不碰 core。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const GV = readFileSync('src/views/GroupView.vue', 'utf-8')
const GI = readFileSync('src/views/GroupInfoView.vue', 'utf-8')

describe('P1 群聊页四入口契约', () => {
  it('GroupView 定义 go() 统一跳 /group/:gid/*', () => {
    expect(GV).toMatch(/function go\(path: string\) \{ router\.push\(`\/group\/\$\{gid\.value\}\/\$\{path\}`\) \}/)
  })

  it('四入口按钮分别跳 info / notice / members / manage', () => {
    for (const p of ['info', 'notice', 'members', 'manage']) {
      expect(GV, `缺少 go('${p}') 入口`).toContain(`go('${p}')`)
    }
  })

  it('四入口使用既有 i18n key，不硬编码中文', () => {
    for (const key of ["t('group.info.title')", "t('group.notice')", "t('group.members')", "t('group.manage.title')"]) {
      expect(GV, `入口未走 i18n: ${key}`).toContain(key)
    }
  })

  it('右上角三点打开群成员与群信息，标题仍可打开群管理抽屉', () => {
    expect(GV).toContain('name="more-horizontal"')
    expect(GV).toContain('@click="showManage = true"')
    expect(GV).toMatch(/nc-u-clickable-title" @click="showManage = true"/)
  })
})

describe('GRP-18 群主/普通成员移出口径契约', () => {
  it('canKick：群主可移出任何其他成员', () => {
    expect(GV).toMatch(/if \(roles\.value\.isOwner\) return pub !== roles\.value\.owner/)
  })

  it('canKick：普通成员不能移出群主/管理员，仅能移出自己邀请的', () => {
    expect(GV).toMatch(/if \(pub === roles\.value\.owner \|\| roles\.value\.admins\.includes\(pub\)\) return false/)
    expect(GV).toMatch(/m\.invitedBy === store\.myPub/)
  })

  it('移出提示按角色校准：群主分支存在且不再对所有角色显示"只能移出自己邀请的成员"误导', () => {
    expect(GV).toContain('const manageHint = computed(')
    expect(GV).toContain("if (roles.value?.isOwner) return '作为群主，你可以移出群内任何其他成员")
    // 抽屉不再无条件渲染 group.manage.hint，改为按角色的 manageHint
    expect(GV).toContain('{{ manageHint }}')
    expect(GV).not.toMatch(/nc-hint[^>]*>\{\{ t\('group\.manage\.hint'\) \}\}/)
  })

  it('GroupInfoView 明确口径分离注释：群管理仅群主、移出在群聊页实现', () => {
    expect(GI).toContain('GRP-18 裁决 8')
    expect(GI).toMatch(/const isOwner = computed\(\(\) => !!roles\.value\?\.isOwner\)/)
  })
})

describe('W2 群昵称优先保持回归', () => {
  for (const [name, src] of [['GroupView', GV], ['GroupInfoView', GI]] as const) {
    it(`${name} 名字函数仍优先 groupNick`, () => {
      expect(src).toContain('function groupNickOf(')
      const i = src.indexOf('const gn = groupNickOf(pub)')
      expect(i, '群昵称读取应存在').toBeGreaterThan(-1)
      expect(src.slice(i, i + 120)).toMatch(/const gn = groupNickOf\(pub\)\s*\n\s*if \(gn\) return gn/)
    })
  }
})
