export interface MenuPlacementInput {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  margin?: number
}

export interface MenuPlacement { x: number; y: number }

/**
 * 聊天消息右键 / 长按菜单的视口定位。
 * 微信和系统右键菜单的习惯：优先贴在点击点右下方；右侧或下方放不下时翻到左侧 / 上方；
 * 最后钳制在安全边距内，保证任何屏幕尺寸下菜单完整可见、不偏移到别处。
 */
export function placeContextMenu(input: MenuPlacementInput): MenuPlacement {
  const margin = Math.max(0, input.margin ?? 8)
  const vw = Math.max(0, input.viewportWidth)
  const vh = Math.max(0, input.viewportHeight)
  const w = Math.max(0, input.width)
  const h = Math.max(0, input.height)
  const maxX = Math.max(margin, vw - w - margin)
  const maxY = Math.max(margin, vh - h - margin)
  const flipX = input.x + w + margin > vw ? input.x - w : input.x
  const flipY = input.y + h + margin > vh ? input.y - h : input.y
  return {
    x: Math.min(Math.max(margin, flipX), maxX),
    y: Math.min(Math.max(margin, flipY), maxY),
  }
}
