/**
 * i18n 模块单测（07 篇验收点 1/3/4/6/8 + 0.8.0 i18n 完整性）
 * 重点：10 语种 key 对齐、小语种不回退中文、语言切换即时生效、12 词身份码永不翻译、
 *       术语例外、布局预算、CI 可独立校验。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  i18n,
  setLocale,
  detectLocale,
  t,
  locale,
  registerLocale,
  SUPPORTED_LOCALES,
} from '../i18n/index'
import { checkI18nIntegrity, inspectI18nIntegrity } from '../i18n/integrity'
import { zhCN } from '../i18n/locales/zh-CN'
import { zhTW } from '../i18n/locales/zh-TW'
import { en } from '../i18n/locales/en'
import { ja } from '../i18n/locales/ja'
import { ko } from '../i18n/locales/ko'
import { fr } from '../i18n/locales/fr'
import { es } from '../i18n/locales/es'
import { de } from '../i18n/locales/de'
import { ru } from '../i18n/locales/ru'
import { pt } from '../i18n/locales/pt'
import type { MessageKey } from '../i18n/types'
import {
  isForbiddenKey,
  formatIdentityCode,
  normalizeIdentityCode,
  CANVAS_SAMPLE_WORDS,
  WORDLIST_VERSION,
} from '../i18n/identityCode'
import { checkLayoutBudget } from '../i18n/layout'
import { createApp } from 'vue'

const ALL_LOCALES = { 'zh-CN': zhCN, 'zh-TW': zhTW, en, ja, ko, fr, es, de, ru, pt }
const PARTIAL_LOCALES = ['de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru'] as const

// node 测试环境无 localStorage：用最小 mock 注入，验证持久化读写。
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
} as Storage)

describe('i18n · 默认语言与 10 语种语言包', () => {
  it('默认 zh-CN，en 为首个目标语言', () => {
    expect(SUPPORTED_LOCALES).toEqual([
      'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'es', 'de', 'ru', 'pt',
    ])
    expect(zhCN['settings.theme.system']).toBe('跟随系统')
    expect(en['settings.theme.system']).toBe('Follow system')
  })

  it('10 语种覆盖：源语言完整，小语种缺失项均可由 en 回退', () => {
    const report = inspectI18nIntegrity()
    for (const which of SUPPORTED_LOCALES) {
      expect(report.locales[which].extra, which + ' extra').toEqual([])
      expect(report.locales[which].placeholderMismatch, which + ' placeholder').toEqual([])
      if (PARTIAL_LOCALES.includes(which as (typeof PARTIAL_LOCALES)[number])) {
        expect(report.locales[which].missing.length, which + ' missing').toBeGreaterThan(0)
        expect(report.locales[which].missing.every(k => k in en)).toBe(true)
      } else {
        expect(report.locales[which].missing, which + ' missing').toEqual([])
      }
    }
    expect(Object.keys(zhCN)).toHaveLength(1467)
    expect(checkI18nIntegrity()).toEqual([])
  })

  it('7 个小语种只保留真实译文，不把英文副本写进运行时包', () => {
    const report = inspectI18nIntegrity()
    for (const which of PARTIAL_LOCALES) {
      const dict = ALL_LOCALES[which] as Record<string, string>
      expect(Object.keys(dict).length, which + ' keys').toBeLessThan(Object.keys(zhCN).length)
      expect(report.locales[which].missing.length, which + ' fallback').toBeGreaterThan(900)
      expect(report.locales[which].missing.every(k => k in en)).toBe(true)
    }
    for (const which of ['zh-CN', 'zh-TW', 'en'] as const) {
      expect(report.locales[which].missing).toEqual([])
      expect(report.locales[which].englishFallback).toEqual([])
    }
  })

  it('布局预算：切到 en 后底栏/按钮词条不超限（语言切换不破布局）', () => {
    expect(checkLayoutBudget('zh-CN', zhCN)).toEqual([])
    expect(checkLayoutBudget('en', en)).toEqual([])
  })
})

describe('i18n · 语言切换（即选即生效、持久化、不动身份）', () => {
  beforeEach(() => {
    try {
      localStorage.clear()
    } catch {
      /* node 环境无 localStorage 时忽略 */
    }
    setLocale('zh-CN')
  })

  it('切换后 t() 立刻返回英文，切回立刻返回中文（无需刷新）', () => {
    expect(t('settings.language')).toBe('语言')
    setLocale('en')
    expect(locale.value).toBe('en')
    expect(t('settings.language')).toBe('Language')
    setLocale('zh-CN')
    expect(t('settings.language')).toBe('语言')
  })

  it('切换写入 localStorage，下次 detectLocale() 读回（设备级偏好）', () => {
    setLocale('en')
    const detected = detectLocale()
    expect(detected.locale).toBe('en')
    expect(detected.source).toBe('stored')
  })

  it('插件挂载后视图全局 $t 随切换响应式更新', () => {
    const app = createApp({})
    app.use(i18n)
    setLocale('en')
    expect((app.config.globalProperties as Record<string, any>).$t('home.tab.circle')).toBe(
      'Circle',
    )
    setLocale('zh-CN')
    expect((app.config.globalProperties as Record<string, any>).$t('home.tab.circle')).toBe(
      '圈子',
    )
  })

  it('小语种逐条切换只回退 en，不显示中文源文案', () => {
    const han = /[\u3400-\u9fff]/
    const isAutonym = (key: string) => key.startsWith('settings.language.')
    const allKeys = Object.keys(zhCN) as MessageKey[]

    // 非日语语种：除语言自名外，界面文案不得残留中文汉字。
    for (const which of ['de', 'es', 'fr', 'ko', 'pt', 'ru'] as const) {
      setLocale(which)
      for (const key of allKeys) {
        const value = t(key)
        if (han.test(value) && !han.test(en[key]) && !isAutonym(key)) {
          throw new Error(which + ' / ' + key + ' 残留中文源文案: ' + value)
        }
      }
    }

    // 日语允许汉字，但“共同好友”模块旧值是简体中文残留，必须已换成英文源文本。
    setLocale('ja')
    const mutualKeys = allKeys.filter(
      (key) => key.startsWith('mutual.') || key === 'route.mutual',
    )
    for (const key of mutualKeys) {
      expect(t(key), 'ja / ' + key).toBe(en[key])
      expect(t(key), 'ja / ' + key).not.toBe(zhCN[key])
    }
    setLocale('zh-CN')
  })

  it('缺失 key 时按 当前语言 → en → zh-CN 回退，且绝不回显 key 名', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      registerLocale('de', { 'settings.language': 'Sprache' } as any)
      setLocale('de')
      expect(t('settings.language')).toBe('Sprache')
      expect(t('settings.theme.system')).toBe(en['settings.theme.system'])
      expect(t('settings.theme.system')).not.toBe(zhCN['settings.theme.system'])
      expect((t as any)('not.a.real.key')).toBe('')
      expect(warn).toHaveBeenCalled()
    } finally {
      registerLocale('de', de as any)
      setLocale('zh-CN')
      warn.mockRestore()
    }
  })
})

