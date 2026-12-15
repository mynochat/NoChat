// 圈子短视频（P0-3）：kind 1024 清单 + kind 1025 分片。
//
// 与正文（1018/1019 RS 纠删）不同：视频不做 RS，纯 48KB 分片 + SHA256 校验。
// 视频丢几片只影响该段播放，交互式流式本来就需要全部片；换来实现简单、开销低。
// 15MB 上限：60s@1.5Mbps ≈ 11MB，留余量；超出前端拒绝。
import { getIdentity, listContacts, getKV, setKV } from './db'
import { encryptFor, decryptFrom, encryptSym, decryptSym, sign, verify, toHex, toB64 } from './crypto'
import { buildSignedEvent, circleVideoManifestTags, circleVideoChunkTags, parseShardTag } from './events'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from './types'
import { relay } from './relay'
import { CIRCLE_TTL_MS } from './circle'
import type { Profile } from './types'

export const VIDEO_MAX_BYTES = 15 * 1024 * 1024
export const VIDEO_CAPTION_MAX = 1000
export const VIDEO_CHUNK_BYTES = 48 * 1024
const MANIFESTS_KEY = 'circle:video-manifests'
const BLOBS_KEY = 'circle:video-blobs'
const KEYS_KEY = 'circle:video-keys'
const MAX_LOCAL_VIDEOS = 20

export interface CircleVideoManifest {
  v: 1
  q: string
  author: string
  createdAt: number
  mime: string
  size: number
  durationSec: number
  chunkCount: number
  chunkHashes: string[]      // 每片 SHA256 前 16 hex
  /** P1 长视频桥：视频本体在外部 URL，清单只传加密元数据（chunkCount=0）。 */
  source?: { type: 'url' | 'ipfs' | 'blossom'; url: string; sha256?: string; size?: number }
  /** P2 视频号：public = 公开视频（无信封、签名可验）；缺省 contacts。 */
  visibility?: 'contacts' | 'public' | 'self'
  /** 公开视频的明文文案（仅 public，contacts 走 captionCipher）。 */
  caption?: string
  captionCipher: string      // 用 postKey 加密的文案
  env: string[]              // 逐人 postKey 信封
  sig: string
}

export interface CircleVideo {
  q: string
  author: string
  createdAt: number
  mime: string
  size: number
  durationSec: number
  caption: string
  localUrl?: string          // 本地 object URL（播放用）
  remoteUrl?: string         // 外部存储桥 URL（长视频流式/直接播放）
  cachedFrom: 'self' | 'relay'
}

interface VideoKeyEnvelope { postKey: string; postQ: string }

function randomHex(bytes: number): string { return toHex(crypto.getRandomValues(new Uint8Array(bytes))) }
function randomB64(bytes: number): string { return toB64(crypto.getRandomValues(new Uint8Array(bytes))) }

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = await crypto.subtle.digest('SHA-256', buf as BufferSource)
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('')
}

function manifestCanonical(m: Omit<CircleVideoManifest, 'sig'>): string {
  return [m.q, m.author, String(m.createdAt), m.mime, String(m.size), String(m.durationSec),
    String(m.chunkCount), m.chunkHashes.join(','), m.captionCipher,
    m.source ? [m.source.type, m.source.url, m.source.sha256 || '', String(m.source.size || 0)].join(':') : '',
    m.visibility || 'contacts', m.caption || ''].join('|')
}

function b64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))
}

function bytesToB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(s)
}

export interface PublishVideoResult {
  q: string
  video: CircleVideo
  manifestEvent: WireEvent
  chunkEvents: WireEvent[]
  chunksPublished: number
}

