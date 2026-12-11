/**
 * NoChat i18n —— 类型层（唯一权威定义）
 *
 * 口径来源：`docs/dev-spec/07-多语言国际化规格.md`（下称 07 篇）
 * - 中文 `zh-CN` 是**源语言**（基准真源），英文 `en` 是首个目标语言。
 * - 词条 key 规范：`<模块>.<区域>.<条目>[.<状态>]`，只用 `[a-z0-9.]`。
 * - 语言包一律**扁平**（不做嵌套对象），值只允许字符串，禁止 HTML。
 */

import type { zhCN } from './locales/zh-CN'

/** 支持的 locale（BCP 47 标准标签，见 07 §9.3） */
export type Locale =
  | 'zh-CN'
  | 'en'
  | 'zh-TW'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'es'
  | 'de'
  | 'ru'
  | 'pt'

/** 默认 / 基准 / 回退语言 */
export const DEFAULT_LOCALE: Locale = 'zh-CN'
export const FALLBACK_LOCALE: Locale = 'zh-CN'

/** locale 检测结果的来源（便于埋点与排障，不参与展示） */
export type LocaleSource = 'stored' | 'navigator' | 'default'

/** 语言包：扁平 key → 字符串 */
export type MessageDict = Record<string, string>

/** 插值参数：只支持具名占位符 `{name}`（07 §3.4，禁位置占位符） */
export type MessageParams = Record<string, string | number>

/**
 * 词条 key 的**唯一类型来源**：`zh-CN` 字典的 key 集合。
 * 新增词条 = 先在 `locales/zh-CN.ts` 里加（中文是源语言），其它语言必须补齐（编译期强制）。
 */
export type MessageKey = keyof typeof zhCN

/** 取词条值的函数签名（供视图层与测试注入） */
export type Translate = (key: MessageKey, params?: MessageParams) => string
