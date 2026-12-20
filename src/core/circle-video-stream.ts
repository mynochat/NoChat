// CIRCLE-28：圈子短视频流式取片/解密层（MSE 可消费）。
//
// 协议不变：kind 1024 清单 + kind 1025 分片。这里只负责按清单顺序取件、
// 校验密文 SHA256 前缀、用 postKey 解密并逐片产出明文 Uint8Array。
// 不碰 wire、事件号、路由或存储格式；iOS 等无 MSE 环境由上层直接回退全量 Blob。
import { relay } from './relay'
import {
  decryptFrom, decryptSym, fromB64, sha256Hex as cryptoSha256Hex, verify
} from './crypto'
import { getIdentity } from './db'
import { EVENT_KIND, TAGS, firstTag, type WireEvent } from './types'
import { parseShardTag } from './events'
import {
  circleVideoManifestCanonical, parseCircleVideoManifest, type CircleVideoManifest
} from './circle-video'

/** 调用方传入的流式源；mime 可留空，由清单里的真实 mime 决定 SourceBuffer 类型。 */
export interface CircleVideoStreamSource {
  q: string
  mime?: string
  durationSec?: number
  size?: number
}

export interface CircleVideoStreamProgress {
  q: string
  /** 已成功解密并交给播放器的片数（严格前缀，不跳片）。 */
  received: number
  total: number
  /** 已产出的明文字节累计；按清单总大小收敛，不按密文 base64 虚高。 */
  bytes: number
  /** 当前是第几次分片查询（从 1 开始）。 */
  attempt: number
}

export interface CircleVideoChunkInfo {
  index: number
  total: number
  mime: string
  durationSec: number
  size: number
  received: number
  bytes: number
}

export type CircleVideoStreamFailureReason =
  | 'manifest-missing'
  | 'manifest-invalid'
  | 'not-chunked'
  | 'no-identity'
  | 'no-post-key'
  | 'missing-chunks'
  | 'chunk-invalid'
  | 'decrypt-failed'
  | 'size-mismatch'
  | 'unsupported'
  | 'stream-error'
  | 'aborted'

export interface CircleVideoStreamResult {
  ok: boolean
  /** true = 调用方应改用现有全量 Blob 播放；用户取消时为 false。 */
  fallback: boolean
  canceled: boolean
  reason?: CircleVideoStreamFailureReason
  message?: string
  manifest?: CircleVideoManifest
  mime: string
  durationSec: number
  size: number
  caption: string
  received: number
  total: number
  bytes: number
  attempts: number
}

/** 可注入依赖：生产默认走 relay/真实 crypto，单测可完全离线替换。 */
export interface CircleVideoStreamDeps {
  queryOnce: (filters: unknown[], subId: string, onEvent: (ev: WireEvent) => void, ttlMs?: number) => () => void
  getIdentity: () => Promise<{ xSeedHex: string } | null>
  decryptFrom: (xSeedHex: string, content: string) => Promise<string>
  decryptSym: (keyB64: string, content: string) => Promise<string>
  verify: (pubHex: string, sigHex: string, data: string) => Promise<boolean>
  sha256Hex: (data: string | Uint8Array) => Promise<string>
}

export interface CircleVideoStreamRetryOptions {
  /** 分片查询总轮数（含首轮），默认 3。 */
  attempts?: number
  /** 缺片后等待多久再查，默认 350ms；后续按轮次线性增加。 */
  delayMs?: number
}

export interface CircleVideoStreamOptions {
  signal?: AbortSignal
  /** 已知 postKey 时可跳过信封解密；正常调用不传。 */
  postKey?: string
  manifestTtlMs?: number
  chunkTtlMs?: number
  retry?: CircleVideoStreamRetryOptions
  /** 清单验签通过、拿到 postKey 后调用；MSE 组件用它决定 SourceBuffer 的 codec。 */
  onManifest?: (manifest: CircleVideoManifest) => void | Promise<void>
  /** 严格按 index 0..total-1 顺序回调；回调可 async（SourceBuffer 追加需要背压）。 */
  onChunk?: (chunk: Uint8Array, info: CircleVideoChunkInfo) => void | Promise<void>
  onProgress?: (progress: CircleVideoStreamProgress) => void
  /** 失败回退信号（取消不触发）。上层可据此立即切全量播放。 */
  onFallback?: (reason: CircleVideoStreamFailureReason, message?: string) => void
  deps?: Partial<CircleVideoStreamDeps>
}

interface MediaSourceCtorLike {
  new (): MediaSource
  isTypeSupported?: (mime: string) => boolean
}

