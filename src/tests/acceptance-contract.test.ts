// @vitest-environment jsdom
//
// 验收用例的可自动化部分（赛道 B）
//
// 目的：把「三端验收用例」里能静态判定的契约锁成测试，避免文档与代码脱节：
//  · 七项验收涉及的页面路由必须真实存在且有组件（不是 redirect 兜底）；
//  · 已废除的页面不得复活；
//  · 关键入口（加好友两路、通话、清空数据）必须挂在正确路由上；
//  · 语言包 10 种齐全，且每种与 zh-CN 的 key 集合一致（i18n 完整性）。
import { describe, it, expect } from 'vitest'
import { ROUTE_SPECS, routes } from '../router'
import { SUPPORTED_LOCALES } from '../i18n'
import { checkI18nIntegrity } from '../i18n/integrity'

const byName = (n: string) => ROUTE_SPECS.find(s => s.name === n)
/** 手机契约路由在 ROUTE_SPECS；PC/平板整页路由在独立注册表，两处都认。 */
const hasRealComponent = (n: string) => {
  const r = routes.find(x => x.name === n)
  if (!r) return false
  if (!(r as { component?: unknown }).component) return false
  const s = byName(n)
  return s ? !!s.component : true
}

describe('验收用例 · 七项要求涉及的页面必须真实存在', () => {
  it('A 三端首启与主壳：identity / add-device / messages / pc / tablet 全部真实组件', () => {
    for (const n of ['identity', 'add-device', 'messages', 'pc-main', 'tablet-chat']) {
      expect(hasRealComponent(n), `${n} 必须是真实组件`).toBe(true)
    }
  })

  it('B 消息：聊天页与发给自己会话入口存在', () => {
    expect(hasRealComponent('chat')).toBe(true)
    expect(hasRealComponent('messages')).toBe(true)
  })

  it('C 通话：/call/:convId 路由与组件已挂（真实链路待 Lead 合流，契约先锁）', () => {
    const s = byName('call')
    expect(s?.path).toBe('/call/:convId')
    expect(s?.shell).toBe('B') // 全屏裸壳，不套主壳
    expect(hasRealComponent('call')).toBe(true)
  })

  it('D 加好友三路：NC号 / 扫码 / 我的二维码 全部真实组件', () => {
    expect(hasRealComponent('add-friend-no')).toBe(true)
    expect(hasRealComponent('add-friend-scan')).toBe(true)
    expect(hasRealComponent('me-qr')).toBe(true)
  })

  it('E 通讯录与群聊：通讯录、群资料、群成员、群管理真实组件', () => {
    for (const n of ['contacts', 'contacts-groups', 'group-info', 'group-members', 'group-manage']) {
      expect(hasRealComponent(n), `${n} 必须是真实组件`).toBe(true)
    }
  })

  it('F 转话站：网络与转话站页真实组件', () => {
    expect(hasRealComponent('settings-network')).toBe(true)
  })

  it('G 外观 / 语言 / 字体 / 安全：全部真实组件', () => {
    for (const n of ['settings-appearance', 'settings-language', 'settings-font', 'account-security', 'privacy', 'clear-data']) {
      expect(hasRealComponent(n), `${n} 必须是真实组件`).toBe(true)
    }
  })
})

describe('验收用例 · 已废除页面不得复活', () => {
  it('欢迎页 / 锁屏三兄弟 / 身份扫码 / 身份码门禁 / 加好友汇聚页', () => {
    const names = new Set(ROUTE_SPECS.map(s => s.name))
    const paths = new Set(ROUTE_SPECS.map(s => s.path))
    for (const dead of ['welcome', 'lock', 'unlock', 'logout', 'identity-scan', 'me-phrase-reveal']) {
      expect(names.has(dead), `${dead} 不得复活`).toBe(false)
    }
    for (const p of ['/welcome', '/lock', '/unlock', '/logout', '/identity/scan', '/me/phrase/reveal']) {
      expect(paths.has(p), `${p} 不得复活`).toBe(false)
    }
    // 加好友汇聚页只允许是 redirect，不允许再有自己的组件
    const gather = byName('add-friend')
    expect(gather?.component).toBeFalsy()
    expect(gather?.redirectTo).toBe('/add-friend/no')
  })
})

describe('验收用例 · 关键红线', () => {
  it('清空数据是唯一带 danger 标记的路由', () => {
    const danger = ROUTE_SPECS.filter(s => s.meta?.danger).map(s => s.name)
    expect(danger).toEqual(['clear-data'])
  })

  it('底部四个 tab 与画布一致（消息/通讯录/圈子/我）', () => {
    const tabs = ROUTE_SPECS.filter(s => s.meta?.tab).map(s => s.name).sort()
    expect(tabs).toEqual(['circle', 'contacts', 'me', 'messages'])
  })

  it('PC / 平板 5 条整页路由全部裸壳 B', () => {
    for (const p of ['/pc', '/pc/contacts', '/pc/circle', '/pc/settings', '/tablet']) {
      const r = routes.find(x => x.path === p)
      expect(r, `${p} 必须注册`).toBeTruthy()
      expect((r!.meta as Record<string, unknown>).shell).toBe('B')
    }
  })
})

describe('验收用例 · 多语言', () => {
  it('10 种语言全部注册', () => {
    expect([...SUPPORTED_LOCALES]).toEqual([
      'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'es', 'de', 'ru', 'pt',
    ])
  })

  it('i18n 完整性自检零违规（key 集合 / 占位符 / 术语 / 布局预算）', () => {
    expect(checkI18nIntegrity()).toEqual([])
  })
})