/** 发布短视频：加密 → 48KB 分片 → 逐片签名发布；清单携带校验哈希。 */
export async function publishCircleVideo(blob: Blob, opts: {
  durationSec: number; caption?: string; mime?: string
}): Promise<PublishVideoResult> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  if (!blob || blob.size <= 0) throw new Error('empty video')
  if (blob.size > VIDEO_MAX_BYTES) throw new Error('video too large (max 15MB)')

  const q = randomHex(16)
  const createdAt = Date.now()
  const postKey = randomB64(32)
  const mime = opts.mime || blob.type || 'video/webm'
  const durationSec = Math.max(0, Math.round(opts.durationSec || 0))
  const captionCipher = await encryptSym(postKey, (opts.caption || '').slice(0, VIDEO_CAPTION_MAX))

  // 明文 → 48KB 分片 → 逐片 AES-GCM(postKey) → base64 密文
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunkCount = Math.ceil(bytes.length / VIDEO_CHUNK_BYTES)
  const chunkContents: string[] = []
  const chunkHashes: string[] = []
  for (let i = 0; i < chunkCount; i++) {
    const slice = bytes.subarray(i * VIDEO_CHUNK_BYTES, (i + 1) * VIDEO_CHUNK_BYTES)
    const cipher = await encryptSym(postKey, bytesToB64(slice))
    chunkContents.push(cipher)
    chunkHashes.push((await sha256Hex(cipher)).slice(0, 16))
  }

  // 钥匙只给通讯录 + 自己所有设备
  const recipients = new Set<string>([id.xPubHex])
  for (const c of await listContacts()) if (c.pubkey && c.profile?.xpub) recipients.add(c.profile.xpub)
  const env: string[] = []
  for (const xpub of recipients) env.push(await encryptFor(xpub, JSON.stringify({ postKey, postQ: q } as VideoKeyEnvelope)))

  const manifest: CircleVideoManifest = {
    v: 1, q, author: id.edPubHex, createdAt, mime, size: bytes.length, durationSec,
    chunkCount, chunkHashes, captionCipher, env, sig: ''
  }
  manifest.sig = await sign(id.edSeedHex, manifestCanonical(manifest))

  const expireAtSec = Math.floor((Date.now() + CIRCLE_TTL_MS) / 1000)
  const manifestEvent = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_VIDEO_MANIFEST,
    circleVideoManifestTags({ q, author: id.edPubHex, chunks: chunkCount, durationSec, expireAtSec }),
    JSON.stringify(manifest))

  const chunkEvents: WireEvent[] = []
  for (let i = 0; i < chunkContents.length; i++) {
    chunkEvents.push(await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_VIDEO_CHUNK,
      circleVideoChunkTags({ q, author: id.edPubHex, index: i, total: chunkCount, hash16: chunkHashes[i], expireAtSec }),
      chunkContents[i]))
  }

  const video: CircleVideo = { q, author: id.edPubHex, createdAt, mime, size: bytes.length, durationSec, caption: (opts.caption || '').slice(0, VIDEO_CAPTION_MAX), cachedFrom: 'self' }
  const localUrl = URL.createObjectURL(blob)
  video.localUrl = localUrl
  await saveLocalVideo(video, blob)
  await saveVideoKey(q, postKey)
  await setKV(`${MANIFESTS_KEY}:${q}`, manifest)

  relay.publish(manifestEvent)
  let chunksPublished = 0
  for (const ev of chunkEvents) if (relay.publish(ev)) chunksPublished++
  return { q, video, manifestEvent, chunkEvents, chunksPublished }
}

/**
 * P1 长视频桥：视频本体放在外部 URL（Blossom/R2/IPFS 网关等），清单只传加密元数据。
 * 不校验 URL 内容（无法在浏览器确认大小），只要求 https/http；sha256 可选，供客户端自行校验。
 */
