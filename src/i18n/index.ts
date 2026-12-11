/**
 * NoChat i18n —— 引擎实例 + Vue 插件入口（07 篇 §2 / 附录 B）
 *
 * 设计取舍：
 * - 规格推荐 vue-i18n v11，但本模块严格文件级隔离（只增 src/i18n/ + main.ts 一处挂载），
 *   不改 package.json / 锁文件，因此用与 vue-i18n Composition API **同形**的轻量实现：
 *   `setLocale / t / tailwind` 语义一致，后续要换 vue-i18n 只需替换本文件的实现，
 *   `useI18n()` 的调用方一行不用改。
 * - 前任已建好的 7 个文件（types / locales / glossary / identityCode / format / layout）全部复用，
 *   这里只补引擎与 composable，不推倒重来。
 *
 * 硬保证：
 * 1. 中文默认、英文首个目标；回退链 en → zh-CN（07 §7.3），用户永不见 key 名。
 * 2. 12 词身份码永不翻译：t() 遇到禁区前缀直接抛错（identityCode.ts），
 *    渲染入口只有 formatIdentityCode()，且任何 locale 输出同一串词。
 * 3. 术语例外全走 glossary.ts（NC ID / Identity Code / Relay Station / Circle / Group Owner / Admin）。
 * 4. 切语言三件事：换消息表 → 写 localStorage['nochat-locale'] → 更新 <html lang/dir/data-locale>，
 *    不刷页、不动身份与数据；locale 默认不广播同步（07 §2.4）。
 */

import { ref, shallowRef, computed } from 'vue'
import type { App, Plugin, InjectionKey } from 'vue'
import { zhCN } from './locales/zh-CN'
import { zhTW } from './locales/zh-TW'
import { en } from './locales/en'
import { ja } from './locales/ja'
import { ko } from './locales/ko'
import { fr } from './locales/fr'
import { es } from './locales/es'
import { de } from './locales/de'
import { ru } from './locales/ru'
import { pt } from './locales/pt'
import {
  type Locale,
  type LocaleSource,
  type MessageDict,
  type MessageKey,
  type MessageParams,
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
} from './types'
import { isForbiddenKey } from './identityCode'
import { findGlossaryViolations } from './glossary'
import { checkLayoutBudget, applyDocumentLocale } from './layout'

/** 已注册语言包：新增语种只在这里加一行，不改任何业务代码 */
const messages: Record<Locale, MessageDict> = {
  'zh-CN': zhCN as MessageDict,
  'zh-TW': zhTW as MessageDict,
  en: en as MessageDict,
  ja: ja as MessageDict,
  ko: ko as MessageDict,
  fr: fr as MessageDict,
  es: es as MessageDict,
  de: de as MessageDict,
  ru: ru as MessageDict,
  pt: pt as MessageDict,
}

/** 支持的 locale 列表（顺序与画布「设置 · 语言」屏一致） */
export const SUPPORTED_LOCALES: readonly Locale[] = [
  'zh-CN',
  'zh-TW',
  'en',
  'ja',
  'ko',
  'fr',
  'es',
  'de',
  'ru',
  'pt',
]

/** 语言包注册（预留给增量语种；结构与 zh-CN 对齐，缺失 key 走回退） */
export function registerLocale(locale: Locale, dict: MessageDict): void {
  messages[locale] = dict
}

const LOCALE_KEY = 'nochat-locale'

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value)
}

/** BCP 47 变体归并（en-GB → en；zh-Hant/zh-HK/zh-MO → zh-CN 外的条目不在此批，见 07 §9.3） */
function fromNavigator(languages: readonly string[] | undefined): Locale | null {
  for (const raw of languages ?? []) {
    const tag = raw.replace('_', '-')
    if (isLocale(tag)) return tag
    const base = tag.split('-')[0].toLowerCase()
    if (base === 'en') return 'en'
    // 繁体必须在 `base === 'zh'` 归并前判断，否则 zh-TW / zh-Hant 会落回 zh-CN
    if (tag === 'zh-TW' || tag === 'zh-Hant' || base === 'hant') return 'zh-TW'
    if (base === 'zh') return DEFAULT_LOCALE
    // 新增语种按 BCP 47 主标签归并（ja-JP → ja、pt-BR → pt）
    const byBase: Record<string, Locale> = {
      ja: 'ja',
      ko: 'ko',
      fr: 'fr',
      es: 'es',
      de: 'de',
      ru: 'ru',
      pt: 'pt',
    }
    if (byBase[base]) return byBase[base]
  }
  return null
}

/** 检测顺序：localStorage → navigator.languages → zh-CN（07 §2.4，全本地、不联网） */
export function detectLocale(): { locale: Locale; source: LocaleSource } {
  try {
    const stored = storage()?.getItem(LOCALE_KEY)
    if (isLocale(stored)) return { locale: stored, source: 'stored' }
  } catch {
    /* 隐私模式下读不到，继续往下探 */
  }
  const nav =
    typeof navigator !== 'undefined' ? (navigator.languages ?? [navigator.language]) : []
  const detected = fromNavigator(nav)
  if (detected) return { locale: detected, source: 'navigator' }
  return { locale: DEFAULT_LOCALE, source: 'default' }
}

