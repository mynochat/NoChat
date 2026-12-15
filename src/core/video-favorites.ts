// 视频号本机收藏（0.8.0 P0 · D3 喜欢/收藏=本机 KV，零协议、不进备份、不广播）。
import { getKV, setKV } from './db'

const KEY = 'video-favorites'

export async function listVideoFavorites(): Promise<string[]> {
  const raw = await getKV<unknown>(KEY)
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && !!x) : []
}

export async function isVideoFavorite(q: string): Promise<boolean> {
  return !!q && (await listVideoFavorites()).includes(q)
}

/** 返回切换后的收藏状态；重复调用幂等。 */
export async function toggleVideoFavorite(q: string): Promise<boolean> {
  if (!q) return false
  const list = await listVideoFavorites()
  const on = !list.includes(q)
  await setKV(KEY, on ? [q, ...list] : list.filter(x => x !== q))
  return on
}
