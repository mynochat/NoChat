// 视频号发布状态机（纯端侧）：校验 → 裁剪/压缩 → 封面 → 分片发布 → 本地回显。
// 视频号只发布本机视频 Blob，不走 publishCircleVideoLink；self 仅本机保存，不广播。
import { getKV, setKV, delKV, getIdentity } from './db'
import { toHex } from './crypto'
import { parseTopics, VIDEO_TOPIC_MAX } from './video-topics'
import { VIDEO_CAPTION_MAX, VIDEO_MAX_BYTES, publishCircleVideo, type CircleVideo } from './circle-video'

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

/** 发布前统一校验/裁剪：文案 1000 码点内、话题由 parseTopics 派生、标题可空、可见性缺省 public。 */
export function checkVideoPublish(input: VideoPublishInput): VideoPublishCheck {
  const caption = String(input.caption || '').slice(0, VIDEO_CAPTION_MAX)
  const topics = parseTopics(caption).slice(0, VIDEO_TOPIC_MAX)
  const title = String(input.title || '').trim().slice(0, 100)
  // 缺省 public（W11/NC-V2-013）；旧数据无 visibility 的兼容默认 contacts 在 circle-video.parseManifest 处理。
  const vis = input.visibility === undefined ? 'public'
    : (ALLOWED_VIS.includes(input.visibility as VideoVisibility) ? input.visibility as VideoVisibility : 'contacts')
  if (input.url !== undefined) {
    const url = String(input.url || '').trim()
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: '请输入 http(s) 视频链接', caption, topics, title, visibility: vis }
  }
  return { ok: true, caption, topics, title, visibility: vis }
}

// 发布目标留 1MB 余量：publishCircleVideo 硬上限 15MB，压缩目标 14MB。
export const VIDEO_PUBLISH_TARGET_BYTES = 14 * 1024 * 1024
export const VIDEO_MAX_DURATION_SEC = 60

export interface VideoPublishPlan {
  caption: string
  topics: string[]
  title: string
  visibility: VideoVisibility
  durationSec: number
  blobSize: number
  needsTrim: boolean
  reasons: string[]
}

/** 纯函数：决定是否需要裁剪压缩，供发布页与测试共用。 */
export function planVideoPublish(input: {
  blobSize: number; durationSec?: number; caption?: string; title?: string; visibility?: VideoVisibility
}): VideoPublishPlan {
  const checked = checkVideoPublish(input)
  const durationSec = Math.max(0, Math.round(Number(input.durationSec) || 0))
  const blobSize = Math.max(0, Math.round(Number(input.blobSize) || 0))
  const reasons: string[] = []
  if (blobSize > VIDEO_PUBLISH_TARGET_BYTES) reasons.push('体积超过 14MB，需要裁剪压缩')
  if (durationSec > VIDEO_MAX_DURATION_SEC) reasons.push('时长超过 60 秒，需要裁剪')
  return {
    caption: checked.caption,
    topics: checked.topics,
    title: checked.title,
    visibility: checked.visibility,
    durationSec,
    blobSize,
    needsTrim: reasons.length > 0,
    reasons
  }
}

export interface VideoDraft { caption: string; title: string; visibility: VideoVisibility; topics: string[]; savedAt: number; failed?: boolean }
const DRAFT_KEY = 'video-draft'

export async function loadVideoDraft(): Promise<VideoDraft | null> {
  const raw = await getKV<VideoDraft | null>(DRAFT_KEY)
  return raw && typeof raw.caption === 'string' ? raw : null
}
export async function saveVideoDraft(d: Omit<VideoDraft, 'savedAt' | 'topics'> & { topics?: string[]; savedAt?: number }): Promise<VideoDraft> {
  const saved: VideoDraft = {
    caption: String(d.caption || '').slice(0, VIDEO_CAPTION_MAX),
    title: String(d.title || ''),
    visibility: d.visibility || 'contacts',
    topics: parseTopics(d.caption || ''),
    savedAt: d.savedAt ?? Date.now(),
    failed: d.failed
  }
  await setKV(DRAFT_KEY, saved)
  return saved
}
export async function clearVideoDraft(): Promise<void> { await delKV(DRAFT_KEY) }

const COVER_PREFIX = 'video:cover:'
const LOCAL_VIDEOS_KEY = 'circle:video-manifests:local'
const LOCAL_BLOBS_PREFIX = 'circle:video-blobs:'
const MANIFEST_KEY_PREFIX = 'circle:video-manifests:'
const VIDEO_KEYS_KEY = 'circle:video-keys'
const MAX_LOCAL_VIDEOS = 20

