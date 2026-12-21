// 位置消息的地图预览与打开链接：不依赖任何地图密钥。
import type { LocationPayload } from './types'

function tileXY(lat: number, lng: number, zoom = 15): { x: number; y: number } {
  const n = Math.pow(2, zoom)
  const x = Math.floor((lng + 180) / 360 * n)
  const latRad = lat * Math.PI / 180
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n)
  return { x: Math.max(0, Math.min(n - 1, x)), y: Math.max(0, Math.min(n - 1, y)) }
}

export function mapTilePrimary(loc: LocationPayload): string {
  const { x, y } = tileXY(loc.lat, loc.lng, 15)
  return `https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=15`
}

export function mapTileFallback(loc: LocationPayload): string {
  const { x, y } = tileXY(loc.lat, loc.lng, 15)
  return `https://tile.openstreetmap.org/15/${x}/${y}.png`
}

export function openMapUrl(loc: LocationPayload): string {
  const lat = loc.lat.toFixed(6)
  const lng = loc.lng.toFixed(6)
  const name = encodeURIComponent(loc.name || '位置')
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  if (/iPhone|iPad|iPod|Macintosh/i.test(ua)) return `https://maps.apple.com/?ll=${lat},${lng}&q=${name}`
  return `https://uri.amap.com/marker?position=${lng},${lat}&name=${name}`
}

export function formatCoord(loc: LocationPayload): string {
  return `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}`
}
