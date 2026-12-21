// 视频裁剪 + 压缩工具（本地完成，不上传任何服务）。
// 用 <video> 逐帧画到 canvas，再用 MediaRecorder 录制片段；只保留选中的时间段，
// 输出体积按目标字节数反推码率，超限自动降一档码率/分辨率再压一次。
// 真机口径：限速由码率上限 + 目标体积同时约束；每帧进度可回调；失败/取消时释放全部媒体资源，
// 不把半成品当成发布结果（发布页保留原视频，可重试）。
export interface VideoMeta { durationSec: number; width: number; height: number }

export type VideoEditPhase = 'prepare' | 'encode' | 'verify'

export interface VideoEditOptions {
  startSec: number
  endSec: number
  targetBytes?: number
  maxEdge?: number
  /** 码率硬上限，默认 1.5Mbps；低端机可降到 800kbps。 */
  maxBitsPerSecond?: number
  /** 采集帧率，默认 24；低端机可降到 15。 */
  fps?: number
  onProgress?: (percent: number, phase?: VideoEditPhase) => void
  signal?: AbortSignal
}

export interface VideoEditPlan {
  startSec: number
  endSec: number
  durationSec: number
  targetBytes: number
  maxEdge: number
  bitrate: number
  fps: number
  passes: Array<{ edge: number; bitrate: number }>
}

const MIN_BITRATE = 280_000
const DEFAULT_MAX_BITRATE = 1_500_000
const DEFAULT_FPS = 24

export function clampVideoEditRange(startSec: number, endSec: number, durationSec: number): { startSec: number; endSec: number } {
  const total = Math.max(0, Number(durationSec) || 0)
  const rawStart = Number(startSec)
  const rawEnd = Number(endSec)
  const start = Math.max(0, Math.min(Number.isFinite(rawStart) ? rawStart : 0, Math.max(0, total - 0.1)))
  // 0 是合法输入（例如「从 0 到 0」），不能被 `|| total` 当成未提供。
  const requestedEnd = Number.isFinite(rawEnd) ? rawEnd : total
  const end = Math.max(start + 0.1, Math.min(requestedEnd, total || start + 0.1))
  return { startSec: start, endSec: end }
}

/** 纯函数：根据目标体积/时长/码率上限推导可复现的压缩计划。 */
export function planVideoEdit(opts: VideoEditOptions & { durationSec?: number }): VideoEditPlan {
  const durationSec = Math.max(0.1, Number(opts.durationSec) || Math.max(0.1, Number(opts.endSec) - Number(opts.startSec)))
  const range = clampVideoEditRange(opts.startSec, opts.endSec, durationSec)
  const targetBytes = Math.max(64 * 1024, Number(opts.targetBytes) || 15 * 1024 * 1024)
  const maxEdge = Math.max(240, Math.round(Number(opts.maxEdge) || 720))
  const cap = Math.max(MIN_BITRATE, Math.round(Number(opts.maxBitsPerSecond) || DEFAULT_MAX_BITRATE))
  const wanted = Math.floor((targetBytes * 8 / (range.endSec - range.startSec)) * 0.82)
  const bitrate = Math.max(MIN_BITRATE, Math.min(cap, wanted))
  const fps = Math.max(12, Math.min(30, Math.round(Number(opts.fps) || DEFAULT_FPS)))
  const passes = [{ edge: maxEdge, bitrate }]
  if (maxEdge > 480) passes.push({ edge: 480, bitrate: Math.max(MIN_BITRATE, Math.floor(bitrate * 0.62)) })
  return { ...range, durationSec: range.endSec - range.startSec, targetBytes, maxEdge, bitrate, fps, passes }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError')
}

function waitEvent(el: HTMLVideoElement, name: string, timeoutMs = 8000, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('已取消', 'AbortError')); return }
    let done = false
    const timer = setTimeout(() => finish(new Error('video-' + name + '-timeout')), timeoutMs)
    const onAbort = () => finish(new DOMException('已取消', 'AbortError'))
    const ok = () => finish(null)
    const bad = () => finish(new Error('video-' + name + '-failed'))
    function finish(err: Error | null) {
      if (done) return
      done = true
      clearTimeout(timer)
      el.removeEventListener(name, ok); el.removeEventListener('error', bad)
      signal?.removeEventListener('abort', onAbort)
      if (err) reject(err); else resolve()
    }
    el.addEventListener(name, ok, { once: true })
    el.addEventListener('error', bad, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
    if (name === 'loadedmetadata' && el.readyState >= 1) ok()
  })
}

export function readVideoMeta(file: Blob): Promise<VideoMeta> {
  return new Promise<VideoMeta>((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const el = document.createElement('video')
    el.preload = 'auto'; el.muted = true; el.playsInline = true
    el.onloadedmetadata = () => {
      const d = Number(el.duration)
      const meta = {
        durationSec: Number.isFinite(d) && d > 0 ? Math.round(d) : 0,
        width: el.videoWidth || 720,
        height: el.videoHeight || 1280
      }
      URL.revokeObjectURL(url)
      resolve(meta)
    }
    el.onerror = () => { URL.revokeObjectURL(url); reject(new Error('video-meta-failed')) }
    el.src = url
  })
}

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  const list = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
  for (const m of list) {
    try { if (MediaRecorder.isTypeSupported(m)) return m } catch { /* 旧浏览器忽略 */ }
  }
  return ''
}