export async function publishCircleVideoLink(input: {
  url: string; mime?: string; durationSec?: number; caption?: string; sha256?: string; size?: number
  visibility?: 'contacts' | 'public' | 'self'
}): Promise<{ q: string; video: CircleVideo; manifestEvent: WireEvent }> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  if (input.visibility === 'self') throw new Error('self visibility is local-only, not published')
  const url = String(input.url || '').trim()
  if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('invalid video url')
  const q = randomHex(16)
  const createdAt = Date.now()
  const postKey = randomB64(32)
  const captionCipher = await encryptSym(postKey, (input.caption || '').slice(0, VIDEO_CAPTION_MAX))
  const mime = input.mime || 'video/mp4'
  const durationSec = Math.max(0, Math.round(input.durationSec || 0))
  const size = Math.max(0, Math.round(input.size || 0))
  const isPublic = input.visibility === 'public'
  const recipients = new Set<string>([id.xPubHex])
  if (!isPublic) for (const c of await listContacts()) if (c.pubkey && c.profile?.xpub) recipients.add(c.profile.xpub)
  const env: string[] = []
  if (!isPublic) for (const xpub of recipients) env.push(await encryptFor(xpub, JSON.stringify({ postKey, postQ: q } as VideoKeyEnvelope)))
  const manifest: CircleVideoManifest = {
    v: 1, q, author: id.edPubHex, createdAt, mime, size, durationSec,
    chunkCount: 0, chunkHashes: [], captionCipher, env, sig: '',
    source: { type: 'url', url, sha256: input.sha256 || '', size },
    visibility: isPublic ? 'public' : 'contacts',
    caption: isPublic ? (input.caption || '').slice(0, VIDEO_CAPTION_MAX) : undefined
  }
  manifest.sig = await sign(id.edSeedHex, manifestCanonical(manifest))
  const expireAtSec = Math.floor((Date.now() + CIRCLE_TTL_MS) / 1000)
  const manifestEvent = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_VIDEO_MANIFEST,
    circleVideoManifestTags({ q, author: id.edPubHex, chunks: 0, durationSec, expireAtSec }),
    JSON.stringify(manifest))
  relay.publish(manifestEvent)
  const video: CircleVideo = {
    q, author: id.edPubHex, createdAt, mime, size, durationSec,
    caption: (input.caption || '').slice(0, VIDEO_CAPTION_MAX), remoteUrl: url, cachedFrom: 'self'
  }
  await saveLocalVideo(video, new Blob([], { type: mime }))
  await saveVideoKey(q, postKey)
  await setKV(MANIFESTS_KEY + ":" + q, manifest)
  return { q, video, manifestEvent }
}

/** P2 视频号：拉公开视频（不带 authors 过滤，签名可验即收）。 */
export async function fetchPublicVideos(opts: { ttlMs?: number; sinceSec?: number; limit?: number } = {}): Promise<CircleVideo[]> {
  const ttlMs = opts.ttlMs ?? 5000
  const sinceSec = opts.sinceSec ?? Math.floor((Date.now() - CIRCLE_TTL_MS) / 1000)
  const limit = opts.limit ?? 50
  const manifests: CircleVideoManifest[] = []
  const off = relay.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_VIDEO_MANIFEST], since: sinceSec, limit: limit * 4 }],
    'video-feed-public',
    (ev: WireEvent) => {
      if (ev.kind !== EVENT_KIND.CIRCLE_VIDEO_MANIFEST) return
      const m = parseManifest(ev.content)
      if (!m || m.visibility !== 'public' || m.author !== ev.pub) return
      if (!manifests.some(x => x.q === m.q)) manifests.push(m)
    },
    ttlMs
  )
  await new Promise(r => setTimeout(r, ttlMs))
  off()
  const out: CircleVideo[] = []
  for (const m of manifests.sort((a, b) => b.createdAt - a.createdAt)) {
    try {
      if (!(await verify(m.author, m.sig, manifestCanonical(m)))) continue
      const v = await assemblePublic(m)
      if (v) out.push(v)
      if (out.length >= limit) break
    } catch { /* 单条失败跳过 */ }
  }
  return out
}

