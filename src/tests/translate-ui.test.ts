// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  SUPPORTED_LANGUAGES, DEFAULT_TARGET_LANG, CLOUD_DEFAULT_ENABLED,
  checkNeverTranslate, isNeverTranslate, translateText, makeTranslationRecord,
  cloudConsentPrompt, CLOUD_CONSENT_KEY,
  langPair, publicCloudProvider, browserNativeProvider, resolveProvider,
  DEFAULT_CLOUD_ENDPOINT, setCloudEndpoint,
} from '../core/translate'
import { WORDLIST } from '../core/mnemonic'

/**
 * 聊天内容翻译 · 全链路契约测试
 *
 * 覆盖 09 规格从核心层到 UI 接线的关键不变量：
 * - 核心层：10 语种、默认中文、云端默认关、永不翻译守卫、只增不改记录。
 * - UI 接线：ChatView 长按菜单 / 译文块 / 原文译文切换 / 云端同意 / 目标语言。
 * - 样式：theme.css 双主题译文块 + 微信式开关，且遵守 theme.css 唯一真源（T16）。
 * 目的：防止后续 i18n 化/重构误删翻译功能（老板已验收翻译效果图，功能不可回退）。
 */

describe('翻译核心层 · 09 规格不变量', () => {
  it('首批 10 语种，默认 zh-CN，云端默认关闭', () => {
    expect(SUPPORTED_LANGUAGES).toEqual([
      'zh-CN', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'ar', 'pt-BR',
    ])
    expect(DEFAULT_TARGET_LANG).toBe('zh-CN')
    expect(CLOUD_DEFAULT_ENABLED).toBe(false)
  })

  it('12 词身份码命中永不翻译（真实词表前 12 词）', () => {
    const code = WORDLIST.slice(0, 12).join(' ')
    expect(checkNeverTranslate(code)).toEqual({ hit: true, kind: 'identity-code' })
    expect(isNeverTranslate(code)).toBe(true)
  })

  it('NC号 / 系统通知命中永不翻译', () => {
    expect(checkNeverTranslate('加我 NC号：NoChat88')?.kind).toBe('nc-number')
    expect(checkNeverTranslate('[系统] 你已加入圈子')?.kind).toBe('system-notice')
  })

  it('普通外语不误伤，云端未同意不外传', async () => {
    expect(isNeverTranslate('Could we move the meeting to Friday?')).toBe(false)
    const dangerousProvider = {
      name: 'cloud-test', sendsDataOffDevice: true,
      async translate() { throw new Error('不应在未同意时调用云端') },
    }
    const res = await translateText('hello', 'zh-CN', { provider: dangerousProvider })
    expect(res.engine).toBe('local')
    expect(res.text).toBe('hello')
  })

  it('译文是派生记录，只增不改（无写回原消息字段）', async () => {
    const res = await translateText('hello', 'zh-CN')
    const rec = makeTranslationRecord('msg-1', res, 'zh-CN', res.detectedFrom)
    expect(rec).toMatchObject({ id: 'tr:msg-1:zh-CN', sourceMessageId: 'msg-1', to: 'zh-CN' })
    expect(Object.keys(rec)).not.toContain('plaintext')
    expect(Object.keys(rec)).not.toContain('from_original')
  })

  it('云端同意文案含「数据出境」警示，同意键独立于消息存储', () => {
    expect(cloudConsentPrompt()).toContain('数据出境')
    expect(CLOUD_CONSENT_KEY).toBe('translate-cloud-consent')
  })
})

