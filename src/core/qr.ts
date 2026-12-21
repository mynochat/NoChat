// 二维码统一入口（T3-6）。
//
// 全站 5 处二维码以前各自写死 `dark:'#2E3A8C'`——那个色值早就不在品牌色板里，
// 和 --primary-deep(#0A2E8A) 两套并存，暗色模式下也没有任何兜底。
//
// 口径（铁律）：摄像头只认对比度，不认主题。
// 所以二维码**永远**是「深色前景 + 白色底」，暗色模式下也不许跟着变浅。
// 颜色真源在 theme.css 的 --qr-fg / --qr-bg（两套主题给的是同一组值）。
import QRCode from 'qrcode'

const FALLBACK_FG = '#0A2E8A'
const FALLBACK_BG = '#FFFFFF'

function readVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    return v || fallback
  } catch {
    return fallback
  }
}

/** 二维码的前景/背景色（从 CSS 变量读，读不到就用品牌深靛蓝 + 白）。 */
export function qrColors(): { dark: string; light: string } {
  return {
    dark: readVar('--qr-fg', FALLBACK_FG),
    light: readVar('--qr-bg', FALLBACK_BG)
  }
}

/**
 * 静区（quiet zone）模块数下限：QR 规范要求 ≥4 个模块。
 * 2026-12-15 全局审查发现全站 5 处都传了 2，扫码识别在弱光/缩放时不可靠 —— 统一提到 4。
 */
export const QR_QUIET_ZONE = 4

export interface MakeQrOptions {
  /** 像素宽度，默认 260 */
  width?: number
  /** 静区（白边）格数，最低 4（规范要求）；传更小会被抬到 4 */
  margin?: number
  /** 纠错等级，默认 M；弱光/小屏扫码更稳 */
  errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'
}

/** 把一段文本（URL / 名片码 / 会话码）做成二维码 dataURL。全站只走这一个函数。 */
export async function makeQr(text: string, opts: MakeQrOptions = {}): Promise<string> {
  return QRCode.toDataURL(text, {
    width: opts.width ?? 260,
    margin: Math.max(QR_QUIET_ZONE, opts.margin ?? QR_QUIET_ZONE),
    color: qrColors(),
    errorCorrectionLevel: opts.errorCorrectionLevel ?? 'M'
  })
}
