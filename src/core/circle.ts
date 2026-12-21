// 圈子服务（03 §7）：1018 索引 + 1019 碎片 + RS(5,8) 分发 + 评论/点赞/墓碑。
//
// 中继只见密文：正文用每条动态的随机 postKey 做 AES-GCM 加密；postKey 逐人用
// 通讯录 X25519 公钥封成信封（密文），随索引的 env 字段一起发出；正文块再 RS(5,8)
// 切成 8 片。陌生人即使拿到索引与碎片，没有自己的信封也解不开。
//
// 纪律：kind 只从 types.ts::EVENT_KIND 取；tag 只用 events.ts 构造器（内部走 TAGS）；
// 发布只走 relay 现有 API（publishWithAck / publish，与 chat.ts 一致），本模块不建 WebSocket。
// 译文/原消息「只增不改」：载荷字段白名单构造，译文/永不翻译字段一律不混入协议。
import { getIdentity, getKV, setKV, delKV, listContacts } from './db'
import { encryptFor, decryptFrom, encryptSym, decryptSym, sha256Hex, toB64, toHex, sign, verify } from './crypto'
import { buildSignedEvent, circlePostTags, circleChunkTags, parseShardTag } from './events'
import { encodeShards, decodeShards, ERASURE_K, ERASURE_N, SHARD_MAX_BYTES, POST_PLAINTEXT_MAX_BYTES } from './erasure'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from './types'
import { relay, type AckResult } from './relay'
import { randomUuid } from './capabilities'
import { buildCircleMediaEvents, cacheCircleMediaChunk, getCircleImageByQ, rollbackCircleMedia } from './circle-media'
export { circleMediaQ, readLocalCircleImage, saveCircleImageFile } from './circle-media'

/** 公共中继是 7 天接力仓（03 §7.1/§7.8）；本机缓存不因 TTL 自动删除。 */
export const CIRCLE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const POSTS_KEY = 'circle:posts'
const CHUNKS_KEY = 'circle:chunks'
const KEYS_KEY = 'circle:post-keys'      // postKey 只存本机，绝不上中继明文
const INDEX_KEY = 'circle:indexes'
const COMMENTS_KEY = 'circle:comments'
const LIKES_KEY = 'circle:likes'

/**
 * 永不混入圈子载荷/索引的字段（09 T-P4/T-P5：译文只增不改，永不翻译字段不进协议）。
 * 构造载荷用字段白名单，不从调用方对象展开——调用方多塞的字段会被丢弃。
 */
export const CIRCLE_FORBIDDEN_FIELDS = [
  'translation', 'translations', 'translatedText', 'translatedFrom', 'translatedTo',
  'sourceMessageId', 'neverTranslate', 'neverTranslateKind', 'engine', 'detectedFrom'
] as const

export interface CircleMedia {
  kind: 'image' | 'video'
  mime: string
  size: number
  w?: number
  h?: number
  blobQ: string
  /** 原图分片密钥（与 postKey 同源，只存在于加密正文内） */
  key: string
  /** 随动态正文加密分发的缩略图（dataUrl），供未持有本机原图的设备显示 */
  thumb?: string
}

export type CircleVisibility = 'contacts' | 'onlyMe' | 'selected'

/** 解密后的本地动态记录（03 §7.3 CirclePost）。 */
export interface CirclePost {
  q: string
  author: string
  createdAt: number           // 毫秒，排序唯一依据
  text: string                // ≤ 2000 字符
  media?: CircleMedia[]
  location?: { lat: number; lng: number; name: string }
  visibility: CircleVisibility
  visibleTo?: string[]
  remindTo?: string[]
  sig: string
  rev: number
  deleted?: boolean
  cachedFrom?: 'relay' | 'friend' | 'self'
}

export interface CircleChunk {
  q: string
  i: number
  n: number
  k: number
  data: string                // base64 密文片
  h: string                   // sha256(content) 前 16 hex
  ttl: number                 // 本地毫秒
  holder: string              // 供应者（不是作者）
}

export interface CircleComment {
  id: string
  q: string
  from: string
  text: string
  ts: number
  replyTo?: string
  sig: string
}

export interface CircleLike {
  q: string
  from: string
  ts: number
  act: 'like' | 'unlike'
  sig: string
}