export async function saveVideoCover(q: string, cover: string): Promise<void> {
  if (!q || !cover || !cover.startsWith('data:image/')) return
  await setKV(COVER_PREFIX + q, cover)
}
export async function loadVideoCover(q: string): Promise<string> {
  if (!q) return ''
  try {
    const value = await getKV<string>(COVER_PREFIX + q)
    return typeof value === 'string' && value.startsWith('data:image/') ? value : ''
  } catch { return '' }
}

function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)))
}
function assertActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
}
function report(onProgress: ((percent: number) => void) | undefined, percent: number): void {
  onProgress?.(Math.max(0, Math.min(100, Math.round(percent))))
}

export interface PublishVideoOptions {
  blob: Blob
  durationSec?: number
  caption?: string
  title?: string
  visibility?: VideoVisibility
  /** 已截取的 jpeg dataURL；缺省时发布页会先自动截取。 */
  cover?: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}
export interface VideoPublishResult {
  q: string
  video: CircleVideo
  chunksPublished: number
  localOnly: boolean
  cover: string
}

async function createLocalOnlyVideo(blob: Blob, checked: VideoPublishCheck, durationSec: number): Promise<CircleVideo> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const q = randomHex(16)
  const video: CircleVideo = {
    q,
    author: id.edPubHex,
    createdAt: Date.now(),
    mime: blob.type || 'video/webm',
    size: blob.size,
    durationSec,
    caption: checked.caption,
    visibility: 'self',
    cachedFrom: 'self'
  }
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') video.localUrl = URL.createObjectURL(blob)
  const all = await getKV<CircleVideo[]>(LOCAL_VIDEOS_KEY) || []
  const persisted = { ...video }
  delete persisted.localUrl
  await setKV(LOCAL_VIDEOS_KEY, [persisted, ...all.filter(v => v?.q !== q)].slice(0, MAX_LOCAL_VIDEOS))
  await setKV(LOCAL_BLOBS_PREFIX + q, blob)
  return video
}

/** 失败回滚：删掉本次产生的本机回显/封面/密钥，原视频仍留在发布页，可重试。 */
export async function rollbackLocalVideo(q: string): Promise<void> {
  if (!q) return
  try {
    const all = await getKV<CircleVideo[]>(LOCAL_VIDEOS_KEY) || []
    await setKV(LOCAL_VIDEOS_KEY, all.filter(v => v?.q !== q).slice(0, MAX_LOCAL_VIDEOS))
  } catch { /* 本机状态不可写时也继续清其它键 */ }
  for (const key of [LOCAL_BLOBS_PREFIX + q, MANIFEST_KEY_PREFIX + q, COVER_PREFIX + q]) {
    try { await delKV(key) } catch { /* 本来就没有 */ }
  }
  try {
    const keys = await getKV<Record<string, string>>(VIDEO_KEYS_KEY) || {}
    if (keys[q]) { delete keys[q]; await setKV(VIDEO_KEYS_KEY, keys) }
  } catch { /* 同上 */ }
}

/**
 * 真正发布本机视频：public/contacts 走 circle-video 分片签名广播；self 只写本机。
 * relay 一片都没接收时按失败处理并回滚，不让“发布成功”变成空壳。
 */
export async function publishVideoFile(opts: PublishVideoOptions): Promise<VideoPublishResult> {
  const checked = checkVideoPublish(opts)
  if (!checked.ok) throw new Error(checked.error || '发布内容不合法')
  assertActive(opts.signal)
  const blob = opts.blob
  if (!blob || blob.size <= 0) throw new Error('empty video')
  if (blob.size > VIDEO_MAX_BYTES) throw new Error('video too large (max 15MB)')
  const durationSec = Math.max(0.1, Math.round(Number(opts.durationSec) || 1))
  report(opts.onProgress, 5)

  let result: VideoPublishResult
  if (checked.visibility === 'self') {
    const video = await createLocalOnlyVideo(blob, checked, durationSec)
    result = { q: video.q, video, chunksPublished: 0, localOnly: true, cover: '' }
  } else {
    const res = await publishCircleVideo(blob, {
      durationSec,
      caption: checked.caption,
      mime: blob.type || 'video/webm',
      visibility: checked.visibility === 'public' ? 'public' : 'contacts'
    })
    assertActive(opts.signal)
    if (res.chunksPublished <= 0) {
      await rollbackLocalVideo(res.q)
      throw new Error('视频没有发出去，请检查网络后重试')
    }
    result = { q: res.q, video: res.video, chunksPublished: res.chunksPublished, localOnly: false, cover: '' }
  }

  report(opts.onProgress, 90)
  if (opts.cover) {
    try { await saveVideoCover(result.q, opts.cover); result.cover = opts.cover } catch { /* 封面失败不影响作品发布 */ }
  }
  assertActive(opts.signal)
  report(opts.onProgress, 100)
  return result
}