// i18n 完整性检查：只在测试/CI 使用，不进应用启动包。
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
import { SUPPORTED_LOCALES } from './index'
import type { Locale, MessageDict } from './types'
import { isForbiddenKey } from './identityCode'
import { findGlossaryViolations } from './glossary'
import { checkLayoutBudget } from './layout'

const EN: Locale = 'en'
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
export interface I18nLocaleReport { missing: string[]; extra: string[]; englishFallback: string[]; placeholderMismatch: string[] }
export interface I18nIntegrityReport { readonly locales: Record<Locale, I18nLocaleReport>; readonly violations: string[] }
function slotsOf(value: string | undefined): string {
  return (value?.match(/\{(\w+)\}/g) ?? []).sort().join(',')
}
export function inspectI18nIntegrity(): I18nIntegrityReport {
  const locales = Object.fromEntries(
    SUPPORTED_LOCALES.map(which => [which, { missing: [], extra: [], englishFallback: [], placeholderMismatch: [] } as I18nLocaleReport]),
  ) as Record<Locale, I18nLocaleReport>
  const violations: string[] = []
  const zhDict = messages['zh-CN']
  const enDict = messages[EN]
  const zhKeys = Object.keys(zhDict)
  for (const which of SUPPORTED_LOCALES) {
    const dict = messages[which]
    const keys = Object.keys(dict)
    const report = locales[which]
    report.missing = zhKeys.filter(key => !(key in dict))
    report.extra = keys.filter(key => !(key in zhDict))
    report.englishFallback = which === EN ? [] : keys.filter(key => key in enDict && dict[key] === enDict[key] && zhDict[key] !== enDict[key])
    report.placeholderMismatch = zhKeys.filter(key => key in dict && slotsOf(dict[key]) !== slotsOf(zhDict[key]))
    const resolved: MessageDict = which === 'zh-CN' ? dict : { ...enDict, ...dict }
    if (report.extra.length) violations.push(`[${which}] 多余词条: ${report.extra.join(', ')}`)
    for (const key of report.missing) if (!(key in enDict)) violations.push(`[${which}] 缺少词条且 en 无回退: ${key}`)
    for (const key of report.placeholderMismatch) violations.push(`[${which}] ${key} 占位符不一致: ${slotsOf(dict[key])} ≠ ${slotsOf(zhDict[key])}`)
    violations.push(...findGlossaryViolations(which, resolved))
    violations.push(...checkLayoutBudget(which, resolved))
    for (const key of Object.keys(resolved)) if (isForbiddenKey(key)) violations.push(`[${which}] 身份码禁区 key: ${key}`)
  }
  return { locales, violations }
}
export function checkI18nIntegrity(): string[] {
  return inspectI18nIntegrity().violations
}