async function recordPass(
  file: Blob,
  plan: VideoEditPlan,
  pass: { edge: number; bitrate: number },
  signal?: AbortSignal,
  onProgress?: (percent: number, phase?: VideoEditPhase) => void
): Promise<Blob> {
  throwIfAborted(signal)
  const mime = pickMime()
  if (!mime) throw new Error('当前浏览器不支持视频录制压缩，请换 Chrome/Edge 后重试')
  const url = URL.createObjectURL(file)
  const el = document.createElement('video')
  el.preload = 'auto'; el.muted = true; el.playsInline = true
  const canvas = document.createElement('canvas')
  let audioCtx: AudioContext | null = null
  let audioDest: MediaStreamAudioDestinationNode | null = null
  let stream: MediaStream | null = null
  let recorder: MediaRecorder | null = null
  let raf = 0
  let settled = false
  try {
    el.src = url
    await waitEvent(el, 'loadedmetadata', 8000, signal)
    throwIfAborted(signal)
    const scale = Math.min(1, pass.edge / Math.max(1, el.videoWidth, el.videoHeight))
    canvas.width = Math.max(2, Math.round(el.videoWidth * scale))
    canvas.height = Math.max(2, Math.round(el.videoHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas unavailable')
    el.currentTime = plan.startSec
    await waitEvent(el, 'seeked', 8000, signal)
    throwIfAborted(signal)
    stream = canvas.captureStream(plan.fps)
    try {
      audioCtx = new AudioContext()
      const src = audioCtx.createMediaElementSource(el)
      audioDest = audioCtx.createMediaStreamDestination()
      src.connect(audioDest)
      src.connect(audioCtx.destination)
      for (const t of audioDest.stream.getAudioTracks()) stream.addTrack(t)
    } catch { /* 无音频/浏览器不支持：只保留画面 */ }
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: pass.bitrate })
    const chunks: BlobPart[] = []
    recorder.ondataavailable = ev => { if (ev.data && ev.data.size) chunks.push(ev.data) }
    const done = new Promise<Blob>((resolve, reject) => {
      recorder!.onstop = () => {
        settled = true
        resolve(new Blob(chunks, { type: mime }))
      }
      recorder!.onerror = () => reject(new Error('video-record-failed'))
    })
    const onAbort = () => { try { if (recorder && recorder.state !== 'inactive') recorder.stop() } catch { /* 已停止 */ } }
    signal?.addEventListener('abort', onAbort, { once: true })
    let lastPct = -1
    const draw = () => {
      if (settled || signal?.aborted) return
      if (el.currentTime >= plan.endSec || el.ended) {
        if (recorder && recorder.state !== 'inactive') recorder.stop()
        return
      }
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
      const pct = Math.max(0, Math.min(99, Math.round(((el.currentTime - plan.startSec) / plan.durationSec) * 100)))
      if (pct !== lastPct) { lastPct = pct; onProgress?.(pct, 'encode') }
      raf = requestAnimationFrame(draw)
    }
    recorder.start(250)
    onProgress?.(0, 'encode')
    await el.play().catch(() => { /* Safari 自动播放被拦时仍可由用户手势触发 */ })
    throwIfAborted(signal)
    draw()
    const blob = await done
    throwIfAborted(signal)
    signal?.removeEventListener('abort', onAbort)
    return blob
  } finally {
    cancelAnimationFrame(raf)
    try { el.pause() } catch { /* noop */ }
    if (recorder && recorder.state !== 'inactive') { try { recorder.stop() } catch { /* noop */ } }
    if (stream) for (const t of stream.getTracks()) t.stop()
    if (audioCtx) void audioCtx.close().catch(() => {})
    URL.revokeObjectURL(url)
  }
}

/**
 * 裁剪并压缩：目标体积内返回；仍超限则降码率再压一次。
 * 第二次失败时若第一次结果未超过协议硬上限则回退到第一次结果（不丢用户素材）；
 * 取消/彻底失败由调用方回滚，不修改已选中的原视频。
 */
export async function trimCompressVideo(file: Blob, opts: VideoEditOptions): Promise<{ blob: Blob; durationSec: number; fallback?: 'first-pass' }> {
  const plan = planVideoEdit(opts)
  opts.onProgress?.(0, 'prepare')
  let first: Blob | null = null
  for (let i = 0; i < plan.passes.length; i++) {
    throwIfAborted(opts.signal)
    const pass = plan.passes[i]
    try {
      const blob = await recordPass(file, plan, pass, opts.signal, p => {
        if (i === 0) opts.onProgress?.(p, 'encode')
        else opts.onProgress?.(Math.round(p * 0.8), 'encode')
      })
      throwIfAborted(opts.signal)
      if (i === 0) first = blob
      if (blob.size <= plan.targetBytes) {
        opts.onProgress?.(100, 'verify')
        return { blob, durationSec: plan.durationSec }
      }
      if (i === plan.passes.length - 1) {
        // 最后一档仍超目标：只要没超过协议硬上限，就保留可用结果，交由发布页再提示。
        if (blob.size <= 15 * 1024 * 1024) {
          opts.onProgress?.(100, 'verify')
          return { blob, durationSec: plan.durationSec, fallback: 'first-pass' }
        }
        throw new Error('压缩后仍超过 15MB，请缩短时长或降低清晰度')
      }
    } catch (e) {
      if (opts.signal?.aborted) throw e
      if (i > 0 && first && first.size <= 15 * 1024 * 1024) {
        opts.onProgress?.(100, 'verify')
        return { blob: first, durationSec: plan.durationSec, fallback: 'first-pass' }
      }
      throw e
    }
  }
  throw new Error('video-edit-failed')
}