/** 1018 索引 content：明文元数据 + 逐收件人密文信封；绝不含正文/昵称/译文。 */
export interface CircleIndex {
  q: string
  author: string
  createdAt: number
  size: number                // cipherBlob 字节数
  k: number
  n: number
  mediaCount: number
  hasLocation: boolean
  /** 每个通讯录成员（含自己所有设备）一份 encryptFor(xpub, {postKey,postQ}) 密文 */
  env: string[]
}

interface PostKeyEnvelope { postKey: string; postQ: string }

function randomHex(bytes: number): string { return toHex(crypto.getRandomValues(new Uint8Array(bytes))) }
function randomB64(bytes: number): string { return toB64(crypto.getRandomValues(new Uint8Array(bytes))) }

/** 作者签名规范串：q | createdAt(ms) | sha256(text) | 各媒体 blobQ:size 拼接。 */
export async function circleCanonical(p: Pick<CirclePost, 'q' | 'createdAt' | 'text' | 'media'>): Promise<string> {
  const textHash = await sha256Hex(p.text || '')
  const mediaHash = (p.media || []).map(m => `${m.blobQ}:${m.size}`).join(',')
  return [p.q, String(p.createdAt), textHash, mediaHash].join('|')
}

/** 构造 1018 CIRCLE_POST 索引事件（kind 用权威常量，tag 走 events.ts 构造器）。 */
export async function buildCircleIndexEvent(edSeedHex: string, edPubHex: string, meta: CircleIndex): Promise<WireEvent> {
  return buildSignedEvent(edSeedHex, edPubHex, EVENT_KIND.CIRCLE_POST,
    circlePostTags(meta.q, meta.author, meta.k, Math.floor(meta.createdAt / 1000)), JSON.stringify(meta))
}

/** 把 RS(5,8) 得到的密文片封装成 1019 CIRCLE_CHUNK 事件。 */
export async function buildCircleChunkEvents(edSeedHex: string, edPubHex: string, p: {
  q: string; author: string; shards: Uint8Array[]; k: number; n: number; expireAtSec: number
}): Promise<WireEvent[]> {
  const out: WireEvent[] = []
  for (let i = 0; i < p.shards.length; i++) {
    const content = toB64(p.shards[i])
    const hash16 = (await sha256Hex(content)).slice(0, 16)
    const tags = circleChunkTags({
      q: p.q, author: p.author, index: i, total: p.n, k: p.k,
      hash16, expireAtSec: p.expireAtSec, role: 'author'
    })
    out.push(await buildSignedEvent(edSeedHex, edPubHex, EVENT_KIND.CIRCLE_CHUNK, tags, content))
  }
  return out
}

/** 与 chat.ts::publishForAck 同一模式：OK true 才算 delivered，未确认绝不谎报成功。 */
async function publishForAck(ev: WireEvent, timeoutMs = 1000): Promise<AckResult> {
  const ack = await relay.publishWithAck(ev, timeoutMs)
  if (ack.status === 'failed' && ack.message === 'no relay online' && relay.publish(ev)) {
    return { id: ev.id, status: 'unconfirmed', message: 'published without OK' }
  }
  return ack
}

// ---------- 本机缓存（kv；不升级 DB schema，不进身份码） ----------

export async function readLocalPosts(): Promise<CirclePost[]> {
  const all = (await getKV<CirclePost[]>(POSTS_KEY)) || []
  return all.filter(p => p && typeof p.q === 'string')
    .sort((a, b) => b.createdAt - a.createdAt || a.q.localeCompare(b.q))
}

async function saveLocalPost(post: CirclePost): Promise<void> {
  const all = await readLocalPosts()
  const i = all.findIndex(p => p.q === post.q)
  if (i >= 0) {
    // #§四-14：本机已发 1022 墓碑的动态，不能被 relay 重新拼回的副本冲掉 deleted 标记（否则刷新/重挂载会复活已删帖）
    const old = all[i]
    if (old.deleted && (post.rev || 0) <= (old.rev || 0)) post = { ...post, deleted: true, rev: old.rev }
    all[i] = post
  } else all.unshift(post)
  await setKV(POSTS_KEY, all.slice(0, 200)) // 03 §7.8 本地缓存上限 200 条动态
}

async function saveLocalChunks(chunks: CircleChunk[]): Promise<void> {
  const all = await getKV<CircleChunk[]>(CHUNKS_KEY) || []
  const byKey = new Map(all.map(c => [`${c.q}:${c.i}`, c] as const))
  for (const c of chunks) byKey.set(`${c.q}:${c.i}`, c)
  await setKV(CHUNKS_KEY, Array.from(byKey.values()).slice(-2000))
}