function getMseCtor(): MediaSourceCtorLike | null {
  const g = globalThis as unknown as {
    MediaSource?: MediaSourceCtorLike
    ManagedMediaSource?: MediaSourceCtorLike
  }
  const ctor = g.ManagedMediaSource || g.MediaSource
  return typeof ctor === 'function' ? ctor : null
}


/** 当前环境可用的 MediaSource 构造器（优先 ManagedMediaSource）；没有返回 null。 */
export function createMseMediaSource(): MediaSource | null {
  const ctor = getMseCtor()
  if (!ctor) return null
  try { return new ctor() } catch { return null }
}

function mp4Candidates(): string[] {
  return [
    'video/mp4; codecs="avc1.42E01E,mp4a.40.2"',
    'video/mp4; codecs="avc1.42E01E"',
    'video/mp4; codecs="av01.0.04M.08,mp4a.40.2"',
    'video/mp4'
  ]
}

function webmCandidates(): string[] {
  return [
    'video/webm; codecs="vp9,opus"',
    'video/webm; codecs="vp8,opus"',
    'video/webm; codecs="vp9"',
    'video/webm; codecs="vp8"',
    'video/webm'
  ]
}

/**
 * 某容器可尝试的 MSE MIME 列表。带 codecs 的原样优先；容器未知返回空，
 * 不猜格式（宁可回退全量播放，也不把不支持的内容硬塞给 SourceBuffer）。
 */
export function mseMimeCandidates(mime?: string): string[] {
  const raw = (mime || '').trim()
  const base = raw.toLowerCase()
  if (!base) return [...mp4Candidates(), ...webmCandidates()]
  if (base.includes('codecs=')) return [raw]
  if (base.startsWith('video/mp4')) return mp4Candidates()
  if (base.startsWith('video/webm')) return webmCandidates()
  return []
}

/** 选一个当前浏览器 MSE 声明支持的具体 MIME；没有则 null。 */
export function pickMseMime(mime?: string): string | null {
  const ctor = getMseCtor()
  if (!ctor || typeof ctor.isTypeSupported !== 'function') return null
  for (const candidate of mseMimeCandidates(mime)) {
    try {
      if (ctor.isTypeSupported(candidate)) return candidate
    } catch { /* 某些老实现会对怪字符串抛错 */ }
  }
  return null
}

/**
 * 是否可用 MSE 流式播放：必须存在 MediaSource/ManagedMediaSource，且当前容器/编解码
 * 至少有一个候选被 isTypeSupported 认可。iOS PWA 没有 MSE 时固定返回 false。
 */
export function canMseStream(mime?: string): boolean {
  return pickMseMime(mime) !== null
}

function resolveDeps(overrides?: Partial<CircleVideoStreamDeps>): CircleVideoStreamDeps {
  const base: CircleVideoStreamDeps = {
    queryOnce: (filters, subId, onEvent, ttlMs) =>
      relay.queryOnce(filters, subId, onEvent, ttlMs),
    getIdentity: async () => {
      const id = await getIdentity()
      return id ? { xSeedHex: id.xSeedHex } : null
    },
    decryptFrom,
    decryptSym,
    verify,
    sha256Hex: cryptoSha256Hex
  }
  return overrides ? { ...base, ...overrides } : base
}

class StreamAbortError extends Error {
  constructor() { super('aborted'); this.name = 'AbortError' }
}

function isAbortError(err: unknown): boolean {
  return err instanceof StreamAbortError || (err instanceof Error && err.name === 'AbortError')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new StreamAbortError()
}

/** 可取消等待；不会留下未清理的 abort 监听。 */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new StreamAbortError()); return }
    let timer: ReturnType<typeof setTimeout>
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(new StreamAbortError())
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err || 'unknown')
}

function baseResult(q: string, manifest?: CircleVideoManifest): CircleVideoStreamResult {
  return {
    ok: false,
    fallback: false,
    canceled: false,
    manifest,
    mime: manifest?.mime || '',
    durationSec: manifest?.durationSec || 0,
    size: manifest?.size || 0,
    caption: manifest?.caption || '',
    received: 0,
    total: manifest?.chunkCount || 0,
    bytes: 0,
    attempts: 0,
    reason: undefined,
    message: undefined
  }
}

function failure(
  q: string,
  reason: CircleVideoStreamFailureReason,
  message?: string,
  manifest?: CircleVideoManifest
): CircleVideoStreamResult {
  return { ...baseResult(q, manifest), fallback: true, reason, message }
}

