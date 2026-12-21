<script setup lang="ts">
// 视频裁剪压缩面板（真机口径）：可取消、限速、分阶段进度；失败只报错，不覆盖原视频。
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import NcIcon from './NcIcon.vue'
import { useI18n } from '../i18n/composables/useI18n'
import { planVideoEdit, readVideoMeta, trimCompressVideo, type VideoEditPhase } from '../core/video-edit'
import { VIDEO_PUBLISH_TARGET_BYTES } from '../core/video-publish'

const props = defineProps<{ blob: Blob; durationSec: number; fileName?: string; sizeBytes?: number }>()
const emit = defineEmits<{ (e: 'done', blob: Blob, durationSec: number): void; (e: 'close'): void }>()
const { t } = useI18n()

const videoEl = ref<HTMLVideoElement | null>(null)
const url = ref('')
const duration = ref(Math.max(1, props.durationSec || 0))
const start = ref(0)
const end = ref(Math.max(1, props.durationSec || 0))
const edge = ref(720)
const fps = ref(24)
const bitrateCap = ref(1500)
const progress = ref(0)
const phase = ref<VideoEditPhase>('prepare')
const busy = ref(false)
const error = ref('')
const mb = computed(() => ((props.sizeBytes || props.blob.size) / 1024 / 1024).toFixed(1))
const plan = computed(() => planVideoEdit({
  startSec: start.value,
  endSec: end.value,
  durationSec: duration.value,
  targetBytes: VIDEO_PUBLISH_TARGET_BYTES,
  maxEdge: edge.value,
  fps: fps.value,
  maxBitsPerSecond: bitrateCap.value * 1000
}))
const phaseLabel = computed(() => phase.value === 'prepare' ? '准备中' : phase.value === 'verify' ? '校验中' : '压缩中')
let controller: AbortController | null = null

function fmt(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
}

function ensureRange() {
  if (end.value <= start.value + 0.5) end.value = Math.min(duration.value, start.value + 1)
  if (start.value >= duration.value - 0.5) start.value = Math.max(0, duration.value - 1)
  const v = videoEl.value
  if (v) v.currentTime = start.value
}

function cancel() {
  if (busy.value) { controller?.abort(); return }
  emit('close')
}

watch(() => props.blob, async () => {
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = URL.createObjectURL(props.blob)
  try {
    const meta = await readVideoMeta(props.blob)
    if (meta.durationSec > 0) duration.value = meta.durationSec
  } catch { /* 用传入时长兜底 */ }
  // 视频号硬上限 60 秒：默认只选前 60 秒，用户可再调整。
  if (duration.value > 60) duration.value = 60
  start.value = 0
  end.value = duration.value
  progress.value = 0
  phase.value = 'prepare'
  error.value = ''
}, { immediate: true })

onBeforeUnmount(() => {
  controller?.abort()
  if (url.value) URL.revokeObjectURL(url.value)
})

async function run() {
  if (busy.value) return
  busy.value = true
  progress.value = 0
  phase.value = 'prepare'
  error.value = ''
  controller = new AbortController()
  try {
    const res = await trimCompressVideo(props.blob, {
      startSec: start.value,
      endSec: end.value,
      targetBytes: VIDEO_PUBLISH_TARGET_BYTES,
      maxEdge: edge.value,
      fps: fps.value,
      maxBitsPerSecond: bitrateCap.value * 1000,
      signal: controller.signal,
      onProgress: (p, pPhase) => { progress.value = p; if (pPhase) phase.value = pPhase }
    })
    emit('done', res.blob, res.durationSec)
  } catch (e) {
    if (controller?.signal.aborted) { emit('close'); return }
    error.value = e instanceof Error ? e.message : t('circle.video.failed')
  } finally {
    busy.value = false
    controller = null
  }
}
</script>