const initial = detectLocale()

/** 当前 locale（全局唯一响应式源） */
export const locale = ref<Locale>(initial.locale)
/** 检测来源（埋点与排障，不参与展示） */
export const localeSource = ref<LocaleSource>(initial.source)
/** 当前消息表（浅响应式：setLocale 时整体替换） */
export const currentMessages = shallowRef<MessageDict>(messages[initial.locale])

/** 当前 locale 的 t()：缓存避免每轮渲染重建函数 */
const translateRef = shallowRef<(key: MessageKey, params?: MessageParams) => string>(
  makeTranslator(initial.locale),
)

function makeTranslator(
  which: Locale,
): (key: MessageKey, params?: MessageParams) => string {
  const dict = messages[which]
  const fallback = messages[FALLBACK_LOCALE]
  return (key: MessageKey, params?: MessageParams): string => {
    if (isForbiddenKey(key)) {
      throw new Error(
        `[i18n] "${key}" is identity-code data (codec layer), never a translatable message. Use formatIdentityCode().`,
      )
    }
    let template = dict?.[key] ?? fallback?.[key]
    if (template === undefined) {
      // 生产兜底：用户永不见 key 名或空白（07 §7.3）
      if (import.meta.env?.DEV) return `⟦${key}⟧`
      return ''
    }
    if (!params) return template
    // 具名插值：{name}；只替换已声明的占位符，不碰身份码词表里的字面量
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
    )
  }
}

function updateDocument(which: Locale): void {
  applyDocumentLocale(which, which)
}

/** 切换语言：即选即生效，不刷页、不动身份/数据；locale 不广播同步（07 §2.4） */
export function setLocale(next: Locale): void {
  if (!isLocale(next)) return
  if (locale.value !== next) {
    locale.value = next
    currentMessages.value = messages[next] ?? messages[FALLBACK_LOCALE]
    translateRef.value = makeTranslator(next)
  }
  try {
    storage()?.setItem(LOCALE_KEY, next)
  } catch {
    /* 写不进去不影响本次生效 */
  }
  localeSource.value = 'stored'
  updateDocument(next)
}

/** 当前语言的文案函数（非组件代码也能用，与 core/theme.ts 同构） */
export function t(key: MessageKey, params?: MessageParams): string {
  return translateRef.value(key, params)
}

/** 供 composable 读取的响应式 t（切语言时随 translateRef 更新） */
export const translate = computed(() => translateRef.value)

/** i18n 合规自检：中英 key 集合、占位符、术语表、布局预算、身份码禁区 */
export function checkI18nIntegrity(): string[] {
  const violations: string[] = []
  const zhKeys = Object.keys(messages['zh-CN'])
  for (const which of SUPPORTED_LOCALES) {
    const dict = messages[which]
    const keys = Object.keys(dict)
    const missing = zhKeys.filter((key) => !(key in dict))
    const extra = keys.filter((key) => !(key in messages['zh-CN']))
    if (missing.length) violations.push(`[${which}] 缺少词条: ${missing.join(', ')}`)
    if (extra.length) violations.push(`[${which}] 多余词条: ${extra.join(', ')}`)
    // 占位符集合必须与中文一致（07 §7.5）
    for (const key of zhKeys) {
      const zhSlots = (messages['zh-CN'][key].match(/\{(\w+)\}/g) ?? []).sort().join(',')
      const slots = (dict[key]?.match(/\{(\w+)\}/g) ?? []).sort().join(',')
      if (key in dict && slots !== zhSlots) {
        violations.push(`[${which}] ${key} 占位符不一致: ${slots} ≠ ${zhSlots}`)
      }
    }
    violations.push(...findGlossaryViolations(which, dict))
    violations.push(...checkLayoutBudget(which, dict))
    for (const key of keys) {
      if (isForbiddenKey(key)) violations.push(`[${which}] 身份码禁区 key: ${key}`)
    }
  }
  return violations
}

/** Vue 插件：app.use(i18n) 一处挂载即可；不在 main.ts 之外改任何视图模板 */
export const i18n: Plugin = {
  install(app: App) {
    updateDocument(locale.value)
    app.config.globalProperties.$t = t
    app.provide(i18nKey, {
      locale,
      t: (key: MessageKey, params?: MessageParams) => translateRef.value(key, params),
      setLocale,
    })
  },
}

export interface I18nContext {
  locale: typeof locale
  t: (key: MessageKey, params?: MessageParams) => string
  setLocale: typeof setLocale
}

export const i18nKey: InjectionKey<I18nContext> = Symbol('nochat-i18n')

/** 启动时应用一次（插件也会调；重复调用幂等） */
updateDocument(locale.value)