async function savePostKey(q: string, postKey: string): Promise<void> {
  const map = await getKV<Record<string, string>>(KEYS_KEY) || {}
  map[q] = postKey
  await setKV(KEYS_KEY, map)
}

/** 本机 postKey（评论/点赞加密用）。只存本机，绝不上中继。 */
export async function localPostKey(q: string): Promise<string | undefined> {
  return (await getKV<Record<string, string>>(KEYS_KEY) || {})[q]
}

/** 列表/详情点击大图：本机快照优先，未命中时用正文里的 key（或本机 postKey）从 q 下载原图。 */
export async function resolveCircleImage(media: CircleMedia, postQ?: string, ttlMs = 2200): Promise<string | undefined> {
  if (!media || !media.blobQ) return undefined
  const key = media.key || (postQ ? await localPostKey(postQ) : '')
  if (!key) return undefined
  return getCircleImageByQ(media.blobQ, key, { ttlMs })
}

/** 发布失败回滚：只移除本次 q 新建的本机动态/钥匙/分片/索引，不碰任何已有帖子。 */
async function rollbackLocalPost(q: string, mediaQs: string[] = []): Promise<void> {
  try { await rollbackCircleMedia(mediaQs) } catch { /* 回滚尽力而为 */ }
  try {
    const posts = (await getKV<CirclePost[]>(POSTS_KEY)) || []
    await setKV(POSTS_KEY, posts.filter(p => p.q !== q))
  } catch { /* 回滚尽力而为 */ }
  try {
    const keys = (await getKV<Record<string, string>>(KEYS_KEY)) || {}
    if (Object.prototype.hasOwnProperty.call(keys, q)) {
      delete keys[q]
      await setKV(KEYS_KEY, keys)
    }
  } catch { /* 回滚尽力而为 */ }
  try {
    const chunks = (await getKV<CircleChunk[]>(CHUNKS_KEY)) || []
    await setKV(CHUNKS_KEY, chunks.filter(c => c.q !== q))
  } catch { /* 回滚尽力而为 */ }
  try { await delKV(`${INDEX_KEY}:${q}`) } catch { /* 回滚尽力而为 */ }
}

// ---------- 写：发帖（1018 + 8×1019） ----------

export interface PublishCircleInput {
  text: string
  media?: CircleMedia[]
  /** blobQ -> 压缩原图 dataUrl；只在本机与加密分片中流转，不进索引明文 */
  originals?: Record<string, string>
  location?: { lat: number; lng: number; name: string }
  visibility?: CircleVisibility
  visibleTo?: string[]
  remindTo?: string[]
}

export interface PublishCircleResult {
  q: string
  post: CirclePost
  indexEvent: WireEvent
  chunkEvents: WireEvent[]
  mediaEvents?: WireEvent[]
  ack: AckResult
  chunksPublished: number
  mediaChunksPublished?: number
}

/**
 * 发一条圈子动态：先本机落库（即时回显 + 本机供应），再发布 1018 索引（等 OK），
 * 最后广播 8 片 1019 密文碎片。正文/信封/钥匙全部加密后才交给 relay。
 */