/** 某作者的公开视频（作者主页）。 */
export async function fetchAuthorVideos(pub: string, opts: { ttlMs?: number; limit?: number } = {}): Promise<CircleVideo[]> {
  if (!pub) return []
  const ttlMs = opts.ttlMs ?? 5000
  const limit = opts.limit ?? 50
  const out: CircleVideo[] = []
  const off = relay.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_VIDEO_MANIFEST], authors: [pub], limit: limit * 3 }],
    'video-author-' + pub.slice(0, 12),
    (ev: WireEvent) => {
      if (ev.kind !== EVENT_KIND.CIRCLE_VIDEO_MANIFEST || ev.pub !== pub) return
      const m = parseManifest(ev.content)
      if (!m || m.visibility !== 'public' || m.author !== pub) return
      void (async () => {
        try {
          if (!(await verify(m.author, m.sig, manifestCanonical(m)))) return
          const v = await assemblePublic(m)
          if (v && !out.some(x => x.q === v.q)) out.push(v)
        } catch { /* 跳过 */ }
      })()
    },
    ttlMs
  )
  await new Promise(r => setTimeout(r, ttlMs))
  off()
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
}

async function assemblePublic(m: CircleVideoManifest): Promise<CircleVideo | null> {
  if (m.visibility !== 'public' || !m.source) return null
  return {
    q: m.q, author: m.author, createdAt: m.createdAt, mime: m.mime, size: m.size,
    durationSec: m.durationSec, caption: m.caption || '', remoteUrl: m.source.url, cachedFrom: 'relay'
  }
}

function parseManifest(content: string): CircleVideoManifest | null {
  try {
    const m = JSON.parse(content) as CircleVideoManifest
    if (!m || m.v !== 1 || typeof m.q !== 'string' || typeof m.author !== 'string') return null
    if (!Array.isArray(m.chunkHashes)) return null
    const isPublic = m.visibility === 'public'
    if (!isPublic && !Array.isArray(m.env)) return null
    if (isPublic && m.chunkCount !== 0) return null // 公开视频仅支持外部链接
    if (!Array.isArray(m.env)) m.env = []
    const hasSource = !!m.source && typeof m.source.url === 'string' && /^https?:\/\//i.test(m.source.url)
    if (hasSource) {
      if (m.chunkCount !== 0 || m.chunkHashes.length !== 0) return null
      if (typeof m.size !== 'number' || m.size < 0) return null
      return m
    }
    if (m.chunkHashes.length !== m.chunkCount || m.chunkCount <= 0) return null
    if (typeof m.size !== 'number' || m.size <= 0 || m.size > VIDEO_MAX_BYTES) return null
    return m
  } catch { return null }
}

async function saveLocalVideo(video: CircleVideo, blob: Blob): Promise<void> {
  const all = await getKV<CircleVideo[]>(MANIFESTS_KEY + ':local') || []
  const cleaned = all.filter(v => v.q !== video.q)
  cleaned.unshift(video)
  await setKV(MANIFESTS_KEY + ':local', cleaned.slice(0, MAX_LOCAL_VIDEOS))
  // 原始 blob 存 IndexedDB（idb 支持 Blob）
  await setKV(`${BLOBS_KEY}:${video.q}`, blob)
}

async function saveVideoKey(q: string, postKey: string): Promise<void> {
  const map = await getKV<Record<string, string>>(KEYS_KEY) || {}
  map[q] = postKey
  await setKV(KEYS_KEY, map)
}

export async function localVideoKey(q: string): Promise<string | undefined> {
  return (await getKV<Record<string, string>>(KEYS_KEY) || {})[q]
}

export async function readLocalVideos(): Promise<CircleVideo[]> {
  const all = await getKV<CircleVideo[]>(MANIFESTS_KEY + ':local') || []
  return all.filter(v => v && typeof v.q === 'string').sort((a, b) => b.createdAt - a.createdAt)
}

/** 取本地 blob（发布者自己回显用）。 */
export async function getLocalVideoBlob(q: string): Promise<Blob | undefined> {
  return await getKV<Blob>(`${BLOBS_KEY}:${q}`)
}

