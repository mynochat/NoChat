// 遇见定位：只把设备定位解析成预设的四级区域，不保存坐标。
// 坐标只留在内存里用于一次反向地理编码，事件/数据库只写国家-省-市-区（或国家-州-城市）。
import { COUNTRIES, provinceOptionsFor, cityOptionsFor, districtOptionsFor, areaOf4 } from './meet-regions'

export interface CoarseArea {
  country: string
  province: string
  city: string
  district: string
  area: string
}

const ALIASES: Record<string, string> = {
  china: '中国', '中华人民共和国': '中国', '中国大陆': '中国', cn: '中国',
  usa: '美国', 'united states': '美国', 'united states of america': '美国',
  japan: '日本', korea: '韩国', 'south korea': '韩国', russia: '俄罗斯',
  singapore: '新加坡', thailand: '泰国', germany: '德国', france: '法国',
  britain: '英国', uk: '英国', 'united kingdom': '英国', canada: '加拿大',
  australia: '澳大利亚', brazil: '巴西', india: '印度',
}

function norm(s: unknown): string {
  return String(s || '').trim().toLowerCase()
    .replace(/[\s·.,]/g, '')
    .replace(/(特别行政区|自治区|壮族|回族|维吾尔|自治州|地区|盟|省|市|区|县|州)$/g, '')
}

function matchRegion(raw: unknown, options: string[]): string {
  const value = String(raw || '').trim()
  if (!value) return ''
  const alias = ALIASES[norm(value)]
  const candidates = alias ? [alias, value] : [value]
  for (const candidate of candidates) {
    const n = norm(candidate)
    if (!n) continue
    const exact = options.find(o => norm(o) === n)
    if (exact) return exact
    const partial = options.find(o => norm(o).includes(n) || n.includes(norm(o)))
    if (partial) return partial
  }
  return ''
}

/** 把反向地理编码结果收敛到预设四级区域；绝不返回坐标。 */
export function coarseAreaFromReverse(data: any): CoarseArea {
  const address = data?.address || {}
  const countryRaw = data?.countryName || data?.country || address.country || data?.countryCode || ''
  const provinceRaw = data?.principalSubdivision || data?.state || data?.province || address.state || address.province || ''
  const cityRaw = data?.city || address.city || address.town || address.village || address.municipality || data?.locality || ''
  const admin = Array.isArray(data?.localityInfo?.administrative) ? data.localityInfo.administrative : []
  const districtRaw = data?.district || address.district || address.county || admin.map((x: any) => x?.name).find((x: any) => /区$|县$/.test(String(x || ''))) || ''
  const country = matchRegion(countryRaw, COUNTRIES)
  const province = country ? matchRegion(provinceRaw, provinceOptionsFor(country)) : ''
  const city = country && province ? matchRegion(cityRaw, cityOptionsFor(country, province)) : ''
  const district = country === '中国' && province && city
    ? matchRegion(districtRaw, districtOptionsFor(country, province, city))
    : ''
  return { country, province, city, district, area: areaOf4(country, province, city, district) }
}

function currentPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation?.getCurrentPosition) {
      reject(new Error('unsupported')); return
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: 8000,
      maximumAge: 5 * 60 * 1000,
    })
  })
}

async function fetchJson(url: string, timeoutMs = 6000): Promise<any> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const res = await fetch(url, { cache: 'no-store', signal: controller?.signal as AbortSignal | undefined })
    if (!res.ok) throw new Error('http-' + res.status)
    return await res.json()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 读取设备定位并解析成四级区域；失败时抛错，由 UI 保留手动选择。 */
export async function locateCurrentArea(): Promise<CoarseArea> {
  const place = await locateCurrentPlace()
  if (!place.area.area) throw new Error('unmapped-area')
  return place.area
}

/** 聊天发送位置：返回真实经纬度 + 可读地区名。只有用户点「发送位置」才会调用。 */
export async function locateCurrentPlace(): Promise<{ lat: number; lng: number; area: CoarseArea; name: string }> {
  const pos = await currentPosition()
  const lat = Number(pos.coords?.latitude)
  const lon = Number(pos.coords?.longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('invalid-position')
  let data: any = null
  try {
    data = await fetchJson(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`)
  } catch { /* fallback */ }
  if (!data) {
    try { data = await fetchJson(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=zh-CN&zoom=10`) } catch { data = null }
  }
  const area = coarseAreaFromReverse(data)
  const fallback = `${lat.toFixed(5)}, ${lon.toFixed(5)}`
  const name = area.area || fallback
  return { lat, lng: lon, area, name }
}
