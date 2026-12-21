<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import NcIcon from './NcIcon.vue'
import { useI18n } from '../i18n/composables/useI18n'
import { readVideoMeta, trimCompressVideo } from '../core/video-edit'

const props = defineProps<{ blob: Blob; durationSec: number; fileName?: string; sizeBytes?: number }>()
const emit = defineEmits<{ (e: 'done', blob: Blob, durationSec: number): void; (e: 'close'): void }>()
const { t } = useI18n()

const videoEl = ref<HTMLVideoElement | null>(null)
const url = ref('')
const duration = ref(Math.max(1, props.durationSec || 0))
const start = ref(0)
const end = ref(Math.max(1, props.durationSec || 0))
const edge = ref(720)
const progress = ref(0)
const busy = ref(false)
const error = ref('')
const mb = computed(() => ((props.sizeBytes || props.blob.size) / 1024 / 1024).toFixed(1))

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

watch(() => props.blob, async () => {
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = URL.createObjectURL(props.blob)
  try {
    const meta = await readVideoMeta(props.blob)
    if (meta.durationSec > 0) duration.value = meta.durationSec
  } catch { /* 用传入时长兜底 */ }
  start.value = 0
  end.value = duration.value
  progress.value = 0
  error.value = ''
}, { immediate: true })

onBeforeUnmount(() => { if (url.value) URL.revokeObjectURL(url.value) })

async function run() {
  if (busy.value) return
  busy.value = true
  progress.value = 0
  error.value = ''
  try {
    const res = await trimCompressVideo(props.blob, {
      startSec: start.value, endSec: end.value,
      targetBytes: 15 * 1024 * 1024, maxEdge: edge.value,
      onProgress: p => { progress.value = p }
    })
    emit('done', res.blob, res.durationSec)
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('circle.video.failed')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="vts-scrim" @click.self="!busy && emit('close')">
    <section class="vts-card" role="dialog" aria-modal="true" :aria-label="t('video.trim.title')">
      <header class="vts-head">
        <span>{{ t('video.trim.title') }}</span>
        <button type="button" :aria-label="t('common.close')" :disabled="busy" @click="emit('close')"><NcIcon name="x" :size="20" /></button>
      </header>
      <video ref="videoEl" class="vts-video" :src="url" playsinline muted preload="auto"></video>
      <div class="vts-file">{{ fileName || 'Video' }} · {{ mb }} MB · {{ fmt(duration) }}</div>
      <div class="vts-row">
        <label>{{ t('video.trim.start') }} <b>{{ fmt(start) }}</b></label>
        <input v-model.number="start" type="range" min="0" :max="Math.max(0, duration - 1)" step="0.5" @input="ensureRange" />
      </div>
      <div class="vts-row">
        <label>{{ t('video.trim.end') }} <b>{{ fmt(end) }}</b></label>
        <input v-model.number="end" type="range" min="1" :max="duration" step="0.5" @input="ensureRange" />
      </div>
      <div class="vts-row">
        <label>{{ t('video.trim.quality') }}</label>
        <select v-model.number="edge" :disabled="busy">
          <option :value="720">720p</option>
          <option :value="480">480p</option>
          <option :value="360">360p</option>
        </select>
      </div>
      <p v-if="error" class="vts-err">{{ error }}</p>
      <div v-if="busy" class="vts-progress"><span :style="{ width: progress + '%' }"></span></div>
      <button class="vts-primary" :disabled="busy" @click="run">
        {{ busy ? `${t('video.trim.working')} ${progress}%` : t('video.trim.action') }}
      </button>
    </section>
  </div>
</template>

<style scoped>
.vts-scrim { position: fixed; inset: 0; z-index: 80; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--overlay-scrim); }
.vts-card { width: 100%; max-width: 420px; max-height: 92vh; overflow-y: auto; padding: 16px; border-radius: 14px; background: var(--surface); }
.vts-head { display: flex; align-items: center; justify-content: space-between; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.vts-head button { border: 0; background: transparent; color: var(--text-secondary); }
.vts-video { width: 100%; max-height: 260px; margin: 12px 0 8px; border-radius: 10px; background: #000; }
.vts-file { margin-bottom: 10px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vts-row { margin: 10px 0; font-size: calc(13px * var(--font-scale)); color: var(--text-secondary); }
.vts-row label { display: flex; justify-content: space-between; margin-bottom: 4px; }
.vts-row input[type=range] { width: 100%; }
.vts-row select { width: 100%; min-height: 40px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); }
.vts-err { color: var(--danger-ink); font-size: calc(12px * var(--font-scale)); }
.vts-progress { height: 6px; margin: 10px 0; border-radius: 3px; background: var(--surface-tint); overflow: hidden; }
.vts-progress span { display: block; height: 100%; background: var(--primary); }
.vts-primary { width: 100%; min-height: 46px; border: 0; border-radius: 10px; background: var(--primary); color: var(--on-primary); font-size: calc(15px * var(--font-scale)); font-weight: 600; }
</style>