/** 从 relay 拉通讯录作者的短视频清单，逐条拼回并解密。 */
export async function fetchCircleVideos(opts: {
  ttlMs?: number
  sinceSec?: number
  /** 每收到一个合法分片回调一次（用于骨架进度）；不改变收片与解密语义。 */
  onProgress?: (p: { q: string; received: number; total: number; bytes: number }) => void
  /** CIRCLE-28：仅返回清单（不下载分片），由 MSE 播放器按需流式取片；无 MSE 时不要开。 */
  streamMode?: boolean
} = {}): Promise<CircleVideo[]> {
  const id = await getIdentity()
  if (!id) return []
  const ttlMs = opts.ttlMs ?? 5000
  const sinceSec = opts.sinceSec ?? Math.floor((Date.now() - CIRCLE_TTL_MS) / 1000)
  const allowed = new Set<string>([id.edPubHex])
  for (const c of await listContacts()) allowed.add(c.pubkey)

  const manifests: CircleVideoManifest[] = []
  const off = relay.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_VIDEO_MANIFEST], authors: Array.from(allowed), since: sinceSec }],
    'circle-video-manifests',
    (ev: WireEvent) => {
      if (ev.kind !== EVENT_KIND.CIRCLE_VIDEO_MANIFEST) return
      const m = parseManifest(ev.content)
      if (!m || m.author !== ev.pub || !allowed.has(m.author)) return
      if (!manifests.some(x => x.q === m.q)) manifests.push(m)
    },
    ttlMs
  )
  await new Promise(r => setTimeout(r, ttlMs))
  off()

  const out: CircleVideo[] = []
  for (const m of manifests.sort((a, b) => b.createdAt - a.createdAt).slice(0, 10)) {
    try {
      const ok = await verify(m.author, m.sig, manifestCanonical(m))
      if (!ok) continue
      if (opts.streamMode && !m.source && m.visibility !== 'public') {
        // 流式模式：只解出 postKey/文案并返回清单，分片交给 MseVideoPlayer 边下边播。
        const sid = await getIdentity()
        if (!sid) continue
        let postKey = ''
        for (const env of m.env) {
          try { const e = JSON.parse(await decryptFrom(sid.xSeedHex, env)) as VideoKeyEnvelope; if (e.postQ === m.q && typeof e.postKey === 'string') { postKey = e.postKey; break } } catch { /* 别人的信封 */ }
        }
        if (!postKey) continue
        let caption = ''
        try { caption = await decryptSym(postKey, m.captionCipher) } catch { /* 无文案 */ }
        await saveVideoKey(m.q, postKey)
        out.push({ q: m.q, author: m.author, createdAt: m.createdAt, mime: m.mime, size: m.size, durationSec: m.durationSec, caption, cachedFrom: 'relay' })
        continue
      }
      const v = await assembleVideo(m, ttlMs, opts.onProgress)
      if (v) out.push(v)
    } catch { /* 单条失败不影响其它 */ }
  }
  return out
}

