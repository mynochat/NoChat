// 圈子图片原图分发：本机先存原图压缩版与分片，朋友按 q 按需下载。
// 不新增事件号：复用 1019 CIRCLE_CHUNK，role=media 与正文分片隔离；取件号 q = sha256(dataUrl) 前 32 hex。
// 中继只见密文分片；没有 postKey 的设备拿不到原图，本机命中原图时完全离线显示。
import { delKV, getKV, setKV } from './db'
import { decryptSym, encryptSym, sha256Hex } from './crypto'
import { buildSignedEvent, circleChunkTags, parseShardTag } from './events'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from './types'
import { relay } from './relay'
import { SHARD_MAX_BYTES } from './erasure'

export const CIRCLE_MEDIA_ROLE = 'media'
const ORIGINAL_KEY = 'circle:media:original:'
const ORIGINAL_INDEX_KEY = 'circle:media:index'
const CHUNKS_KEY = 'circle:media:chunks'
const AUTHOR_KEY = 'circle:author:'
const MEDIA_PLAIN_CHUNK = 15 * 1024
const MAX_ORIGINALS = 120
const MAX_CHUNKS = 4000

export interface CircleMediaOriginal {
  q: string
  dataUrl: string
  mime: string
  sha256: string
  size: number
  ts: number
}

export interface CircleMediaChunkRecord {
  q: string
  i: number
  n: number
  data: string
  h: string
  role: 'media'
  ts: number
}

export interface CircleAuthorSnapshot {
  name: string
  avatar: string
  ts: number
}

export interface BuildCircleMediaResult {
  events: WireEvent[]
  chunks: CircleMediaChunkRecord[]
  q: string
  sha256: string
  total: number
}

/** 取件号：同一张压缩原图恒定 32 hex；不把文件名、作者、时间等元数据写进 q。 */
export async function circleMediaQ(dataUrl: string): Promise<string> {
  return (await sha256Hex(dataUrl)).slice(0, 32)
}

/** 原图本机快照：先写 IndexedDB，再做网络分发；超过上限只淘汰最早的图片，不动动态正文。 */
export async function rememberCircleImage(q: string, dataUrl: string, mime = 'image/jpeg'): Promise<void> {
  if (!q || !dataUrl.startsWith('data:image/')) return
  const record: CircleMediaOriginal = {
    q, dataUrl, mime,
    sha256: await sha256Hex(dataUrl),
    size: dataUrl.length,
    ts: Date.now()
  }
  await setKV(ORIGINAL_KEY + q, record)
  const index = await getKV<string[]>(ORIGINAL_INDEX_KEY) || []
  const next = [q, ...index.filter(x => x !== q)]
  await setKV(ORIGINAL_INDEX_KEY, next.slice(0, MAX_ORIGINALS))
  for (const old of next.slice(MAX_ORIGINALS)) {
    try { await delKV(ORIGINAL_KEY + old) } catch { /* 清理失败不影响当前图 */ }
  }
}

export async function readLocalCircleImage(q: string): Promise<CircleMediaOriginal | undefined> {
  if (!q) return undefined
  const rec = await getKV<CircleMediaOriginal>(ORIGINAL_KEY + q)
  if (!rec || typeof rec.dataUrl !== 'string' || !rec.dataUrl.startsWith('data:image/')) return undefined
  return rec
}

async function saveCircleMediaChunks(q: string, chunks: CircleMediaChunkRecord[]): Promise<void> {
  if (!q || !chunks.length) return
  const all = await getKV<CircleMediaChunkRecord[]>(CHUNKS_KEY) || []
  const byKey = new Map(all.map(c => [c.q + ':' + c.i, c] as const))
  for (const c of chunks) if (c.q === q && c.role === CIRCLE_MEDIA_ROLE) byKey.set(c.q + ':' + c.i, c)
  await setKV(CHUNKS_KEY, Array.from(byKey.values()).slice(-MAX_CHUNKS))
}

