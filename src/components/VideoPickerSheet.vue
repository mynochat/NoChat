<script setup lang="ts">
// 圈子短视频发布面板（P0 五件套之一）：贴底三入口——拍摄 / 相册 / 链接。
// 不做剪辑、不生成封面；拍摄时长按计时器记录（MediaRecorder 的 webm 常无时长元数据）。
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(defineProps<{ initialMode?: 'menu' | 'link' | 'gallery' }>(), {
  initialMode: 'menu'
})
const emit = defineEmits<{
  (e: 'publish', blob: Blob, durationSec: number): void
  (e: 'link', url: string): void
  (e: 'close'): void
}>()

type Mode = 'menu' | 'link' | 'camera'
const mode = ref<Mode>(props.initialMode === 'link' ? 'link' : 'menu')
const linkUrl = ref('')
const linkError = ref('')

const fileInput = ref<HTMLInputElement | null>(null)
const cameraVideo = ref<HTMLVideoElement | null>(null)
const cameraError = ref('')
const cameraState = ref<'live' | 'recording' | 'recorded'>('live')
const elapsed = ref(0)
const recordedUrl = ref('')

let stream: MediaStream | null = null
let recorder: MediaRecorder | null = null
let chunks: BlobPart[] = []
let timer: number | undefined
let startedAt = 0
let recordedBlob: Blob | null = null
let recordedSec = 0
let stopReason: 'manual' | 'auto' | 'cancel' = 'manual'
let lastMime = ''

const MAX_SEC = 60

onMounted(() => {
  // 从“换一个视频”进来时直接唤起相册；若被浏览器拦截，面板里还有入口按钮。
  if (props.initialMode === 'gallery') {
    requestAnimationFrame(() => fileInput.value?.click())
  }
})
onBeforeUnmount(() => { cleanupCamera() })

function fmt(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  const m = Math.floor(s / 60)
  const r = s % 60
  return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0')
}

function cancel(): void {
  cleanupCamera()
  emit('close')
}

function backToMenu(): void {
  cleanupCamera()
  cameraError.value = ''
  mode.value = 'menu'
}

function openLinkMode(): void {
  linkError.value = ''
  mode.value = 'link'
}

function submitLink(): void {
  const url = linkUrl.value.trim()
  if (!/^https?:\/\//i.test(url)) {
    linkError.value = '请输入 https 开头的视频链接'
    return
  }
  linkUrl.value = ''
  emit('link', url)
}

function pickFromGallery(): void {
  fileInput.value?.click()
}

async function onFileChange(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const durationSec = await readDuration(file)
  emit('publish', file, durationSec)
}

function readDuration(file: File): Promise<number> {
  return new Promise<number>(resolve => {
    const url = URL.createObjectURL(file)
    const el = document.createElement('video')
    el.preload = 'metadata'
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url)
      const d = el.duration
      resolve(Number.isFinite(d) && d > 0 ? Math.round(d) : 0)
    }
    el.onerror = () => { URL.revokeObjectURL(url); resolve(0) }
    el.src = url
  })
}

function stopTracks(): void {
  if (stream) {
    for (const t of stream.getTracks()) t.stop()
    stream = null
  }
  if (cameraVideo.value) cameraVideo.value.srcObject = null
}

function cleanupCamera(): void {
  if (timer !== undefined) { clearInterval(timer); timer = undefined }
  if (recorder && recorder.state !== 'inactive') {
    stopReason = 'cancel'
    try { recorder.stop() } catch { /* 已停止 */ }
  }
  recorder = null
  stopTracks()
  chunks = []
  recordedBlob = null
  recordedSec = 0
  elapsed.value = 0
  if (recordedUrl.value) { URL.revokeObjectURL(recordedUrl.value); recordedUrl.value = '' }
}

