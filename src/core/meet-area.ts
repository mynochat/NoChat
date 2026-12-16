// 遇见区域串的纯字符串工具（不依赖省市区数据，供「我」/名片页轻量引用）。
// 数据表（meet-regions.ts，约 600KB）只在遇见设置等真正需要下拉选项的页面加载。

/** 区域串统一为「一级-二级-三级」；中国是省-市-区，海外是国家-州-城市。 */
export function areaOf(root: string, second: string, third: string): string {
  return [root, second, third].filter(Boolean).join('-')
}

export function splitArea(area: string): { root: string; second: string; third: string } {
  const [root = '', second = '', third = ''] = String(area || '').split('-')
  return { root, second, third }
}

/** 名片页信息行只显示后两级（中国：市 · 区；海外：州 · 城市），不含更精确信息。 */
export function areaShort(area: string): string {
  const { second, third } = splitArea(area)
  return [second, third].filter(Boolean).join(' · ')
}
