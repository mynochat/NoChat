// 视频号发布校验与草稿（0.8.0 P0）：纯端侧、零协议；文案≤1000、话题≤5×20、标题可空、可见性三值。
import { getKV, setKV, delKV } from './db'
import { parseTopics, VIDEO_TOPIC_MAX } from './video-topics'
import { VIDEO_CAPTION_MAX } from './circle-video'

export type VideoVisibility = 'public' | 'contacts' | 'self'
export interface VideoPublishInput {
  caption?: string
  title?: string
  url?: string
  visibility?: VideoVisibility
}
export interface VideoPublishCheck {
  ok: boolean
  error?: string
  caption: string
  topics: string[]
  title: string
  visibility: VideoVisibility
}

const ALLOWED_VIS: VideoVisibility[] = ['public', 'contacts', 'self']

/** 发布前统一校验/裁剪：文案 1000 码点内、话题由 parseTopics 派生、标题可空、可见性默认 contacts（旧数据口径）。 */
export function checkVideoPublish(input: VideoPublishInput): VideoPublishCheck {
  const caption = String(input.caption || '').slice(0, VIDEO_CAPTION_MAX)
  const topics = parseTopics(caption).slice(0, VIDEO_TOPIC_MAX)
  const title = String(input.title || '').trim().slice(0, 100)
  // 0.8.0 发布页默认「公开」（W11/NC-V2-013）；旧数据无 visibility 的兼容默认 contacts 在 circle-video.parseManifest，不在此处。
  const vis = input.visibility === undefined ? 'public' : (ALLOWED_VIS.includes(input.visibility as VideoVisibility) ? input.visibility as VideoVisibility : 'contacts')
  if (input.url !== undefined) {
    const url = String(input.url || '').trim()
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: '请输入 http(s) 视频链接', caption, topics, title, visibility: vis }
  }
  return { ok: true, caption, topics, title, visibility: vis }
}

export interface VideoDraft { caption: string; title: string; visibility: VideoVisibility; topics: string[]; savedAt: number; failed?: boolean }
const DRAFT_KEY = 'video-draft'

export async function loadVideoDraft(): Promise<VideoDraft | null> {
  const raw = await getKV<VideoDraft | null>(DRAFT_KEY)
  return raw && typeof raw.caption === 'string' ? raw : null
}
export async function saveVideoDraft(d: Omit<VideoDraft, 'savedAt' | 'topics'> & { topics?: string[]; savedAt?: number }): Promise<VideoDraft> {
  const saved: VideoDraft = { caption: String(d.caption || '').slice(0, VIDEO_CAPTION_MAX), title: String(d.title || ''), visibility: d.visibility || 'contacts', topics: parseTopics(d.caption || ''), savedAt: d.savedAt ?? Date.now(), failed: d.failed }
  await setKV(DRAFT_KEY, saved)
  return saved
}
export async function clearVideoDraft(): Promise<void> { await delKV(DRAFT_KEY) }