export async function publishCirclePost(input: PublishCircleInput): Promise<PublishCircleResult> {
  const id = await getIdentity()
  if (!id) throw new Error('no identity')
  const text = (input.text || '').slice(0, 2000)
  if (!text && !(input.media && input.media.length)) throw new Error('empty circle post')
  const visibility: CircleVisibility = input.visibility || 'contacts'
  const visibleTo = Array.isArray(input.visibleTo) ? input.visibleTo.filter(x => typeof x === 'string').slice(0, 100) : []
  const remindTo = Array.isArray(input.remindTo) ? input.remindTo.filter(x => typeof x === 'string').slice(0, 100) : []

  const q = randomHex(16)                 // 16B 随机取件暗号，不含任何内容
  const createdAt = Date.now()
  const postKey = randomB64(32)           // 每条动态独立 32B 内容钥
  const ts = Date.now()
  const sig = await sign(id.edSeedHex, await circleCanonical({ q, createdAt, text, media: input.media }))
  const post: CirclePost = {
    q, author: id.edPubHex, createdAt, text, visibility, sig, rev: ts, cachedFrom: 'self'
  }
  // 字段白名单：不从 input 展开，译文/永不翻译字段不可能混进协议载荷
  if (input.media && input.media.length) post.media = input.media.map(m => ({
    kind: m.kind, mime: m.mime, size: m.size, w: m.w, h: m.h, blobQ: m.blobQ, key: '', thumb: m.thumb
  }))
  if (input.location) post.location = { lat: input.location.lat, lng: input.location.lng, name: input.location.name }
  if (visibility === 'selected') post.visibleTo = visibleTo
  if (remindTo.length && visibility !== 'onlyMe') post.remindTo = remindTo
  // postKey 生成后回填到媒体元数据：只在加密正文内，供朋友端解密原图分片。
  if (post.media) for (const m of post.media) m.key = postKey

  // 钥匙只给通讯录 + 自己所有设备：逐人用其 X25519 公钥封一份（密文，中继不可读）
  const contacts = await listContacts()
  const recipients = new Set<string>([id.xPubHex])
  for (const c of contacts) {
    if (!c.pubkey || !c.profile?.xpub) continue
    if (visibility === 'contacts') recipients.add(c.profile.xpub)
    else if (visibility === 'selected' && (visibleTo.includes(c.pubkey) || remindTo.includes(c.pubkey))) recipients.add(c.profile.xpub)
  }
  const env: string[] = []
  for (const xpub of recipients) env.push(await encryptFor(xpub, JSON.stringify({ postKey, postQ: q } as PostKeyEnvelope)))

  // 正文 AES-GCM(postKey) → 字节块 → RS(5,8) 切片；relay 全程只见密文
  const blobText = await encryptSym(postKey, JSON.stringify(post))
  const blob = new TextEncoder().encode(blobText)
  if (blob.byteLength > POST_PLAINTEXT_MAX_BYTES) throw new Error('圈子正文超过 160 KiB，请压缩图片或拆成多条')

  const meta: CircleIndex = {
    q, author: id.edPubHex, createdAt, size: blob.byteLength,
    k: ERASURE_K, n: ERASURE_N, mediaCount: (post.media || []).length, hasLocation: !!post.location, env
  }
  const shards = encodeShards(blob)
  const indexEvent = await buildCircleIndexEvent(id.edSeedHex, id.edPubHex, meta)
  const expireAtSec = Math.floor((Date.now() + CIRCLE_TTL_MS) / 1000)
  const chunkEvents = await buildCircleChunkEvents(id.edSeedHex, id.edPubHex, {
    q, author: id.edPubHex, shards, k: ERASURE_K, n: ERASURE_N, expireAtSec
  })
  // 原图分片：作者本机先落 q 对应的原图+分片，再随 relay 发布；朋友端按 q 取。
  const mediaEvents: WireEvent[] = []
  const mediaQs: string[] = []
  for (const m of post.media || []) {
    const original = input.originals?.[m.blobQ]
    if (!m.blobQ || !original) continue
    try {
      const built = await buildCircleMediaEvents(id.edSeedHex, id.edPubHex, m.blobQ, id.edPubHex, original, postKey, expireAtSec)
      mediaEvents.push(...built.events)
      mediaQs.push(m.blobQ)
    } catch { /* 单张图片分片失败不影响正文发布，列表仍有缩略图 */ }
  }

  // 本地先落：即时回显；碎片与钥匙只在本机，转发时再取用。
  await saveLocalPost(post)
  await savePostKey(q, postKey)
  await saveLocalChunks(chunkEvents.map((ev, i) => ({
    q, i, n: ERASURE_N, k: ERASURE_K, data: ev.content,
    h: firstTag(ev.tags, TAGS.hash) || '', ttl: Date.now() + CIRCLE_TTL_MS, holder: id.edPubHex
  })))
  await setKV(`${INDEX_KEY}:${q}`, meta)

  let ack: AckResult
  try {
    ack = await publishForAck(indexEvent)
  } catch (e) {
    await rollbackLocalPost(q, mediaQs)
    throw e
  }
  if (ack.status === 'failed') {
    // 中继明确失败：回滚本机落库，不广播分片，不让失败帖留在 feed 里冒充已发布
    await rollbackLocalPost(q, mediaQs)
    return { q, post, indexEvent, chunkEvents, mediaEvents, ack, chunksPublished: 0, mediaChunksPublished: 0 }
  }
  let chunksPublished = 0
  for (const ev of chunkEvents) if (relay.publish(ev)) chunksPublished++
  let mediaChunksPublished = 0
  for (const ev of mediaEvents) if (relay.publish(ev)) mediaChunksPublished++
  return { q, post, indexEvent, chunkEvents, mediaEvents, ack, chunksPublished, mediaChunksPublished }
}