async function fetchManifest(
  q: string,
  ttlMs: number,
  signal: AbortSignal | undefined,
  deps: CircleVideoStreamDeps
): Promise<CircleVideoManifest | null> {
  let found: CircleVideoManifest | null = null
  let settled = false
  let resolveDone: (() => void) | null = null
  const done = new Promise<void>(resolve => { resolveDone = resolve })
  const finish = () => {
    if (settled) return
    settled = true
    resolveDone?.()
  }

  const onEvent = (ev: WireEvent) => {
    if (settled || ev.kind !== EVENT_KIND.CIRCLE_VIDEO_MANIFEST) return
    const m = parseCircleVideoManifest(ev.content)
    if (!m || m.q !== q || m.author !== ev.pub) return
    void (async () => {
      try {
        const ok = await deps.verify(m.author, m.sig, circleVideoManifestCanonical(m))
        if (ok && !settled) {
          found = m
          finish()
        }
      } catch { /* 单条坏清单不影响后续候选 */ }
    })()
  }

  let off: (() => void) | null = null
  off = deps.queryOnce(
    [{ kinds: [EVENT_KIND.CIRCLE_VIDEO_MANIFEST], [TAGS.query]: [q] }],
    `circle-video-stream-manifest-${q.slice(0, 16)}`,
    onEvent,
    ttlMs
  )

  try {
    await Promise.race([abortableSleep(ttlMs, signal), done])
  } finally {
    try { off?.() } catch { /* 订阅已关也正常 */ }
  }
  throwIfAborted(signal)
  return found
}

async function resolvePostKey(
  m: CircleVideoManifest,
  preset: string | undefined,
  deps: CircleVideoStreamDeps
): Promise<string | null> {
  if (preset) return preset
  // 公开分片视频把 postKey 放在签名清单里；无需收件人身份或信封。
  if (m.visibility === 'public' && m.postKey) return m.postKey
  const id = await deps.getIdentity()
  if (!id) return null
  for (const env of m.env || []) {
    try {
      const raw = await deps.decryptFrom(id.xSeedHex, env)
      const parsed = JSON.parse(raw) as { postKey?: unknown; postQ?: unknown }
      if (parsed.postQ === m.q && typeof parsed.postKey === 'string' && parsed.postKey) {
        return parsed.postKey
      }
    } catch { /* 别人的信封解不开，继续找 */ }
  }
  return null
}

/**
 * 按 q 拉 1024 清单和 1025 分片，严格顺序解密输出。
 *
 * 缺片策略：每轮订阅结束后只重查缺片；已成功产出的片不重复回调、进度不重置。
 * 失败策略：返回 fallback=true 而不是抛异常（用户取消除外），调用方切现有 Blob 播放。
 */