function splitDataUrl(dataUrl: string): string[] {
  const out: string[] = []
  for (let i = 0; i < dataUrl.length; i += MEDIA_PLAIN_CHUNK) out.push(dataUrl.slice(i, i + MEDIA_PLAIN_CHUNK))
  return out
}

/**
 * 作者发布原图分片：每片先 AES-GCM(postKey) 再 base64，单事件内容严格小于 32KiB。
 * 作者本机同时落原图与分片，因此自己及同号设备后续打开原图不再依赖中继。
 */
export async function buildCircleMediaEvents(
  edSeedHex: string, edPubHex: string, q: string, author: string,
  dataUrl: string, key: string, expireAtSec: number
): Promise<BuildCircleMediaResult> {
  if (!q || !dataUrl.startsWith('data:image/') || !key) throw new Error('invalid circle media input')
  const parts = splitDataUrl(dataUrl)
  const events: WireEvent[] = []
  const chunks: CircleMediaChunkRecord[] = []
  for (let i = 0; i < parts.length; i++) {
    const data = await encryptSym(key, parts[i])
    if (data.length > SHARD_MAX_BYTES) throw new Error('圈子原图分片超过 32KiB')
    const h = (await sha256Hex(data)).slice(0, 16)
    const tags = circleChunkTags({
      q, author, index: i, total: parts.length, k: 1,
      hash16: h, expireAtSec, role: CIRCLE_MEDIA_ROLE
    })
    events.push(await buildSignedEvent(edSeedHex, edPubHex, EVENT_KIND.CIRCLE_CHUNK, tags, data))
    chunks.push({ q, i, n: parts.length, data, h, role: CIRCLE_MEDIA_ROLE, ts: Date.now() })
  }
  await saveCircleMediaChunks(q, chunks)
  await rememberCircleImage(q, dataUrl)
  return { events, chunks, q, sha256: await sha256Hex(dataUrl), total: parts.length }
}

/** 接收侧把 role=media 的分片缓存到本机，让每台看过动态的设备都能当分发点。 */
export async function cacheCircleMediaChunk(ev: WireEvent): Promise<boolean> {
  if (!ev || ev.kind !== EVENT_KIND.CIRCLE_CHUNK) return false
  if (firstTag(ev.tags, TAGS.role) !== CIRCLE_MEDIA_ROLE) return false
  const q = firstTag(ev.tags, TAGS.query)
  const s = parseShardTag(firstTag(ev.tags, TAGS.shard))
  const h = firstTag(ev.tags, TAGS.hash)
  if (!q || !s || !h || ev.content.length > SHARD_MAX_BYTES) return false
  if ((await sha256Hex(ev.content)).slice(0, 16) !== h) return false
  await saveCircleMediaChunks(q, [{ q, i: s.index, n: s.total, data: ev.content, h, role: CIRCLE_MEDIA_ROLE, ts: Date.now() }])
  return true
}

/** 发布失败回滚：只删本次图片的快照与分片，不碰其他动态。 */
export async function rollbackCircleMedia(qs: string[]): Promise<void> {
  const unique = Array.from(new Set(qs.filter(Boolean)))
  if (!unique.length) return
  try {
    const index = await getKV<string[]>(ORIGINAL_INDEX_KEY) || []
    await setKV(ORIGINAL_INDEX_KEY, index.filter(q => !unique.includes(q)))
    for (const q of unique) await delKV(ORIGINAL_KEY + q)
  } catch { /* 回滚尽力而为 */ }
  try {
    const all = await getKV<CircleMediaChunkRecord[]>(CHUNKS_KEY) || []
    await setKV(CHUNKS_KEY, all.filter(c => !unique.includes(c.q)))
  } catch { /* 回滚尽力而为 */ }
}

