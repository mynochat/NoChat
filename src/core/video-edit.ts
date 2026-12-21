// 视频裁剪 + 压缩工具（本地完成，不上传任何服务）。
// 用 <video> 逐帧画到 canvas，再用 MediaRecorder 录制片段；只保留选中的时间段，
// 输出体积按目标字节数反推码率，超限自动降一档码率/分辨率再压一次。
export interface VideoMeta { durationSec: number; width: number; height: number }

export interface VideoEditOptions {
  startSec: number
  endSec: number
  targetBytes?: number
  maxEdge?: number
  onProgress?: (percent: number) => void
}

function waitEvent(el: HTMLVideoElement, name: string, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => finish(new Error('video-' + name + '-timeout')), timeoutMs)
    const ok = () => finish(null)
    const bad = () => finish(new Error('video-' + name + '-failed'))
    function finish(err: Error | null) {
      if (done) return
      done = true
      clearTimeout(timer)
      el.removeEventListener(name, ok); el.removeEventListener('error', bad)
      if (err) reject(err); else resolve()
    }
    el.addEventListener(name, ok, { once: true })
    el.addEventListener('error', bad, { once: true })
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

async function recordPass(file: Blob, opts: VideoEditOptions, maxEdge: number, bitrate: number): Promise<Blob> {
  const mime = pickMime()
  if (!mime) throw new Error('当前浏览器不支持视频录制压缩，请换 Chrome/Edge 后重试')
  const url = URL.createObjectURL(file)
  const el = document.createElement('video')
  el.preload = 'auto'; el.muted = true; el.playsInline = true
  const canvas = document.createElement('canvas')
  let audioCtx: AudioContext | null = null
  let audioDest: MediaStreamAudioDestinationNode | null = null
  try {
    el.src = url
    await waitEvent(el, 'loadedmetadata')
    const scale = Math.min(1, maxEdge / Math.max(1, el.videoWidth, el.videoHeight))
    canvas.width = Math.max(2, Math.round(el.videoWidth * scale))
    canvas.height = Math.max(2, Math.round(el.videoHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas unavailable')
    const start = Math.max(0, Math.min(opts.startSec, opts.endSec - 0.1))
    const end = Math.max(start + 0.1, opts.endSec)
    el.currentTime = start
    await waitEvent(el, 'seeked')
    const stream = canvas.captureStream(24)
    try {
      audioCtx = new AudioContext()
      const src = audioCtx.createMediaElementSource(el)
      audioDest = audioCtx.createMediaStreamDestination()
      src.connect(audioDest)
      src.connect(audioCtx.destination)
      for (const t of audioDest.stream.getAudioTracks()) stream.addTrack(t)
    } catch { /* 无音频/浏览器不支持：只保留画面 */ }
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate })
    const chunks: BlobPart[] = []
    recorder.ondataavailable = ev => { if (ev.data && ev.data.size) chunks.push(ev.data) }
    const done = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mime }))
      recorder.onerror = () => reject(new Error('video-record-failed'))
    })
    let raf = 0
    const draw = () => {
      if (el.currentTime >= end || el.ended) { recorder.stop(); return }
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
      const pct = Math.max(0, Math.min(100, Math.round(((el.currentTime - start) / (end - start)) * 100)))
      opts.onProgress?.(pct)
      raf = requestAnimationFrame(draw)
    }
    recorder.start(250)
    await el.play().catch(() => { /* Safari 自动播放被拦时仍可由用户手势触发 */ })
    draw()
    const blob = await done
    cancelAnimationFrame(raf)
    stream.getTracks().forEach(t => t.stop())
    return blob
  } finally {
    try { el.pause() } catch { /* noop */ }
    if (audioCtx) void audioCtx.close().catch(() => {})
    URL.revokeObjectURL(url)
  }
}

/** 裁剪并压缩：目标体积内返回；仍超限则降码率再压一次，两次都超限时返回最后一次结果。 */
export async function trimCompressVideo(file: Blob, opts: VideoEditOptions): Promise<{ blob: Blob; durationSec: number }> {
  const duration = Math.max(0.1, opts.endSec - opts.startSec)
  const target = Math.max(64 * 1024, opts.targetBytes ?? 15 * 1024 * 1024)
  const bitrate = Math.max(280_000, Math.min(2_400_000, Math.floor((target * 8 / duration) * 0.82)))
  const edge = opts.maxEdge ?? 720
  let blob = await recordPass(file, opts, edge, bitrate)
  if (blob.size > target && edge > 480) {
    blob = await recordPass(file, opts, 480, Math.floor(bitrate * 0.62))
  }
  return { blob, durationSec: duration }
}