async function openCamera(): Promise<void> {
  cleanupCamera()
  cameraError.value = ''
  cameraState.value = 'live'
  mode.value = 'camera'
  await nextTick()
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: true })
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
    }
    if (cameraVideo.value) {
      cameraVideo.value.srcObject = stream
      cameraVideo.value.play().catch(() => { /* 自动播放被拦，用户可再点 */ })
    }
  } catch {
    cameraError.value = '无法打开摄像头，请检查浏览器权限，或改用“从相册选择”。'
  }
}

function startRecording(): void {
  if (!stream) return
  chunks = []
  stopReason = 'manual'
  const types = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4']
  const mime = types.find(t => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) || ''
  lastMime = mime
  try {
    recorder = mime
      ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1.5e6 })
      : new MediaRecorder(stream, { videoBitsPerSecond: 1.5e6 })
  } catch {
    cameraError.value = '当前浏览器不支持拍摄，请改用“从相册选择”。'
    return
  }
  recorder.ondataavailable = ev => { if (ev.data && ev.data.size > 0) chunks.push(ev.data) }
  recorder.onstop = () => {
    const type = recorder?.mimeType || lastMime || 'video/webm'
    const blob = new Blob(chunks, { type })
    chunks = []
    if (stopReason === 'cancel' || blob.size <= 0) return
    recordedBlob = blob
    recordedSec = stopReason === 'auto' ? MAX_SEC : Math.max(1, recordedSec)
    if (recordedUrl.value) URL.revokeObjectURL(recordedUrl.value)
    recordedUrl.value = URL.createObjectURL(blob)
    cameraState.value = 'recorded'
  }
  startedAt = performance.now()
  elapsed.value = 0
  recorder.start(250)
  cameraState.value = 'recording'
  timer = window.setInterval(() => {
    elapsed.value = Math.min(MAX_SEC, (performance.now() - startedAt) / 1000)
    if (elapsed.value >= MAX_SEC) stopRecording('auto')
  }, 200)
}

function stopRecording(reason: 'manual' | 'auto' = 'manual'): void {
  if (!recorder || recorder.state === 'inactive') return
  stopReason = reason
  recordedSec = reason === 'auto' ? MAX_SEC : Math.max(1, Math.round((performance.now() - startedAt) / 1000))
  elapsed.value = reason === 'auto' ? MAX_SEC : recordedSec
  if (timer !== undefined) { clearInterval(timer); timer = undefined }
  try { recorder.stop() } catch { /* 已停止 */ }
}

async function retake(): Promise<void> {
  if (recordedUrl.value) { URL.revokeObjectURL(recordedUrl.value); recordedUrl.value = '' }
  recordedBlob = null
  recordedSec = 0
  elapsed.value = 0
  cameraState.value = 'live'
  await nextTick()
  if (cameraVideo.value && stream) {
    cameraVideo.value.srcObject = stream
    cameraVideo.value.play().catch(() => { /* 忽略 */ })
  }
}

function confirmRecorded(): void {
  const blob = recordedBlob
  if (!blob || blob.size <= 0) return
  const dur = recordedSec || Math.max(1, Math.round(elapsed.value))
  cleanupCamera()
  emit('publish', blob, dur)
}
</script>