<template>
  <div class="vts-scrim" @click.self="cancel">
    <section class="vts-card" role="dialog" aria-modal="true" :aria-label="t('video.trim.title')">
      <header class="vts-head">
        <span>{{ t('video.trim.title') }}</span>
        <button type="button" :aria-label="t('common.close')" @click="cancel"><NcIcon name="x" :size="20" /></button>
      </header>
      <video ref="videoEl" class="vts-video" :src="url" playsinline muted preload="auto"></video>
      <div class="vts-file">{{ fileName || '视频' }} · {{ mb }} MB · {{ fmt(duration) }}</div>
      <div class="vts-row">
        <label>{{ t('video.trim.start') }} <b>{{ fmt(start) }}</b></label>
        <input v-model.number="start" type="range" min="0" :max="Math.max(0, duration - 1)" step="0.5" @input="ensureRange" />
      </div>
      <div class="vts-row">
        <label>{{ t('video.trim.end') }} <b>{{ fmt(end) }}</b></label>
        <input v-model.number="end" type="range" min="1" :max="duration" step="0.5" @input="ensureRange" />
      </div>
      <div class="vts-grid">
        <label>{{ t('video.trim.quality') }}
          <select v-model.number="edge" :disabled="busy">
            <option :value="720">720p</option>
            <option :value="480">480p</option>
            <option :value="360">360p</option>
          </select>
        </label>
        <label>帧率
          <select v-model.number="fps" :disabled="busy">
            <option :value="24">24fps</option>
            <option :value="15">15fps（省电）</option>
          </select>
        </label>
        <label>限速上限
          <select v-model.number="bitrateCap" :disabled="busy">
            <option :value="1500">1.5Mbps</option>
            <option :value="1000">1Mbps</option>
            <option :value="800">800kbps</option>
          </select>
        </label>
      </div>
      <p class="vts-plan">目标 ≤14MB · 预计码率 {{ Math.round(plan.bitrate / 1000) }}kbps · 最长 60 秒</p>
      <p v-if="error" class="vts-err">{{ error }}</p>
      <div v-if="busy" class="vts-progress" role="progressbar" :aria-valuenow="progress" aria-valuemin="0" aria-valuemax="100">
        <span :style="{ width: progress + '%' }"></span>
      </div>
      <div class="vts-actions">
        <button type="button" class="vts-ghost" @click="cancel">取消</button>
        <button class="vts-primary" :disabled="busy" @click="run">
          {{ busy ? `${phaseLabel} ${progress}%` : t('video.trim.action') }}
        </button>
      </div>
      <p class="vts-note">失败会保留原视频，不会发布半成品；可调整档位后重试。</p>
    </section>
  </div>
</template>

<style scoped>
.vts-scrim { position: fixed; inset: 0; z-index: 80; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--overlay-scrim); }
.vts-card { width: 100%; max-width: 420px; max-height: 92vh; overflow-y: auto; padding: 16px; border-radius: 14px; background: var(--surface); }
.vts-head { display: flex; align-items: center; justify-content: space-between; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.vts-head button { border: 0; background: transparent; color: var(--text-secondary); }
.vts-video { width: 100%; max-height: 220px; margin: 12px 0 8px; border-radius: 10px; background: #000; }
.vts-file { margin-bottom: 10px; color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); }
.vts-row { margin: 10px 0; color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.vts-row label { display: flex; justify-content: space-between; margin-bottom: 4px; }
.vts-row input[type=range] { width: 100%; }
.vts-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 12px 0; }
.vts-grid label { color: var(--text-secondary); font-size: calc(11px * var(--font-scale)); }
.vts-grid select { width: 100%; min-height: 40px; margin-top: 4px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font-size: calc(12px * var(--font-scale)); }
.vts-plan { margin: 0; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); line-height: 1.5; }
.vts-err { margin: 8px 0 0; color: var(--danger-ink); font-size: calc(12px * var(--font-scale)); }
.vts-progress { height: 6px; margin: 10px 0; border-radius: 3px; background: var(--surface-tint); overflow: hidden; }
.vts-progress span { display: block; height: 100%; background: var(--primary); }
.vts-actions { display: flex; gap: 8px; }
.vts-ghost { min-width: 84px; min-height: 46px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text-secondary); }
.vts-ghost:disabled { opacity: .45; }
.vts-primary { flex: 1; min-height: 46px; border: 0; border-radius: 10px; background: var(--primary); color: var(--on-primary); font-size: calc(15px * var(--font-scale)); font-weight: 600; }
.vts-note { margin: 8px 0 0; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); line-height: 1.5; }
</style>