async function assembleVideo(m: CircleVideoManifest, ttlMs: number,
  onProgress?: (p: { q: string; received: number; total: number; bytes: number }) => void): Promise<CircleVideo | null> {
  const id = await getIdentity()
  if (!id) return null
  // P2 公开视频：无信封、无需 postKey，签名已在 fetch 时校验。
  if (m.visibility === 'public') {
    if (!m.source) return null
    return {
      q: m.q, author: m.author, createdAt: m.createdAt, mime: m.mime, size: m.size,
      durationSec: m.durationSec, caption: m.caption || '', remoteUrl: m.source.url, cachedFrom: 'relay'
    }
  }
  // P1 长视频桥：manifest 指向外部 URL，不需要拉分片。
  if (m.source) {
    let postKey = ''
    for (const env of m.env) {
      try {
        const e = JSON.parse(await decryptFrom(id.xSeedHex, env)) as VideoKeyEnvelope
        if (e.postQ === m.q && typeof e.postKey === 'string') { postKey = e.postKey; break }
      } catch { /* 别人的信封 */ }
    }
    if (!postKey) return null
    let caption = ''
    try { caption = await decryptSym(postKey, m.captionCipher) } catch { /* 无文案 */ }
    await saveVideoKey(m.q, postKey)
    return {
      q: m.q, author: m.author, createdAt: m.createdAt, mime: m.mime, size: m.size,
      durationSec: m.durationSec, caption, remoteUrl: m.source.url, cachedFrom: 'relay'
    }
  }
  const chunkContents: Array<string | undefined> = new Array(m.chunkCount)
  let received = 0
  let receivedBytes = 0
  const off = relay.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_VIDEO_CHUNK], '#q': [m.q] }],
    `circle-video-chunks-${m.q}`,
    (ev: WireEvent) => {
      if (ev.kind !== EVENT_KIND.CIRCLE_VIDEO_CHUNK) return
      if (ev.pub !== m.author) return
      const s = parseShardTag(firstTag(ev.tags, TAGS.shard))
      const h = firstTag(ev.tags, TAGS.hash)
      if (!s || s.total !== m.chunkCount || s.index >= m.chunkCount) return
      if (h && h !== m.chunkHashes[s.index]) return
      if (!chunkContents[s.index]) {
        chunkContents[s.index] = ev.content
        received++
        // 用清单总大小按片数折算明文进度（密文 base64 会虚高，不能直接展示给用户）。
        receivedBytes = Math.round((m.size * received) / m.chunkCount)
        onProgress?.({ q: m.q, received, total: m.chunkCount, bytes: receivedBytes })
      }
    },
    ttlMs
  )
  await new Promise(r => setTimeout(r, ttlMs))
  off()

  if (chunkContents.some(c => !c)) return null // 缺片：短视频全下完再播（iPhone PWA 无 MSE）

  // 解信封拿 postKey
  let postKey = ''
  for (const env of m.env) {
    try {
      const e = JSON.parse(await decryptFrom(id.xSeedHex, env)) as VideoKeyEnvelope
      if (e.postQ === m.q && typeof e.postKey === 'string') { postKey = e.postKey; break }
    } catch { /* 别人的信封解不开 */ }
  }
  if (!postKey) return null

  const parts: Uint8Array[] = []
  for (let i = 0; i < m.chunkCount; i++) {
    const cipher = chunkContents[i]!
    if ((await sha256Hex(cipher)).slice(0, 16) !== m.chunkHashes[i]) return null
    const b64 = await decryptSym(postKey, cipher)
    parts.push(b64ToBytes(b64))
  }
  const total = parts.reduce((n, p) => n + p.length, 0)
  const merged = new Uint8Array(total)
  let off2 = 0
  for (const p of parts) { merged.set(p, off2); off2 += p.length }
  if (merged.length !== m.size) return null

  let caption = ''
  try { caption = await decryptSym(postKey, m.captionCipher) } catch { /* 旧数据无文案 */ }
  const blob = new Blob([merged], { type: m.mime })
  await saveVideoKey(m.q, postKey)
  const video: CircleVideo = {
    q: m.q, author: m.author, createdAt: m.createdAt, mime: m.mime, size: m.size,
    durationSec: m.durationSec, caption, localUrl: URL.createObjectURL(blob), cachedFrom: 'relay'
  }
  await setKV(`${BLOBS_KEY}:${m.q}`, blob)
  return video
}

/** CIRCLE-28：流式层复用清单解析与签名规范串，避免协议解析出现第二份实现。 */
export function parseCircleVideoManifest(content: string): CircleVideoManifest | null {
  return parseManifest(content)
}

export function circleVideoManifestCanonical(m: Omit<CircleVideoManifest, 'sig'>): string {
  return manifestCanonical(m)
}