export async function streamCircleVideo(
  q: string,
  opts: CircleVideoStreamOptions = {}
): Promise<CircleVideoStreamResult> {
  const deps = resolveDeps(opts.deps)
  const signal = opts.signal
  const retryAttempts = Math.max(1, Math.min(6, Math.floor(opts.retry?.attempts ?? 3)))
  const retryDelay = Math.max(0, Math.floor(opts.retry?.delayMs ?? 350))
  const manifestTtl = Math.max(50, Math.floor(opts.manifestTtlMs ?? 1800))
  const chunkTtl = Math.max(50, Math.floor(opts.chunkTtlMs ?? 1800))

  if (!q) return failure('', 'manifest-missing', 'missing q')

  try {
    throwIfAborted(signal)
    const manifest = await fetchManifest(q, manifestTtl, signal, deps)
    if (!manifest) return failure(q, 'manifest-missing', 'manifest not found or signature invalid')
    if (manifest.source || manifest.chunkCount <= 0) {
      return failure(q, 'not-chunked', 'manifest is not chunked video', manifest)
    }

    const postKey = await resolvePostKey(manifest, opts.postKey, deps)
    if (!postKey) return failure(q, 'no-post-key', 'no decryptable postKey envelope', manifest)

    let caption = manifest.visibility === 'public' ? (manifest.caption || '') : ''
    if (manifest.visibility !== 'public') {
      try { caption = await deps.decryptSym(postKey, manifest.captionCipher) } catch { /* 老数据可能没文案 */ }
    }

    throwIfAborted(signal)
    await opts.onManifest?.(manifest)
    throwIfAborted(signal)

    const total = manifest.chunkCount
    opts.onProgress?.({ q, received: 0, total, bytes: 0, attempt: 0 })

    const pending = new Map<number, string>()
    let nextEmit = 0
    let bytes = 0
    let attempts = 0
    let pumpError: unknown = null
    let pumping: Promise<void> | null = null
    let resolveDone: (() => void) | null = null
    const done = new Promise<void>(resolve => { resolveDone = resolve })
    const failedIndex = new Map<number, 'chunk-invalid' | 'decrypt-failed'>()

    const pump = (): Promise<void> => {
      if (pumping) return pumping
      pumping = (async () => {
        for (;;) {
          throwIfAborted(signal)
          if (nextEmit >= total) return
          const cipher = pending.get(nextEmit)
          if (cipher === undefined) return
          pending.delete(nextEmit)

          const index = nextEmit
          const hash = await deps.sha256Hex(cipher)
          throwIfAborted(signal)
          if (!hash || hash.slice(0, 16) !== manifest.chunkHashes[index]) {
            failedIndex.set(index, 'chunk-invalid')
            return
          }

          let plain: Uint8Array
          try {
            const b64 = await deps.decryptSym(postKey, cipher)
            plain = fromB64(b64)
          } catch {
            failedIndex.set(index, 'decrypt-failed')
            return
          }
          throwIfAborted(signal)
          if (!plain || plain.length <= 0) {
            failedIndex.set(index, 'decrypt-failed')
            return
          }

          const received = index + 1
          const nextBytes = bytes + plain.length
          await opts.onChunk?.(plain, {
            index, total, mime: manifest.mime, durationSec: manifest.durationSec,
            size: manifest.size, received, bytes: nextBytes
          })
          throwIfAborted(signal)
          failedIndex.delete(index)
          nextEmit = index + 1
          bytes = nextBytes
          opts.onProgress?.({ q, received, total, bytes, attempt: attempts })
          if (nextEmit >= total) return
        }
      })().catch(err => {
        pumpError = err
      }).finally(() => { pumping = null })
      return pumping
    }

    const kick = () => {
      void pump().then(() => {
        if (pumpError) {
          resolveDone?.()
          return
        }
        if (nextEmit >= total) resolveDone?.()
      })
    }

    for (let attempt = 1; attempt <= retryAttempts; attempt++) {
      attempts = attempt
      throwIfAborted(signal)
      let off: (() => void) | null = null

      try {
        off = deps.queryOnce(
          [{ kinds: [EVENT_KIND.CIRCLE_VIDEO_CHUNK], [TAGS.query]: [q], authors: [manifest.author] }],
          `circle-video-stream-chunks-${q.slice(0, 12)}-${attempt}`,
          (ev: WireEvent) => {
            if (ev.kind !== EVENT_KIND.CIRCLE_VIDEO_CHUNK || ev.pub !== manifest.author) return
            const shard = parseShardTag(firstTag(ev.tags, TAGS.shard))
            if (!shard || shard.total !== total || shard.index < 0 || shard.index >= total) return
            const h = firstTag(ev.tags, TAGS.hash)
            if (h && h !== manifest.chunkHashes[shard.index]) return
            if (shard.index < nextEmit || pending.has(shard.index)) return
            pending.set(shard.index, ev.content)
            kick()
          },
          chunkTtl
        )

        await Promise.race([
          abortableSleep(chunkTtl, signal),
          done
        ])
      } finally {
        try { off?.() } catch { /* 已关闭 */ }
      }

      await pump()
      if (pumpError) throw pumpError
      throwIfAborted(signal)
      if (nextEmit >= total) break
      if (attempt < retryAttempts) {
        await abortableSleep(retryDelay * attempt, signal)
      }
    }

    if (nextEmit < total) {
      let reason: CircleVideoStreamFailureReason = 'missing-chunks'
      for (let i = nextEmit; i < total; i++) {
        const f = failedIndex.get(i)
        if (f === 'decrypt-failed') { reason = 'decrypt-failed'; break }
        if (f === 'chunk-invalid') reason = 'chunk-invalid'
      }
      const partial = {
        ...baseResult(q, manifest), received: nextEmit, bytes, attempts, caption
      }
      const msg = reason === 'decrypt-failed'
        ? 'chunk decryption failed'
        : reason === 'chunk-invalid'
          ? 'chunk hash mismatch'
          : `${total - nextEmit} chunk(s) missing`
      opts.onFallback?.(reason, msg)
      return { ...partial, fallback: true, reason, message: msg }
    }

    if (bytes !== manifest.size) {
      const reason: CircleVideoStreamFailureReason = 'size-mismatch'
      const msg = `decrypted ${bytes} bytes, manifest says ${manifest.size}`
      opts.onFallback?.(reason, msg)
      return {
        ...baseResult(q, manifest), received: nextEmit, bytes, attempts, caption,
        fallback: true, reason, message: msg
      }
    }

    throwIfAborted(signal)
    return {
      ...baseResult(q, manifest), ok: true, received: nextEmit, bytes, attempts, caption
    }
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      return {
        ...baseResult(q), canceled: true, fallback: false, reason: 'aborted', message: 'aborted'
      }
    }
    const reason: CircleVideoStreamFailureReason = 'stream-error'
    const msg = errorMessage(err)
    opts.onFallback?.(reason, msg)
    return failure(q, reason, msg)
  }
}