// ---------- 读：relay 聚合 + 本机缓存 ----------

function parseIndex(content: string): CircleIndex | null {
  try {
    const m = JSON.parse(content) as CircleIndex
    if (!m || typeof m.q !== 'string' || typeof m.author !== 'string' ||
        typeof m.createdAt !== 'number' || typeof m.size !== 'number' ||
        m.k !== ERASURE_K || m.n !== ERASURE_N || !Array.isArray(m.env)) return null
    // 索引字段白名单：出现译文类字段一律拒收（只增不改铁律）
    if (CIRCLE_FORBIDDEN_FIELDS.some(f => Object.prototype.hasOwnProperty.call(m, f))) return null
    return m
  } catch { return null }
}

/** 允许进入 feed 的作者：通讯录 ∪ 自己（03 §7.1 只显示通讯录里的人）。 */
async function allowedAuthors(): Promise<Set<string>> {
  const id = await getIdentity()
  const set = new Set<string>()
  if (id) set.add(id.edPubHex)
  for (const c of await listContacts()) set.add(c.pubkey)
  return set
}

/** 拆一张索引：#q 收 1019，校验 h，任意 5 片还原 → 解信封 → 解正文 → 验签。 */
async function assemblePost(meta: CircleIndex, xSeedHex: string, allowed: Set<string>, ttlMs: number): Promise<CirclePost | null> {
  if (!allowed.has(meta.author)) return null
  const candidates: Array<{ content: string; h: string; i: number }> = []
  await new Promise<void>(resolve => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let off = () => {}
    const finish = () => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      try { off() } catch { /* ignore */ }
      resolve()
    }
    off = relay.queryOnce([{ kinds: [EVENT_KIND.CIRCLE_CHUNK], '#q': [meta.q] }], `circle-chunks-${meta.q}`, ev => {
      if (ev.kind !== EVENT_KIND.CIRCLE_CHUNK) return
      const h = firstTag(ev.tags, TAGS.hash)
      const s = parseShardTag(firstTag(ev.tags, TAGS.shard))
      if (!h || !s || s.total !== meta.n || s.index >= meta.n) return
      if (!candidates.some(c => c.i === s.index)) candidates.push({ content: ev.content, h, i: s.index })
      if (candidates.length >= meta.k) finish() // 收够 k 片立刻解密，不再干等整段 TTL
    }, ttlMs)
    timer = setTimeout(finish, ttlMs)
  })

  const shards: Array<Uint8Array | undefined> = new Array(meta.n)
  const verified: Array<{ content: string; h: string; i: number }> = []
  for (const c of candidates) {
    if ((await sha256Hex(c.content)).slice(0, 16) !== c.h) continue  // 内容指纹不符 → 中继篡改/损坏
    const bytes = Uint8Array.from(atob(c.content), ch => ch.charCodeAt(0))
    if (bytes.byteLength > SHARD_MAX_BYTES) continue
    if (!shards[c.i]) { shards[c.i] = bytes; verified.push(c) }
  }
  if (shards.filter(Boolean).length < meta.k) return null
  let blob: Uint8Array
  try { blob = decodeShards(shards, meta.k, meta.n, meta.size) } catch { return null }

  // 信封密文在索引里，逐个尝试用自己的 X25519 私钥解；不是给我的就跳过
  let postKey = ''
  for (const env of meta.env) {
    try {
      const e = JSON.parse(await decryptFrom(xSeedHex, env)) as PostKeyEnvelope
      if (e.postQ === meta.q && typeof e.postKey === 'string') { postKey = e.postKey; break }
    } catch { /* 别人的信封解不开，正常 */ }
  }
  if (!postKey) return null
  let post: CirclePost
  try { post = JSON.parse(await decryptSym(postKey, new TextDecoder().decode(blob))) as CirclePost } catch { return null }
  if (!post || post.q !== meta.q || post.author !== meta.author || typeof post.text !== 'string') return null
  if (CIRCLE_FORBIDDEN_FIELDS.some(f => Object.prototype.hasOwnProperty.call(post, f))) return null
  if (post.visibility !== 'contacts' && post.visibility !== 'onlyMe' && post.visibility !== 'selected') post.visibility = 'contacts'
  if (!(await verify(post.author, post.sig, await circleCanonical(post)))) return null
  await savePostKey(post.q, postKey)
  // 朋友动态的密文分片也缓存到本机：本设备成为分发点，下次可继续供应。
  try {
    await saveLocalChunks(verified.map(c => ({
      q: meta.q, i: c.i, n: meta.n, k: meta.k, data: c.content, h: c.h,
      ttl: Date.now() + CIRCLE_TTL_MS, holder: meta.author
    })))
  } catch { /* 分片缓存失败不影响阅读 */ }
  return { ...post, cachedFrom: 'relay' }
}

