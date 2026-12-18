#!/usr/bin/env node
/**
 * NoChat i18n 完整性检查（CI 可独立运行：node scripts/check-i18n.mjs）
 *
 * 口径：
 * - zh-CN 是 key 真源；10 个语言包必须 key 对齐、占位符一致。
 * - 允许“未本地化”的译文暂用 en.ts 英文源文本（避免回退中文），单独计数报告。
 * - 缺失 key 若 en 可提供同名源文本则记为警告；extra / 占位符不一致 / 禁区 key 记为错误。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LOCALES_DIR = path.resolve(HERE, '..', 'src', 'i18n', 'locales')
const LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'fr', 'es', 'de', 'ru', 'pt']
const FORBIDDEN_KEY = /^(identity.code.word.|mnemonic.word.|identityCode.word)/

function loadLocale(name) {
  const file = path.join(LOCALES_DIR, `${name}.ts`)
  if (!fs.existsSync(file)) throw new Error(`缺少语言包: ${file}`)
  let src = fs.readFileSync(file, 'utf8')
  src = src.replace(/^\s*import[^\n]*\n/gm, '')
  src = src.replace(/\bas const\b/g, '').replace(/satisfies\s+Record<MessageKey,\s*string>/g, '')
  const marker = src.indexOf('export const')
  const start = src.indexOf('{', marker)
  const end = src.lastIndexOf('}')
  if (marker < 0 || start < 0 || end <= start) throw new Error(`无法解析语言包: ${file}`)
  const dict = Function('"use strict"; return (' + src.slice(start, end + 1) + ')')()
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) {
    throw new Error(`语言包不是对象: ${file}`)
  }
  return dict
}

function slots(value) {
  return (value?.match(/\{(\w+)\}/g) ?? []).sort().join(',')
}

function list(items, limit = 12) {
  if (!items.length) return '无'
  const head = items.slice(0, limit).join(', ')
  return items.length > limit ? `${head} …（共 ${items.length} 项）` : head
}

const dicts = Object.fromEntries(LOCALES.map((name) => [name, loadLocale(name)]))
const zh = dicts['zh-CN']
const en = dicts.en
const zhKeys = Object.keys(zh)
let errors = 0

console.log('NoChat i18n 完整性检查')
console.log(`基准: zh-CN（${zhKeys.length} keys） · 语言包: ${LOCALES.length}`)

for (const name of LOCALES) {
  const dict = dicts[name]
  const keys = Object.keys(dict)
  const missing = zhKeys.filter((key) => !(key in dict))
  const extra = keys.filter((key) => !(key in zh))
  const placeholderMismatch = zhKeys.filter(
    (key) => key in dict && slots(dict[key]) !== slots(zh[key]),
  )
  const englishFallback =
    name === 'en'
      ? []
      : keys.filter((key) => key in en && dict[key] === en[key] && zh[key] !== en[key])
  const forbidden = keys.filter((key) => FORBIDDEN_KEY.test(key))

  console.log(`\n[${name}] key=${keys.length} · 英文回退=${englishFallback.length}`)
  console.log(`  缺失: ${list(missing)}`)
  console.log(`  多余: ${list(extra)}`)
  console.log(`  占位符不一致: ${list(placeholderMismatch)}`)
  if (missing.length) console.log(`  英文可回退: ${list(missing.filter((key) => key in en))}`)
  if (englishFallback.length) console.log(`  待本地化（允许英文源文本）: ${englishFallback.length} 项`)

  if (extra.length) {
    errors++
    console.error(`  ✗ ${name} 存在 ${extra.length} 个非真源 key`)
  }
  if (placeholderMismatch.length) {
    errors++
    console.error(`  ✗ ${name} 有 ${placeholderMismatch.length} 个占位符不一致`)
  }
  if (forbidden.length) {
    errors++
    console.error(`  ✗ ${name} 含身份码禁区 key: ${list(forbidden)}`)
  }
  const noFallback = missing.filter((key) => !(key in en))
  if (noFallback.length) {
    errors++
    console.error(`  ✗ ${name} 缺失且 en 无源文本: ${list(noFallback)}`)
  }
}

if (errors) {
  console.error(`\n检查失败：${errors} 类结构错误`)
  process.exit(1)
}
console.log('\n检查通过：源语言 key 完整，小语种缺失项均有 en 回退，占位符一致，无多余 key。')
