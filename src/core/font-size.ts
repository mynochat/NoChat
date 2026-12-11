// 字体号偏好（老板 2026-12-11 反馈问题12：要求有字体号设置）。
// 三档：小 / 标准 / 大，写到 CSS 变量 --font-scale，全局字号按它缩放。
// 纯本地 localStorage、不上传、不进身份、不进同步协议（避免改 SELF_SYNC 契约）；
// 默认标准(1)。与 theme.ts 同构：node 测试里 document/localStorage 可能不存在，全部安全访问。
export type FontScale = 'small' | 'normal' | 'large'
const KEY = 'nochat-font-scale'
export const FONT_SCALE_VALUE: Record<FontScale, number> = { small: 0.88, normal: 1, large: 1.18 }

function ls(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}

export function getFontScalePref(): FontScale {
  let v: string | null = null
  try { v = ls()?.getItem(KEY) ?? null } catch { v = null }
  return v === 'small' || v === 'large' ? v : 'normal'
}

export function setFontScalePref(p: FontScale): void {
  try { ls()?.setItem(KEY, p) } catch { /* 隐私模式写不进，不影响本次生效 */ }
  applyFontScale()
}

export function applyFontScale(): void {
  if (typeof document === 'undefined') return
  document.documentElement.style.setProperty('--font-scale', String(FONT_SCALE_VALUE[getFontScalePref()]))
}
