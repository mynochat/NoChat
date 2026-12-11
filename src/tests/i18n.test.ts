/**
 * i18n 模块单测（07 篇验收点 1/3/4/6/8）
 * 重点：语言切换即时生效且持久化、12 词身份码永不翻译、术语例外、布局预算。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  i18n,
  setLocale,
  detectLocale,
  t,
  locale,
  checkI18nIntegrity,
  SUPPORTED_LOCALES,
} from '../i18n/index'
import { zhCN } from '../i18n/locales/zh-CN'
import { en } from '../i18n/locales/en'
import {
  isForbiddenKey,
  formatIdentityCode,
  normalizeIdentityCode,
  CANVAS_SAMPLE_WORDS,
  WORDLIST_VERSION,
} from '../i18n/identityCode'
import { checkLayoutBudget } from '../i18n/layout'
import { createApp } from 'vue'

// node 测试环境无 localStorage：用最小 mock 注入，验证持久化读写。
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
} as Storage)

describe('i18n · 默认语言与语言包', () => {
  it('默认 zh-CN，en 为首个目标语言', () => {
    expect(SUPPORTED_LOCALES).toEqual([
      'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'es', 'de', 'ru', 'pt',
    ])
    expect(zhCN['welcome.tagline']).toBe('一种更安静的聊天方式')
    expect(en['welcome.tagline']).toBe('A quieter way to chat')
  })

  it('中英词条 key 完全对齐、占位符一致、术语合规、布局预算达标', () => {
    expect(checkI18nIntegrity()).toEqual([])
  })

  it('布局预算：切到 en 后底栏/按钮词条不超限（语言切换不破布局）', () => {
    expect(checkLayoutBudget('zh-CN', zhCN)).toEqual([])
    expect(checkLayoutBudget('en', en)).toEqual([])
  })
})

describe('i18n · 语言切换（即选即生效、持久化、不动身份）', () => {
  beforeEach(() => {
    // 每个 case 从干净存储开始
    try {
      localStorage.clear()
    } catch {
      /* node 环境无 localStorage时忽略 */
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
})

describe('i18n · 12 词身份码永不翻译（07 §4.1 硬约束）', () => {
  it('词表版本唯一 nc-zh-256-v1，画布 12 词', () => {
    expect(WORDLIST_VERSION).toBe('nc-zh-256-v1')
    expect(CANVAS_SAMPLE_WORDS).toHaveLength(12)
  })

  it('任何 locale 下身份码渲染结果完全相同（不翻译、不换表）', () => {
    const zhCode = formatIdentityCode(CANVAS_SAMPLE_WORDS)
    expect(zhCode).toBe('苹果 山河 路灯 MKSE 飞鸟 冬天 海岸 清晨 松果 BOAT 星河 归途')
    setLocale('zh-CN')
    expect(formatIdentityCode(CANVAS_SAMPLE_WORDS)).toBe(zhCode)
    setLocale('en')
    expect(formatIdentityCode(CANVAS_SAMPLE_WORDS)).toBe(zhCode)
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

  it('英文包禁词零命中（Recovery Code / NoChat ID / Moments 等）', () => {
    expect(checkI18nIntegrity().filter((v) => v.includes('禁用写法'))).toEqual([])
  })
})
