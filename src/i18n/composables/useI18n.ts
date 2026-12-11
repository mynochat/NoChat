/**
 * useI18n composable —— 视图层唯一取文案入口（07 篇附录 B）
 *
 * 用法（视图里不改模板结构，只把中文字符串换成 $t('key')）：
 *   const { t, locale, setLocale } = useI18n()
 *   <p>{{ t('welcome.tagline') }}</p>
 *
 * 组件卸载/未挂载插件时用全局兜底；语言切换是 ref 驱动，视图自动响应式更新。
 */

import { inject, computed } from 'vue'
import {
  i18nKey,
  locale as globalLocale,
  setLocale as globalSetLocale,
  translate,
  SUPPORTED_LOCALES,
  type I18nContext,
} from '../index'
import type { Locale, MessageKey, MessageParams } from '../types'
import {
  formatTime,
  formatDateTime,
  formatRelative,
  formatNumber,
  formatFileSize,
  formatUnread,
  createCollator,
} from '../format'
import { formatIdentityCode } from '../identityCode'

export interface UseI18nReturn {
  /** 当前 locale（只读视图；切换请用 setLocale） */
  locale: Readonly<import('vue').Ref<Locale>>
  /** 响应式文案函数 */
  t: (key: MessageKey, params?: MessageParams) => string
  /** 切换语言（不刷页、不广播、不动身份） */
  setLocale: (next: Locale) => void
  /** 支持的 locale 列表 */
  supported: readonly Locale[]
  /** 身份码渲染入口：任何 locale 下原样输出 12 词，绝不走 t() */
  identityCode: (words: readonly string[]) => string
  /** Intl 格式化工具（随当前 locale 自动取语言） */
  format: {
    time: (value: number | Date) => string
    dateTime: (value: number | Date) => string
    relative: (value: number | Date, now?: number | Date) => string
    number: (value: number, options?: Intl.NumberFormatOptions) => string
    fileSize: (bytes: number) => string
    unread: (count: number) => string
    collator: (a: string, b: string) => number
  }
}

const SUPPORTED: readonly Locale[] = SUPPORTED_LOCALES

export function useI18n(): UseI18nReturn {
  const ctx = inject<I18nContext | null>(i18nKey, null)
  const current = computed(() => ctx?.locale.value ?? globalLocale.value)

  return {
    locale: globalLocale,
    t: (key, params) => (ctx ? ctx.t(key, params) : translate.value(key, params)),
    setLocale: (next) => (ctx ? ctx.setLocale(next) : globalSetLocale(next)),
    supported: SUPPORTED,
    identityCode: formatIdentityCode,
    format: {
      time: (value) => formatTime(value, current.value),
      dateTime: (value) => formatDateTime(value, current.value),
      relative: (value, now) => formatRelative(value, current.value, now),
      number: (value, options) => formatNumber(value, current.value, options),
      fileSize: (bytes) => formatFileSize(bytes, current.value),
      unread: (count) => formatUnread(count, current.value),
      collator: createCollator(current.value),
    },
  }
}