<template>
  <div class="vps-scrim" @click.self="cancel">
    <section class="vps-sheet" role="dialog" aria-modal="true" aria-label="发布视频">
      <!-- 三入口 -->
      <template v-if="mode === 'menu'">
        <header class="vps-head">
          <h2 class="vps-title">发布视频</h2>
          <button class="vps-x" aria-label="关闭" @click="cancel">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </header>

        <button class="vps-entry" @click="openCamera">
          <span class="vps-entry__ico">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2.5" y="6.5" width="13" height="11" rx="2"/><path d="m15.5 10.5 5-3v9l-5-3"/></svg>
          </span>
          <span class="vps-entry__txt">拍摄视频<small>最长 60 秒</small></span>
          <span class="vps-chev" aria-hidden="true">›</span>
        </button>

        <button class="vps-entry" @click="pickFromGallery">
          <span class="vps-entry__ico">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg>
          </span>
          <span class="vps-entry__txt">从相册选择</span>
          <span class="vps-chev" aria-hidden="true">›</span>
        </button>

        <button class="vps-entry" @click="openLinkMode">
          <span class="vps-entry__ico">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/></svg>
          </span>
          <span class="vps-entry__txt">粘贴视频链接</span>
          <span class="vps-chev" aria-hidden="true">›</span>
        </button>

        <p class="vps-note">单个视频不超过 60 秒，15 MB 以内</p>
        <button class="vps-cancel" @click="cancel">取消</button>
      </template>

      <!-- 链接 -->
      <template v-else-if="mode === 'link'">
        <header class="vps-head">
          <button class="vps-back" @click="backToMenu">‹ 返回</button>
          <h2 class="vps-title">粘贴视频链接</h2>
          <button class="vps-x" aria-label="关闭" @click="cancel">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </header>
        <input
          v-model="linkUrl"
          class="vps-input"
          type="url"
          inputmode="url"
          placeholder="https://…"
          @keyup.enter="submitLink"
        />
        <p v-if="linkError" class="vps-err">{{ linkError }}</p>
        <p class="vps-hint">长视频可以放在外部存储，清单只传加密信息。</p>
        <button class="vps-primary" @click="submitLink">发布链接</button>
        <p class="vps-note">单个视频不超过 60 秒，15 MB 以内</p>
      </template>

      <!-- 拍摄 -->
      <template v-else>
        <header class="vps-head">
          <button class="vps-back" @click="backToMenu">‹ 返回</button>
          <h2 class="vps-title">拍摄视频</h2>
          <span class="vps-timer">{{ fmt(elapsed) }} / 01:00</span>
        </header>
        <div class="vps-cam">
          <video
            v-if="cameraState !== 'recorded'"
            ref="cameraVideo"
            class="vps-cam__video vps-cam__video--mirror"
            autoplay
            muted
            playsinline
          ></video>
          <video v-else :src="recordedUrl" class="vps-cam__video" controls playsinline></video>
          <div v-if="cameraError" class="vps-cam__err">{{ cameraError }}</div>
          <span v-else-if="cameraState === 'recording'" class="vps-rec">● 录制中</span>
        </div>

        <div class="vps-camacts">
          <template v-if="cameraError">
            <button class="vps-primary" @click="pickFromGallery">从相册选择</button>
          </template>
          <template v-else-if="cameraState === 'live'">
            <button class="vps-primary" :disabled="!stream" @click="startRecording">开始拍摄</button>
          </template>
          <template v-else-if="cameraState === 'recording'">
            <button class="vps-primary vps-primary--stop" @click="stopRecording('manual')">停止拍摄</button>
          </template>
          <template v-else>
            <button class="vps-ghost" @click="retake">重拍</button>
            <button class="vps-primary" @click="confirmRecorded">使用这段视频</button>
          </template>
        </div>
        <p class="vps-note">单个视频不超过 60 秒，15 MB 以内</p>
      </template>

      <input ref="fileInput" class="vps-file" type="file" accept="video/*" @change="onFileChange" />
    </section>
  </div>
</template>

