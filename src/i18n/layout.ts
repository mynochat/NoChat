/**
 * 布局预算（"切换语言不破布局"的可执行判据）——07 §6.2
 *
 * 背景：老板硬要求"语言可切换且切换后不破坏布局"。光靠人眼看不住，
 * 所以把"哪些词条有硬长度上限"写成常量，再用单测断言 en 不越界。
 * 这不是精确排版，而是**廉价回归网**：一旦有人把 `Circle` 改成 `Moments`、
 * 把 `Me` 改成 `My Profile`，CI 立刻红。
 *
 * 原则（07 §6.2）：
 * - **不因翻译缩字号**（可读性优先），改布局或改词；
 * - 底栏/破坏性按钮**必须单行**；
 * - 宽度按"实测当前 locale"定，不按中文宽度定。
 */

import type { Locale, MessageDict } from './types'

/** 中文 ↔ 拉丁的字符宽度膨胀系数（用于估算容器是否需要加宽，不是硬判据） */
export const LATIN_EXPANSION = {
  en: 2.1,
  de: 2.4,
} as const

export interface LayoutRule {
  /** 词条 key */
  readonly key: string
  /** 硬上限（按字符数，非像素；底栏按最长一项算） */
  readonly maxChars: number
  /** 违规说明 */
  readonly why: string
}

/** 硬预算清单：只收"破了就明显难看/换行"的词条 */
export const LAYOUT_RULES: readonly LayoutRule[] = [
  {
    key: 'home.tab.chats',
    maxChars: 8,
    why: '底栏 4 项之一，超长会挤成两行或压扁图标',
  },
  {
    key: 'home.tab.contacts',
    maxChars: 8,
    why: '底栏 4 项之一（en 的 Contacts 正好 8，不允许再加长）',
  },
  {
    key: 'home.tab.circle',
    maxChars: 8,
    why: '底栏 4 项之一',
  },
  { key: 'home.tab.me', maxChars: 8, why: '底栏 4 项之一' },
  { key: 'group.dissolve', maxChars: 20, why: '破坏性按钮，必须单行不换行' },
  { key: 'group.transferOwner', maxChars: 24, why: '破坏性按钮，必须单行' },
  { key: 'me.logout', maxChars: 12, why: '设置行尾按钮，单元格很窄' },
  { key: 'settings.language', maxChars: 12, why: '设置行标题，与右侧当前值同排' },
  { key: 'chat.send', maxChars: 10, why: '输入栏内按钮，宽度固定' },
  { key: 'common.cancel', maxChars: 10, why: '二次确认弹层按钮并排，两个都要短' },
  { key: 'common.confirm', maxChars: 10, why: '二次确认弹层按钮并排' },
  { key: 'friend.accept', maxChars: 10, why: '申请列表行尾按钮（与"忽略"并排）' },
  { key: 'friend.ignore', maxChars: 10, why: '申请列表行尾按钮（与"接受"并排）' },
]

/** 检查某语言是否越界；返回违规说明（空数组 = 合规） */
export function checkLayoutBudget(locale: Locale, dict: MessageDict): string[] {
  const violations: string[] = []
  for (const rule of LAYOUT_RULES) {
    const value = dict[rule.key]
    if (value === undefined) {
      violations.push(`[${locale}] 缺少布局预算词条 ${rule.key}`)
      continue
    }
    // 只按可见字符估算：中文按 2 个宽度单元，拉丁按 1（这样中文 4 字 ≈ en 8 字符）
    const width = Math.ceil(displayWidth(value))
    if (width > rule.maxChars) {
      violations.push(
        `[${locale}] ${rule.key} = "${value}" 宽度 ${width} > 上限 ${rule.maxChars}（${rule.why}）`,
      )
    }
  }
  return violations
}

/** 粗略显示宽度：CJK/全角算 2，其余算 1 */
export function displayWidth(text: string): number {
  let width = 0
  for (const char of text) {
    width += isWide(char) ? 2 : 1
  }
  return width
}

function isWide(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  )
}

/**
 * 运行时把 locale 写到 `<html>` 上，供样式按语言微调（如给拉丁文加
 * `letter-spacing`、给中文不改字号）。视图层不判断语言，只吃这些属性。
 */
export function applyDocumentLocale(locale: Locale, htmlLang: string): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('lang', htmlLang)
  root.setAttribute('dir', 'ltr')
  root.setAttribute('data-locale', locale)
  // 拉丁字母语种才需要字距微调；中日韩与俄语沿用原排版。
  const latinLocales: readonly Locale[] = ['en', 'fr', 'es', 'de', 'pt']
  root.setAttribute('data-latin', latinLocales.includes(locale) ? 'true' : 'false')
}
