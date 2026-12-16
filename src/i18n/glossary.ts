/**
 * 术语例外表（术语真源）——07 §4.2
 *
 * 为什么单独一个文件：命名铁律"能跟微信一样就一样"只有 **4 个造词例外**
 * （NC号 / 身份码 / 中继·转话站 / 圈子），这 4 个必须**全语种统一**，不许各语言各造一套；
 * 其余概念照搬各语言主流 IM 的通行叫法。把它做成**可被测试断言的常量**，
 * 就能在 CI 里拦住"某个译者在 en 里写了 NoChat ID / Recovery Code"这种事故。
 */

import type { Locale, MessageDict } from './types'

export type GlossaryKind = 'brand' | 'coined' | 'wechat-aligned' | 'functional'

export interface GlossaryEntry {
  /** 中文原词（画布口径） */
  readonly zh: string
  /** 该词的英文权威译法 */
  readonly en: string
  /** 分类：品牌不译 / 造词例外 / 照微信 / 功能名 */
  readonly kind: GlossaryKind
  /** 为什么这么定（写给译者和 reviewer，不面向用户） */
  readonly note: string
  /** 英文里**禁止**出现的写法 */
  readonly forbiddenEn?: readonly string[]
  /** 禁词是否大小写敏感（品牌名必须为 true，否则 /i 会命中正确写法自身） */
  readonly caseSensitive?: boolean
}

/** 术语表：改这里 = 改全站口径，必须同步 07 §4.2。 */
export const GLOSSARY: readonly GlossaryEntry[] = [
  {
    zh: 'NoChat',
    en: 'NoChat',
    kind: 'brand',
    note: '品牌：不译、不改大小写、不加空格',
    // NoChat 是品牌正确写法；只拦真正错误的大小写/拆写，且大小写敏感（否则 /i 会命中自身）。
    forbiddenEn: ['Nochat', 'NOCHAT', 'nochat', 'No Chat', 'No Chat ID', 'no chat'],
    caseSensitive: true,
  },
  {
    zh: 'NC号',
    en: 'NC ID',
    kind: 'coined',
    note: '例外 1：对应"微信号"→ WeChat ID 的模式；号是数据不是文案',
    forbiddenEn: ['NoChat ID', 'NoChat number', 'NC Number', 'NC No.'],
  },
  {
    zh: '身份码',
    en: 'Identity Code',
    kind: 'coined',
    note: '例外 2：严禁 Recovery Code（旧口径作废，会误导成"可恢复聊天记录"）',
    forbiddenEn: ['Recovery Code', 'Recovery Phrase', 'Seed Phrase', 'Secret Words'],
  },
  {
    zh: '中继',
    en: 'Relay',
    kind: 'coined',
    note: '例外 3：与"转话站"两个词都保留、都用，不许合并成一个词',
    // "Server" 本身是通用英文词（欢迎页 "no server" 是正确文案），
    // 只拦"用 Server 替换 Relay/Relay Station"的搭配，不裸禁 Server。
    forbiddenEn: ['Middleman', 'Broker', 'Relay Server'],
  },
  {
    zh: '转话站',
    en: 'Relay Station',
    kind: 'coined',
    note: '例外 3：中继的落地站点；"转话站设置"→ Relay Station Settings',
    forbiddenEn: ['Relay Server', 'Switchboard', 'Transit Station'],
  },
  {
    zh: '圈子',
    en: 'Circle',
    kind: 'coined',
    note: '例外 4：禁 Moments（朋友圈既有品牌词，且 NoChat 只显示通讯录的人）',
    forbiddenEn: ['Moments', 'Timeline', 'Feed'],
  },
  {
    zh: '群主',
    en: 'Group Owner',
    kind: 'wechat-aligned',
    note: '照微信，不回避、不另造"创建者"',
    forbiddenEn: ['Group Creator', 'Group Admin'],
  },
  {
    zh: '管理员',
    en: 'Admin',
    kind: 'wechat-aligned',
    note: '照微信；全称 Administrator 只用于说明句',
  },
  {
    zh: '群公告',
    en: 'Group Notice',
    kind: 'wechat-aligned',
    note: '照微信',
    forbiddenEn: ['Announcement'],
  },
  {
    zh: '群昵称',
    en: 'My Alias in This Group',
    kind: 'wechat-aligned',
    note: '照微信',
    forbiddenEn: ['Group Nickname'],
  },
  {
    zh: '入群确认',
    en: 'Join Approval',
    kind: 'wechat-aligned',
    note: '照微信：群主/管理员确认后才入群',
  },
  {
    zh: '多端传输助手',
    en: 'Multi-device Transfer',
    kind: 'functional',
    note: '原「发给自己」更名（老板 #1040）；与"自我副本"→ File Transfer 区分，不混用',
    forbiddenEn: ['File Transfer', 'Notes to self'],
  },
]

/** 中文正文里的禁词（旧口径残留，部署级 grep 也要拦；07 §4.1 / 08 §4.4） */
export const FORBIDDEN_ZH_TERMS: readonly string[] = [
  '恢复码',
  'NoChat号',
  'NoChat 号',
  'NC 号',
  '朋友圈',
]

/** 按中文原词查术语（视图层若需内联术语可查这里，不要手写译文） */
export function term(zh: string): GlossaryEntry | undefined {
  return GLOSSARY.find((entry) => entry.zh === zh)
}

/** 该语言下某中文术语的正确写法 */
export function termIn(locale: Locale, zh: string): string {
  const entry = term(zh)
  if (!entry) return zh
  return locale === 'en' ? entry.en : entry.zh
}

/**
 * 术语合规检查：返回违规描述数组（空数组 = 合规）。
 * - 英文语言包不得出现任何 `forbiddenEn` 写法（大小写不敏感，按词边界匹配）。
 * - 任何语言的**值**里都不许出现中文禁词（中文包同样适用，用于抓旧口径残留）。
 */
export function findGlossaryViolations(
  locale: Locale,
  dict: MessageDict,
): string[] {
  const violations: string[] = []
  const entries = Object.entries(dict)
  if (locale === 'en') {
    for (const entry of GLOSSARY) {
      for (const bad of entry.forbiddenEn ?? []) {
        const pattern = new RegExp(
          `\\b${escapeRegExp(bad)}\\b`,
          entry.caseSensitive ? '' : 'i',
        )
        for (const [key, value] of entries) {
          if (pattern.test(value)) {
            violations.push(`[${locale}] ${key}: "${value}" 含禁用写法 "${bad}"`)
          }
        }
      }
    }
  }
  for (const bad of FORBIDDEN_ZH_TERMS) {
    for (const [key, value] of entries) {
      if (value.includes(bad)) {
        violations.push(`[${locale}] ${key}: "${value}" 含中文禁词 "${bad}"`)
      }
    }
  }
  return violations
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
