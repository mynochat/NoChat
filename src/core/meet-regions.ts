// 遇见功能预设区域（只允许下拉选择，不允许手输；不含任何坐标/GPS）。
// 全球项目：中国走省/市/区；海外走国家/一级行政区/代表城市。
// 数据源（2026-12-14 生成）：
// - 中国：Administrative-divisions-of-China pca-code（全量省市区）
// - 海外：countries-states-cities-database（223 国，一级行政区 + 每州最多 12 个代表城市）
import { CHINA_REGIONS } from './regions-cn'
import { WORLD_COUNTRIES } from './regions-world'

export interface ChinaRegion {
  province: string
  cities: Array<{ city: string; districts: string[] }>
}
export interface WorldCountry {
  country: string
  states: Array<{ state: string; cities: string[] }>
}

export { CHINA_REGIONS, WORLD_COUNTRIES }

export type RegionScope = 'cn' | 'world'

// #1058：全球数据里也有一条「中国」（省=州、城市=拼音 Anji/Beilun…），与国内省市区数据重复：
// 第一级选到「中国」会落进世界数据，第三级变成拼音城市。这里统一剔除，中国只走 CHINA_REGIONS（省→市→区 中文全量）。
const WORLD_WITHOUT_CN = WORLD_COUNTRIES.filter(c => c.country !== '中国' && c.country !== 'China')

/** 下拉第一级：中国省份 + 全球国家（去重后按中文排序）。 */
export const REGION_ROOTS: Array<{ scope: RegionScope; name: string }> = [
  ...CHINA_REGIONS.map(r => ({ scope: 'cn' as const, name: r.province })),
  ...WORLD_WITHOUT_CN.map(c => ({ scope: 'world' as const, name: c.country }))
].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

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

/** 第一级选中后的二级选项。 */
export function secondOptions(root: string): string[] {
  const cn = CHINA_REGIONS.find(r => r.province === root)
  if (cn) return cn.cities.map(c => c.city)
  const world = WORLD_WITHOUT_CN.find(c => c.country === root)
  if (world) return world.states.map(s => s.state)
  return []
}

/** 第二级选中后的三级选项。 */
export function thirdOptions(root: string, second: string): string[] {
  const cn = CHINA_REGIONS.find(r => r.province === root)
  if (cn) return cn.cities.find(c => c.city === second)?.districts || []
  const world = WORLD_WITHOUT_CN.find(c => c.country === root)
  if (world) return world.states.find(s => s.state === second)?.cities || []
  return []
}

// ---------------- #1081：国家与省份分离（4 级联动：国家 → 省份/州 → 城市 → 区县） ----------------
/** 第一级：国家（中国 + 海外，按中文排序）。省份不再混进这一级。 */
export const COUNTRIES: string[] = ['中国', ...WORLD_WITHOUT_CN.map(c => c.country)]
  .sort((a, b) => a.localeCompare(b, 'zh-CN'))

/** 第二级：中国 → 省份；海外 → 一级行政区（州/省）。 */
export function provinceOptionsFor(country: string): string[] {
  if (country === '中国') return CHINA_REGIONS.map(r => r.province)
  const world = WORLD_WITHOUT_CN.find(c => c.country === country)
  return world ? world.states.map(s => s.state) : []
}

/** 第三级：中国 → 市；海外 → 城市。 */
export function cityOptionsFor(country: string, province: string): string[] {
  if (country === '中国') return CHINA_REGIONS.find(r => r.province === province)?.cities.map(c => c.city) || []
  const world = WORLD_WITHOUT_CN.find(c => c.country === country)
  return world?.states.find(s => s.state === province)?.cities || []
}

/** 第四级：仅中国有区县；海外到城市为止。 */
export function districtOptionsFor(country: string, province: string, city: string): string[] {
  if (country !== '中国') return []
  return CHINA_REGIONS.find(r => r.province === province)?.cities.find(c => c.city === city)?.districts || []
}

/** 区域串保持三段兼容：中国存「省-市-区」，海外存「国家-州-城市」。 */
export function areaOf4(country: string, province: string, city: string, district: string): string {
  if (country === '中国') return areaOf(province, city, district)
  return areaOf(country, province, city)
}

/** 把存量三段区域串还原成 4 级选择状态。 */
export function splitArea4(area: string): { country: string; province: string; city: string; district: string } {
  const [a = '', b = '', c = '', d = ''] = String(area || '').split('-')
  if (CHINA_REGIONS.some(r => r.province === a)) return { country: '中国', province: a, city: b, district: c }
  if (a === '中国') return { country: '中国', province: b, city: c, district: d }
  if (WORLD_WITHOUT_CN.some(x => x.country === a)) return { country: a, province: b, city: c, district: '' }
  return { country: '', province: a, city: b, district: c }
}