// 摄像头扫码统一能力（问题7根因修复）。
// 旧实现的致命顺序：先检查 BarcodeDetector，iOS Safari 没有这个 API 就直接判 unsupported，
// 连 getUserMedia 都不调 —— 相机根本没打开过。这里反过来：**先请求相机权限**，再选解码器：
//   · BarcodeDetector（Chrome/Edge/Android）是快路径；
//   · 不支持 / 构造失败 / 单帧失败，自动落到本地内置 jsQR（src/core/vendor/jsQR.esm.js），
//     全程不依赖 CDN、不需要联网。
// 权限被拒、相机占用、无相机 API 等状态一律交给 UI 显示明确提示 + 手动输入兜底。
import { ref, type Ref } from 'vue'
import jsQR from './vendor/jsQR.esm.js'

export type QrScanState = 'idle' | 'starting' | 'scanning' | 'denied' | 'unsupported' | 'failed'

export interface QrScannerOptions {
  /** 模板里的 <video>，必须有 playsinline muted，iOS 才不会全屏接管 */
  video: Ref<HTMLVideoElement | null>
  /** 解码出的原始二维码文本 */
  onCode: (text: string) => void
  onError?: (error: unknown) => void
  /** 解码节流间隔（ms），默认 120，省电且够用 */
  intervalMs?: number
}

export function useQrScanner(options: QrScannerOptions) {
  const state = ref<QrScanState>('idle')
  let stream: MediaStream | null = null
  let raf = 0
  let lastTick = 0
  let busy = false
  let stopped = true
  let detector: any = null
  let detectorBroken = false
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  const interval = Math.max(60, options.intervalMs ?? 120)

  function stop() {
    stopped = true
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null }
    const v = options.video.value
    if (v) v.srcObject = null
  }

  /** jsQR 降级：抽帧 → 缩到 640 宽 → 本地解码，无网络依赖 */
  function decodeWithJsQr(v: HTMLVideoElement): string {
    try {
      const scale = Math.min(1, 640 / Math.max(1, v.videoWidth))
      const w = Math.max(1, Math.round(v.videoWidth * scale))
      const h = Math.max(1, Math.round(v.videoHeight * scale))
      if (!canvas) canvas = document.createElement('canvas')
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
      if (!ctx) ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return ''
      ctx.drawImage(v, 0, 0, w, h)
      const frame = ctx.getImageData(0, 0, w, h)
      return String(jsQR(frame.data, w, h)?.data || '')
    } catch {
      return ''
    }
  }

  async function decodeOnce() {
    const v = options.video.value
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return
    let raw = ''
    if (detector && !detectorBroken) {
      try {
        const codes = await detector.detect(v)
        if (stopped) return
        raw = String(codes?.[0]?.rawValue || '')
      } catch { detectorBroken = true }
    }
    if (!raw) raw = decodeWithJsQr(v)
    if (raw && !stopped) {
      stop()
      options.onCode(raw)
    }
  }

  function tick(ts: number) {
    if (stopped || state.value !== 'scanning') return
    raf = requestAnimationFrame(tick)
    if (busy || ts - lastTick < interval) return
    lastTick = ts
    busy = true
    void decodeOnce().finally(() => { busy = false })
  }

  async function start() {
    stop()
    if (!navigator.mediaDevices?.getUserMedia) {
      state.value = 'unsupported'
      return
    }
    state.value = 'starting'
    stopped = false
    try {
      let media: MediaStream
      try {
        media = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        })
      } catch (e: any) {
        const n = String(e?.name || '')
        // 部分机型/桌面没有后置摄像头，约束过严会抛 OverconstrainedError：放宽重来一次
        if (n === 'OverconstrainedError' || n === 'NotFoundError' || n === 'ConstraintNotSatisfiedError') {
          media = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
        } else throw e
      }
      if (stopped) { media.getTracks().forEach(t => t.stop()); return }
      stream = media
      const v = options.video.value
      if (!v) throw new Error('qr scan: no video element')
      v.srcObject = stream
      v.muted = true
      v.setAttribute('playsinline', '')
      await v.play().catch(() => { /* 自动播放被拦也不影响抽帧解码 */ })

      detector = null
      detectorBroken = false
      const Ctor = (globalThis as any).BarcodeDetector
      if (typeof Ctor === 'function') {
        try { detector = new Ctor({ formats: ['qr_code'] }) } catch { detector = null }
      }
      state.value = 'scanning'
      lastTick = 0
      raf = requestAnimationFrame(tick)
    } catch (e: any) {
      const n = String(e?.name || '')
      state.value = /NotAllowed|Permission|Security/i.test(n) ? 'denied' : 'failed'
      options.onError?.(e)
    }
  }

  return { state, start, stop }
}