<style scoped>
.vps-scrim {
  position: fixed; inset: 0; z-index: 60;
  display: flex; align-items: flex-end; justify-content: center;
  background: var(--overlay-scrim);
}
.vps-sheet {
  width: 100%; max-width: 480px; margin: 0 auto;
  background: var(--surface);
  border-top: 1px solid var(--border);
  border-radius: var(--radius-md) var(--radius-md) 0 0;
  padding: 0 12px calc(12px + var(--safe-bottom));
}
.vps-head {
  position: relative; min-height: 52px;
  display: flex; align-items: center; justify-content: center;
}
.vps-title { margin: 0; font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); }
.vps-x {
  position: absolute; right: 0; top: 4px;
  width: 44px; height: 44px; padding: 0; border: 0; background: transparent;
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--text-secondary);
}
.vps-x svg { width: 20px; height: 20px; }
.vps-back {
  position: absolute; left: 0; top: 4px;
  min-width: 44px; height: 44px; padding: 0 6px; border: 0; background: transparent;
  color: var(--link); font-size: calc(14px * var(--font-scale));
}
.vps-timer {
  position: absolute; right: 0; top: 0; min-height: 44px;
  display: inline-flex; align-items: center;
  font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); font-variant-numeric: tabular-nums;
}

.vps-entry {
  width: 100%; min-height: 56px; padding: 8px 4px;
  display: flex; align-items: center; gap: 12px;
  border: 0; border-bottom: 1px solid var(--row-line); background: transparent;
  text-align: left; color: var(--text);
}
.vps-entry__ico {
  flex: 0 0 40px; width: 40px; height: 40px; border-radius: var(--radius-xs);
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--primary);
}
.vps-entry__ico svg { width: 22px; height: 22px; }
.vps-entry__txt { flex: 1; min-width: 0; font-size: calc(15px * var(--font-scale)); display: flex; align-items: baseline; gap: 8px; }
.vps-entry__txt small { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vps-chev { color: var(--text-tertiary); font-size: calc(18px * var(--font-scale)); line-height: 1; }

.vps-note { margin: 12px 4px 0; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vps-hint { margin: 8px 0 0; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); line-height: 1.6; }
.vps-err { margin: 8px 0 0; font-size: calc(12px * var(--font-scale)); color: var(--danger); }

.vps-cancel {
  width: 100%; height: 48px; margin-top: 12px;
  border: 1px solid var(--border); border-radius: var(--radius-xs);
  background: var(--surface); color: var(--text-secondary); font-size: calc(15px * var(--font-scale));
}
.vps-primary {
  width: 100%; min-height: 44px; margin-top: 12px;
  border: 0; border-radius: var(--radius-xs);
  background: var(--primary); color: var(--on-primary); font-size: calc(15px * var(--font-scale)); font-weight: 600;
}
.vps-primary:disabled { opacity: .5; }
.vps-primary--stop { background: var(--danger); color: var(--on-danger); }
.vps-ghost {
  flex: 1; min-height: 44px;
  border: 1px solid var(--border); border-radius: var(--radius-xs);
  background: var(--surface); color: var(--text-secondary); font-size: calc(15px * var(--font-scale));
}

.vps-input {
  width: 100%; height: 44px; padding: 0 12px; margin-top: 8px;
  border: 1px solid var(--border); border-radius: var(--radius-xs);
  background: var(--surface); color: var(--text); font-size: calc(15px * var(--font-scale));
}
.vps-input::placeholder { color: var(--text-tertiary); }

.vps-cam {
  position: relative; margin-top: 4px;
  aspect-ratio: 3 / 4; max-height: 48vh; width: 100%;
  border-radius: var(--radius-xs); overflow: hidden; background: #16181d;
}
.vps-cam__video { width: 100%; height: 100%; display: block; object-fit: cover; background: #16181d; }
.vps-cam__video--mirror { transform: scaleX(-1); }
.vps-cam__err {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  padding: 24px; text-align: center; color: #fff; font-size: calc(14px * var(--font-scale)); line-height: 1.7;
  background: rgba(0, 0, 0, .55);
}
.vps-rec {
  position: absolute; left: 10px; top: 10px;
  padding: 4px 8px; border-radius: var(--radius-pill);
  background: rgba(0, 0, 0, .55); color: #fff; font-size: calc(12px * var(--font-scale));
}
.vps-camacts { display: flex; gap: 8px; margin-top: 8px; }
.vps-camacts .vps-primary { margin-top: 0; }

.vps-file { display: none; }
</style>