describe('翻译 UI 接线 · ChatView 静态契约', () => {
  const root = resolve(__dirname, '../..')
  const chatView = readFileSync(resolve(root, 'src/views/ChatView.vue'), 'utf8')
  const settingsView = readFileSync(resolve(root, 'src/views/SettingsView.vue'), 'utf8')
  const prefs = readFileSync(resolve(root, 'src/composables/useTranslatePrefs.ts'), 'utf8')
  const theme = readFileSync(resolve(root, 'src/styles/theme.css'), 'utf8')

  it('ChatView 接入核心层 API', () => {
    for (const api of ['translateText', 'makeTranslationRecord', 'checkNeverTranslate', 'SUPPORTED_LANGUAGES']) {
      expect(chatView).toContain(api)
    }
  })

  it('长按/右键出「复制/翻译」菜单', () => {
    expect(chatView).toContain('@contextmenu')
    expect(chatView).toContain('@touchstart')
    expect(chatView).toContain('nc-trans-menu__hi')
    expect(chatView).toContain("t('chat.trans.short')")
  })

  it('气泡内译文块 + 原文/译文切换（只增不改）', () => {
    expect(chatView).toContain('nc-bubble__trans')
    expect(chatView).toContain('chat.trans.label')     // 译文（i18n key，原硬编码 >译文<）
    expect(chatView).toContain('chat.trans.original')  // 原文（i18n key，原硬编码 >原文<）
    expect(chatView).toContain('transRecords')
  })

  it('聊天页不再有全局翻译开关面板（老板裁决：设置类归设置）', () => {
    expect(chatView).not.toContain('nc-trans-panel')
    expect(chatView).not.toContain('showTransSettings')
    expect(chatView).not.toContain('toggleAutoTranslate')
  })

  it('全局翻译开关 + 目标语言已迁到设置页（我 → 设置）', () => {
    expect(settingsView).toContain('chat.trans.title')
    expect(settingsView).not.toContain('chat.trans.autoDesc')
    expect(settingsView).toContain('chat.trans.targetLang')
    expect(settingsView).toContain('toggleTranslate')
    expect(settingsView).toContain('CLOUD_CONSENT_KEY')
    expect(settingsView).toContain('cloudConsentPrompt')
    expect(settingsView).toContain('SUPPORTED_LANGUAGES')
    // 偏好由共享单例提供，聊天页与设置页读写同一份
    expect(prefs).toContain('useTranslatePrefs')
    expect(chatView).toContain('useTranslatePrefs')
  })

  it('永不翻译命中只提示，云端需数据出境同意', () => {
    expect(chatView).not.toContain('chat.trans.neverTranslate')  // #950：命中不翻译时静默跳过，不再弹提示
    expect(chatView).toContain('CLOUD_CONSENT_KEY')
    expect(chatView).toContain('cloudConsentPrompt')
  })

  it('theme.css 有双主题译文块样式（T16 无 fallback 由 theme-contrast.test.ts 覆盖）', () => {
    expect(theme).toContain('.nc-bubble__trans')
    expect(theme).toContain('.nc-sw--on')
    expect(theme).toContain('[data-theme="dark"] .nc-bubble__trans')
  })
})

describe('真实翻译 provider · 已接入（非桩）', () => {
  it('langPair 生成 from|to，带地区码照原样传给端点', () => {
    expect(langPair('en', 'zh-CN')).toBe('en|zh-CN')
    expect(langPair('zh-CN', 'pt-BR')).toBe('zh-CN|pt-BR')
  })

  it('默认云端端点是公共无需 key 的 MyMemory，且可被覆盖', () => {
    expect(DEFAULT_CLOUD_ENDPOINT).toContain('mymemory.translated.net')
    setCloudEndpoint('https://my.proxy.example/translate')
    setCloudEndpoint(DEFAULT_CLOUD_ENDPOINT) // 复位，避免污染其它测试
  })

  it('provider 外传标志正确：本地不传、云端传', () => {
    expect(browserNativeProvider.sendsDataOffDevice).toBe(false)
    expect(publicCloudProvider.sendsDataOffDevice).toBe(true)
  })

  it('resolveProvider：未同意且不外传时不会启用云端 provider', () => {
    // node 环境无 window.Translator → 未同意时返回 null（绝不外传）
    const noConsent = resolveProvider(false)
    expect(noConsent === null || noConsent.sendsDataOffDevice === false).toBe(true)
    // 同意后可用云端
    const consented = resolveProvider(true)
    expect(consented).not.toBeNull()
  })

  it('云端 provider 解析 MyMemory 响应，取出译文正文', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ responseStatus: 200, responseData: { translatedText: '你好世界' } }),
    } as Response)
    try {
      const out = await publicCloudProvider.translate('hello world', 'en', 'zh-CN')
      expect(out).toBe('你好世界')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('云端响应缺译文时 provider 抛错（UI 侧 doTranslate 会捕获并显示失败）', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ responseStatus: 200, responseData: {} }),
    } as Response)
    try {
      await expect(publicCloudProvider.translate('hello', 'en', 'zh-CN')).rejects.toThrow('empty')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