/**
 * 从 relay 拉通讯录作者近 7 天的 1018 索引，逐条取碎片拼回、解密、验签后写入本机缓存。
 * 无在线中继 / 不足 5 片 → 返回已缓存内容，不谎报成功、不把密文当正文显示。
 */
export async function fetchCirclePosts(opts: { ttlMs?: number; sinceSec?: number } = {}): Promise<CirclePost[]> {
  const id = await getIdentity()
  if (!id) return []
  const allowed = await allowedAuthors()
  const ttl = opts.ttlMs ?? 1000
  const since = opts.sinceSec ?? Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60
  const indexes = new Map<string, CircleIndex>()
  const off = relay.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_POST], authors: Array.from(allowed), since }],
    'circle-index', ev => {
      if (ev.kind !== EVENT_KIND.CIRCLE_POST) return
      const meta = parseIndex(ev.content)
      if (!meta || meta.author !== ev.pub || !allowed.has(ev.pub) || meta.q.length !== 32) return
      indexes.set(meta.q, meta)
    }, ttl)
  await new Promise(r => setTimeout(r, ttl))
  off()

  const out: CirclePost[] = []
  // 并行拼装：多帖不再串行各等一个 TTL；单帖损坏只影响自己。
  await Promise.all(Array.from(indexes.values()).map(async meta => {
    try {
      await setKV(`${INDEX_KEY}:${meta.q}`, meta)
      const post = await assemblePost(meta, id.xSeedHex, allowed, ttl)
      if (post) { await saveLocalPost(post); out.push(post) }
    } catch { /* 单条损坏不影响其他动态 */ }
  }))
  return out
}

/** 列表页聚合入口：本机即时缓存 + relay 真实动态，按 q 去重、createdAt 降序。 */
export async function loadCirclePosts(): Promise<CirclePost[]> {
  const local = await readLocalPosts()
  const remote = await fetchCirclePosts()
  const byQ = new Map(local.map(p => [p.q, p] as const))
  for (const p of remote) if (!byQ.has(p.q)) byQ.set(p.q, p)
  return Array.from(byQ.values())
    .filter(p => !p.deleted)
    .sort((a, b) => b.createdAt - a.createdAt || a.q.localeCompare(b.q))
}

export interface CircleCommentItem { id: string; from: string; text: string; ts: number }
export interface CircleInteraction { likes: string[]; comments: CircleCommentItem[]; deleted?: boolean; rev?: number }

/**
 * 朋友端互动回显：一次拉取一组动态的 1021 点赞 / 1020 评论 / 1022 墓碑。
 * 评论用本机 postKey 解密（解不开=不是发给我的）；墓碑必须由动态作者本人签名。
 */