/** 按 q 取原图：本机快照 → 本机分片 → 中继 1019 分片；全过程只接受持有 key 的设备解密。 */
export async function getCircleImageByQ(
  q: string, key: string, opts: { ttlMs?: number } = {}
): Promise<string | undefined> {
  if (!q || !key) return undefined
  const local = await readLocalCircleImage(q)
  if (local) return local.dataUrl

  const byIndex = new Map<number, CircleMediaChunkRecord>()
  let total = 0
  const collect = (c: CircleMediaChunkRecord) => {
    if (c.q !== q || c.role !== CIRCLE_MEDIA_ROLE || byIndex.has(c.i)) return
    if (c.i < 0 || c.n <= 0 || c.i >= c.n || !/^[0-9a-f]{16}$/.test(c.h)) return
    byIndex.set(c.i, c)
    total = Math.max(total, c.n)
  }
  const stored = await getKV<CircleMediaChunkRecord[]>(CHUNKS_KEY) || []
  for (const c of stored) {
    if (c.q === q && (await sha256Hex(c.data)).slice(0, 16) === c.h) collect(c)
  }
  const complete = () => total > 0 && byIndex.size >= total && Array.from({ length: total }, (_, i) => i).every(i => byIndex.has(i))

  if (!complete()) {
    const ttl = opts.ttlMs ?? 2200
    const off = relay.queryOnce(
      [{ kinds: [EVENT_KIND.CIRCLE_CHUNK], '#q': [q] }],
      'circle-media-' + q,
      ev => {
        if (!ev || ev.kind !== EVENT_KIND.CIRCLE_CHUNK) return
        if (firstTag(ev.tags, TAGS.role) !== CIRCLE_MEDIA_ROLE) return
        if (firstTag(ev.tags, TAGS.query) !== q) return
        const s = parseShardTag(firstTag(ev.tags, TAGS.shard))
        const h = firstTag(ev.tags, TAGS.hash)
        if (!s || !h || ev.content.length > SHARD_MAX_BYTES) return
        void sha256Hex(ev.content).then(digest => {
          if (digest.slice(0, 16) !== h) return
          collect({ q, i: s.index, n: s.total, data: ev.content, h, role: CIRCLE_MEDIA_ROLE, ts: Date.now() })
        })
      }, ttl)
    await new Promise(r => setTimeout(r, ttl))
    off()
    if (!complete()) return undefined
    await saveCircleMediaChunks(q, Array.from(byIndex.values()))
  }

  const parts: string[] = []
  for (let i = 0; i < total; i++) {
    try { parts.push(await decryptSym(key, byIndex.get(i)!.data)) } catch { return undefined }
  }
  const dataUrl = parts.join('')
  if (!dataUrl.startsWith('data:image/')) return undefined
  await rememberCircleImage(q, dataUrl)
  return dataUrl
}

/** 保存大图：浏览器走 a[download]，桌面外壳/Node 环境安全跳过。 */
export function saveCircleImageFile(dataUrl: string, fileName: string): boolean {
  if (!dataUrl.startsWith('data:image/') || typeof document === 'undefined') return false
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = fileName || 'circle-image.jpg'
  document.body.appendChild(a)
  a.click()
  a.remove()
  return true
}

/** 作者昵称/头像的圈子专用本机快照：网络只做校正，离线先渲染。 */
export async function saveCircleAuthorSnapshot(pub: string, name: string, avatar: string): Promise<void> {
  if (!pub) return
  await setKV(AUTHOR_KEY + pub, { name: String(name || ''), avatar: String(avatar || ''), ts: Date.now() } satisfies CircleAuthorSnapshot)
}

export async function readCircleAuthorSnapshot(pub: string): Promise<CircleAuthorSnapshot | undefined> {
  if (!pub) return undefined
  const v = await getKV<CircleAuthorSnapshot>(AUTHOR_KEY + pub)
  if (!v || typeof v !== 'object') return undefined
  return { name: String(v.name || ''), avatar: String(v.avatar || ''), ts: Number(v.ts) || 0 }
}