describe('i18n · 12 词身份码永不翻译（07 §4.1 硬约束）', () => {
  it('词表版本唯一 nc-zh-256-v1，画布 12 词', () => {
    expect(WORDLIST_VERSION).toBe('nc-zh-256-v1')
    expect(CANVAS_SAMPLE_WORDS).toHaveLength(12)
  })

  it('任何 locale 下身份码渲染结果完全相同（不翻译、不换表）', () => {
    const zhCode = formatIdentityCode(CANVAS_SAMPLE_WORDS)
    expect(zhCode).toBe('苹果 山河 路灯 MKSE 飞鸟 冬天 海岸 清晨 松果 BOAT 星河 归途')
    for (const which of SUPPORTED_LOCALES) {
      setLocale(which)
      expect(formatIdentityCode(CANVAS_SAMPLE_WORDS), which).toBe(zhCode)
    }
    // 全角/连续空白归一化后仍回到同一 canonical 串
    expect(normalizeIdentityCode('　苹果  山河\n路灯 ')).toBe('苹果 山河 路灯')
  })

  it('身份码词 key 属禁区：t() 拒绝翻译（防止有人把 12 词挪进语言包）', () => {
    for (const key of ['identity.code.word.0', 'mnemonic.word.1', 'identityCode.word']) {
      expect(isForbiddenKey(key)).toBe(true)
    }
    expect(() => (t as any)('identity.code.word.0')).toThrow(/identity-code data/)
    expect(isForbiddenKey('identity.code.title')).toBe(false)
    expect(() => t('identity.code.title')).not.toThrow()
  })

  it('12 词在无空白/全角输入下仍原样匹配，与 locale 无关', () => {
    const original = formatIdentityCode(CANVAS_SAMPLE_WORDS)
    setLocale('en')
    expect(formatIdentityCode(CANVAS_SAMPLE_WORDS)).toBe(original)
    expect(normalizeIdentityCode(formatIdentityCode(CANVAS_SAMPLE_WORDS))).toBe(original)
  })
})

describe('i18n · 术语例外（07 §4.2）', () => {
  it('NC号 → NC ID，身份码 → Identity Code，圈子 → Circle，转话站 → Relay Station', () => {
    setLocale('en')
    expect(t('friend.add.placeholder')).toBe('Enter NC ID')
    expect(t('identity.code.title')).toContain('Identity Code')
    expect(t('home.tab.circle')).toBe('Circle')
    expect(t('settings.relayStation')).toBe('Relay Station Settings')
    expect(t('group.role.owner')).toBe('Group Owner')
    expect(t('group.role.admin')).toBe('Admin')
  })

  it('10 个语言包禁词零命中（含全部回退值）', () => {
    const report = inspectI18nIntegrity()
    expect(checkI18nIntegrity().filter((v) => v.includes('禁用写法'))).toEqual([])
    expect(report.violations.filter((v) => v.includes('中文禁词'))).toEqual([])
  })
})