export async function fetchCircleInteractions(posts: CirclePost[], opts: { ttlMs?: number } = {}): Promise<Map<string, CircleInteraction>> {
  const out = new Map<string, CircleInteraction>()
  const targets = posts.filter(p => p && typeof p.q === 'string' && p.q.length === 32)
  if (!targets.length) return out
  const byQ = new Map(targets.map(p => [p.q, p] as const))
  const ttl = opts.ttlMs ?? 800
  const raw: WireEvent[] = []
  const off = relay.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_LIKE, EVENT_KIND.CIRCLE_COMMENT, EVENT_KIND.CIRCLE_TOMBSTONE], '#q': Array.from(byQ.keys()) }],
    'circle-interactions', ev => { if (ev && typeof ev.content === 'string') raw.push(ev) }, ttl)
  await new Promise(r => setTimeout(r, ttl))
  off()
  const likeMap = new Map<string, Map<string, { act: string; ts: number }>>()
  const commentMap = new Map<string, CircleCommentItem[]>()
  for (const ev of raw) {
    const q = firstTag(ev.tags, TAGS.query)
    const target = q ? byQ.get(q) : undefined
    if (!q || !target) continue
    try {
      if (ev.kind === EVENT_KIND.CIRCLE_LIKE) {
        const body = JSON.parse(ev.content) as { q?: string; act?: string; ts?: number }
        if (body.q !== q || (body.act !== 'like' && body.act !== 'unlike')) continue
        const m = likeMap.get(q) || new Map<string, { act: string; ts: number }>()
        const ts = Number(body.ts) || 0
        const old = m.get(ev.pub)
        if (!old || ts >= old.ts) m.set(ev.pub, { act: body.act, ts })
        likeMap.set(q, m)
      } else if (ev.kind === EVENT_KIND.CIRCLE_TOMBSTONE) {
        const body = JSON.parse(ev.content) as { q?: string; rev?: number }
        if (body.q !== q || ev.pub !== target.author) continue
        const rev = Number(body.rev) || 0
        const cur: CircleInteraction = out.get(q) || { likes: [], comments: [] }
        if (!cur.deleted || rev >= (cur.rev || 0)) { cur.deleted = true; cur.rev = rev }
        out.set(q, cur)
      } else if (ev.kind === EVENT_KIND.CIRCLE_COMMENT) {
        const key = await localPostKey(q)
        if (!key) continue
        const p = JSON.parse(await decryptSym(key, ev.content)) as { id?: string; q?: string; text?: string; ts?: number }
        if (p.q !== q || typeof p.text !== 'string' || !p.text.trim()) continue
        const list = commentMap.get(q) || []
        const cid = String(p.id || ev.id)
        if (list.some(c => c.id === cid)) continue
        list.push({ id: cid, from: ev.pub, text: p.text.slice(0, 500), ts: Number(p.ts) || (Number(ev.created_at) || 0) * 1000 })
        commentMap.set(q, list)
      }
    } catch { /* 单条损坏/解不开忽略 */ }
  }
  for (const p of targets) {
    const cur: CircleInteraction = out.get(p.q) || { likes: [], comments: [] }
    const lm = likeMap.get(p.q)
    if (lm) cur.likes = Array.from(lm.entries()).filter(([, v]) => v.act === 'like').map(([pub]) => pub)
    const cs = commentMap.get(p.q)
    if (cs) cur.comments = cs.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
    out.set(p.q, cur)
  }
  return out
}

// ---------- 评论 / 点赞 / 删除（规格 1020 / 1021 / 1022） ----------

/** 1020 CIRCLE_COMMENT：postKey 加密，只有拿到动态的人能读。 */
export async function addCircleComment(q: string, text: string, replyTo?: string): Promise<WireEvent | null> {
  const id = await getIdentity()
  const post = (await readLocalPosts()).find(p => p.q === q)
  const postKey = (await localPostKey(q)) || (id ? undefined : undefined)
  if (!id || !post || !postKey) return null
  const ts = Date.now()
  const comment: CircleComment = {
    id: randomUuid(), q, from: id.edPubHex, text: text.slice(0, 500), ts,
    ...(replyTo ? { replyTo } : {}),
    sig: await sign(id.edSeedHex, [q, id.edPubHex, text, String(ts)].join('|'))
  }
  const content = await encryptSym(postKey, JSON.stringify({
    id: comment.id, q, from: comment.from, text: comment.text, ts: comment.ts, replyTo: comment.replyTo || null
  }))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_COMMENT,
    [[TAGS.query, q], [TAGS.version, '1']], content)
  relay.publish(ev)
  return ev
}

/** 1021 CIRCLE_LIKE：明文 {q,act,ts}，只用于名单与计数（无隐私）。 */
export async function setCircleLike(q: string, act: 'like' | 'unlike'): Promise<WireEvent | null> {
  const id = await getIdentity()
  if (!id) return null
  const content = JSON.stringify({ q, act, ts: Date.now() })
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_LIKE,
    [[TAGS.query, q], [TAGS.version, '1']], content)
  relay.publish(ev)
  // 离线/无回环时也要记住自己的点赞：直接走一次本机接收，保证刷新后状态不丢。
  try { await receiveCircleEvent(ev) } catch { /* 本机落盘失败不阻断发布 */ }
  return ev
}

/** 1022 CIRCLE_TOMBSTONE：只删本机标记并请求别人删缓存；已扩散副本无法远程销毁。 */
export async function tombstoneCirclePost(q: string): Promise<WireEvent | null> {
  const id = await getIdentity()
  const post = (await readLocalPosts()).find(p => p.q === q)
  if (!id || !post || post.author !== id.edPubHex) return null
  const rev = Date.now()
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_TOMBSTONE,
    [[TAGS.query, q], [TAGS.version, '1']], JSON.stringify({ q, rev, ts: rev }))
  post.deleted = true; post.rev = rev
  await saveLocalPost(post)
  relay.publish(ev)
  return ev
}

