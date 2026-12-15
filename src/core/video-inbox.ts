// 视频号互动消息（0.8.0 P0）：本机事件派生/本地 KV，只读不广播、不进备份、无中心服务。
import { getKV, setKV } from './db'

export type VideoInboxKind = 'like' | 'favorite' | 'comment' | 'mention' | 'follow'
export interface VideoInboxItem {
  id: string
  kind: VideoInboxKind
  fromPub: string
  fromName?: string
  q?: string
  text?: string
  ts: number
  read?: boolean
}
const KEY = 'video-inbox'
const MAX = 200

export async function listVideoInbox(): Promise<VideoInboxItem[]> {
  const raw = await getKV<unknown>(KEY)
  return Array.isArray(raw) ? (raw as VideoInboxItem[]).filter(x => x && typeof x.id === 'string').sort((a, b) => b.ts - a.ts) : []
}
export async function addVideoInboxItem(item: Omit<VideoInboxItem, 'id'> & { id?: string }): Promise<VideoInboxItem> {
  const full: VideoInboxItem = { ...item, id: item.id || `${item.kind}:${item.fromPub}:${item.q || ''}:${item.ts}` }
  const old = await listVideoInbox()
  if (old.some(x => x.id === full.id)) return full
  await setKV(KEY, [full, ...old].slice(0, MAX))
  return full
}
export async function unreadVideoInboxCount(): Promise<number> { return (await listVideoInbox()).filter(x => !x.read).length }
export async function markVideoInboxRead(ids?: string[]): Promise<void> {
  const list = await listVideoInbox()
  await setKV(KEY, list.map(x => (!ids || ids.includes(x.id) ? { ...x, read: true } : x)))
}
export function groupVideoInbox(items: readonly VideoInboxItem[]): { likes: VideoInboxItem[]; comments: VideoInboxItem[]; follows: VideoInboxItem[] } {
  return {
    likes: items.filter(x => x.kind === 'like' || x.kind === 'favorite'),
    comments: items.filter(x => x.kind === 'comment' || x.kind === 'mention'),
    follows: items.filter(x => x.kind === 'follow'),
  }
}