/** 接收侧：索引/点赞/墓碑落 kv；评论密文需 postKey，收到时只缓存密文待本地解。 */
export async function receiveCircleEvent(ev: WireEvent): Promise<boolean> {
  const allowed = await allowedAuthors()
  if (!allowed.has(ev.pub) && ev.kind !== EVENT_KIND.CIRCLE_CHUNK) return false
  if (ev.kind === EVENT_KIND.CIRCLE_POST) {
    const meta = parseIndex(ev.content)
    if (!meta || meta.author !== ev.pub) return false
    await setKV(`${INDEX_KEY}:${meta.q}`, meta)
    return true
  }
  if (ev.kind === EVENT_KIND.CIRCLE_CHUNK) {
    try { return await cacheCircleMediaChunk(ev) } catch { return false }
  }
  const q = firstTag(ev.tags, TAGS.query)
  if (!q) return false
  if (ev.kind === EVENT_KIND.CIRCLE_LIKE) {
    const body = JSON.parse(ev.content) as CircleLike
    if (body.q !== q || !['like', 'unlike'].includes(body.act)) return false
    const list = await getKV<CircleLike[]>(LIKES_KEY) || []
    const i = list.findIndex(l => l.q === q && l.from === ev.pub)
    const row: CircleLike = { q, from: ev.pub, ts: body.ts || Date.now(), act: body.act, sig: '' }
    if (i >= 0) list[i] = row; else list.push(row)
    await setKV(LIKES_KEY, list.slice(-2000))
    return true
  }
  if (ev.kind === EVENT_KIND.CIRCLE_TOMBSTONE) {
    const body = JSON.parse(ev.content) as { q: string; rev: number }
    const post = (await readLocalPosts()).find(p => p.q === q)
    if (!post || post.author !== ev.pub || body.q !== q || (body.rev || 0) <= post.rev) return false
    post.deleted = true; post.rev = body.rev
    await saveLocalPost(post)
    return true
  }
  if (ev.kind === EVENT_KIND.CIRCLE_COMMENT) {
    const list = await getKV<WireEvent[]>(COMMENTS_KEY) || []
    list.push(ev)
    await setKV(COMMENTS_KEY, list.slice(-2000))
    return true
  }
  return false
}

// ---------- 视频号公开视频：明文评论（P1） ----------
// 只用于 public 视频：不依赖 postKey，内容明文可被任何拿到清单的人读取；
// 事件仍走 buildSignedEvent 签名，作者身份可验证。现有 1020 加密评论逻辑不受影响。

const PUBLIC_VIDEO_COMMENTS_KEY = 'video:comments:'

export interface PublicVideoComment {
  id: string
  q: string
  from: string
  text: string
  ts: number
  public: true
}

/** 给公开视频写一条明文评论：签名事件上中继 + 本机 KV 保留最近 200 条。 */
export async function addPublicVideoComment(q: string, text: string): Promise<WireEvent | null> {
  const id = await getIdentity()
  const body = String(text || '').trim().slice(0, 500)
  if (!id || !q || !body) return null
  const ts = Date.now()
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.CIRCLE_COMMENT,
    [[TAGS.query, q], [TAGS.version, '1']],
    JSON.stringify({ q, from: id.edPubHex, text: body, ts, public: true }))
  const row: PublicVideoComment = { id: ev.id, q, from: id.edPubHex, text: body, ts, public: true }
  const key = PUBLIC_VIDEO_COMMENTS_KEY + q
  const list = (await getKV<PublicVideoComment[]>(key)) || []
  const next = [...list.filter(c => c.id !== row.id), row]
    .sort((a, b) => a.ts - b.ts)
    .slice(-200)
  await setKV(key, next)
  relay.publish(ev)
  return ev
}

/** 读某条公开视频的明文评论，按时间倒序（最新在前）。 */
export async function listPublicVideoComments(q: string): Promise<PublicVideoComment[]> {
  if (!q) return []
  const list = (await getKV<PublicVideoComment[]>(PUBLIC_VIDEO_COMMENTS_KEY + q)) || []
  return [...list].sort((a, b) => b.ts - a.ts)
}
