<script setup lang="ts">
// 视频号发布页（W11/NC-V2-013）：只发布本机视频 Blob，不再提供外链入口。
// 选视频 → 超限裁剪压缩 → 自动截首帧封面 → 写文案/话题 → 选可见范围 → 分片发布 → 本地回显。
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import VideoPickerSheet from '../components/VideoPickerSheet.vue'
import VideoTrimSheet from '../components/VideoTrimSheet.vue'
import { useAppStore } from '../stores/app'
import { captureVideoCover } from '../core/video-cover'
import { VIDEO_CAPTION_MAX } from '../core/circle-video'
import { parseTopics, VIDEO_TOPIC_MAX } from '../core/video-topics'
import {
  checkVideoPublish, clearVideoDraft, loadVideoDraft, planVideoPublish, publishVideoFile,
  saveVideoDraft, VIDEO_PUBLISH_TARGET_BYTES, type VideoVisibility
} from '../core/video-publish'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const route = useRoute()
const store = useAppStore()
const { t } = useI18n()

const pickerVisible = ref(false)
const pickerMode = ref<'menu' | 'gallery'>('menu')
const trimSource = ref<{ blob: Blob; durationSec: number; fileName: string } | null>(null)
const source = ref<{ blob: Blob; durationSec: number; fileName: string } | null>(null)
const previewUrl = ref('')
const cover = ref('')
const coverBusy = ref(false)
const caption = ref('')
const title = ref('')
const visibility = ref<VideoVisibility>('public')
const publishing = ref(false)
const progress = ref(0)
const error = ref('')
const toast = ref('')
const showVisibility = ref(false)
const draftHint = ref('')
let activeController: AbortController | null = null
const ALLOWED_VIS: VideoVisibility[] = ['public', 'contacts', 'self']

let toastTimer: ReturnType<typeof setTimeout> | null = null
let draftTimer: ReturnType<typeof setTimeout> | null = null

const topics = computed(() => parseTopics(caption.value).slice(0, VIDEO_TOPIC_MAX))
const captionCount = computed(() => Array.from(caption.value).length)
const canPublish = computed(() => !!source.value && !publishing.value && captionCount.value <= VIDEO_CAPTION_MAX)
const visibilityLabel = computed(() => visibility.value === 'public' ? '公开' : visibility.value === 'contacts' ? '好友可见' : '仅自己')
const sizeMB = computed(() => source.value ? (source.value.blob.size / 1024 / 1024).toFixed(1) : '0')
const durationLabel = computed(() => {
  const s = Math.max(0, Math.round(source.value?.durationSec || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
})

function flash(msg: string) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2600)
}

function releasePreview() {
  if (previewUrl.value) { try { URL.revokeObjectURL(previewUrl.value) } catch { /* 已释放 */ } }
  previewUrl.value = ''
}

function setSource(blob: Blob, durationSec: number, fileName: string) {
  releasePreview()
  source.value = { blob, durationSec, fileName }
  cover.value = ''
  if (typeof URL.createObjectURL === 'function') previewUrl.value = URL.createObjectURL(blob)
  void makeCover()
}

async function makeCover() {
  if (!previewUrl.value) return
  coverBusy.value = true
  try {
    const hit = await captureVideoCover(previewUrl.value)
    if (hit) cover.value = hit
  } catch { /* 封面失败不阻塞发布 */ } finally { coverBusy.value = false }
}

function onPicked(blob: Blob, durationSec: number) {
  pickerVisible.value = false
  if (!blob || blob.size <= 0) { error.value = t('circle.video.failed'); return }
  const fileName = (blob as File).name || '这个视频'
  const plan = planVideoPublish({ blobSize: blob.size, durationSec })
  if (plan.needsTrim) {
    trimSource.value = { blob, durationSec, fileName }
    error.value = plan.reasons.join('；')
    return
  }
  error.value = ''
  setSource(blob, durationSec, fileName)
}

function onTrimmed(blob: Blob, durationSec: number) {
  const original = trimSource.value
  trimSource.value = null
  if (!blob || blob.size <= 0) { error.value = t('circle.video.failed'); return }
  if (blob.size > VIDEO_PUBLISH_TARGET_BYTES) {
    error.value = '压缩后仍超过 14MB，请缩短时长或降低清晰度'
    return
  }
  error.value = ''
  setSource(blob, durationSec, original?.fileName || '这个视频')
}

function onCoverPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !file.type.startsWith('image/')) return
  const reader = new FileReader()
  reader.onload = () => { if (typeof reader.result === 'string') cover.value = reader.result }
  reader.readAsDataURL(file)
}

function scheduleDraft() {
  if (draftTimer) clearTimeout(draftTimer)
  draftTimer = setTimeout(() => {
    void saveVideoDraft({ caption: caption.value, title: title.value, visibility: visibility.value, failed: !!error.value })
      .then(() => { draftHint.value = '草稿已保存在本机' })
      .catch(() => { /* 草稿失败不阻塞 */ })
  }, 500)
}

watch([caption, title, visibility], () => { draftHint.value = ''; scheduleDraft() })

async function submit() {
  if (!canPublish.value || !source.value) return
  const checked = checkVideoPublish({ caption: caption.value, title: title.value, visibility: visibility.value })
  if (!checked.ok) { error.value = checked.error || '发布内容不合法'; return }
  error.value = ''
  publishing.value = true
  progress.value = 0
  activeController?.abort()
  activeController = new AbortController()
  try {
    const res = await publishVideoFile({
      blob: source.value.blob,
      durationSec: source.value.durationSec,
      caption: checked.caption,
      title: checked.title,
      visibility: checked.visibility,
      cover: cover.value || undefined,
      onProgress: p => { progress.value = p },
      signal: activeController.signal
    })
    await clearVideoDraft()
    flash(t('circle.video.posted'))
    await router.replace(res.localOnly || res.video.visibility !== 'public'
      ? `/v/${store.myPub}?tab=works`
      : `/v?q=${res.q}`)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    error.value = e instanceof Error && e.message ? e.message : t('circle.video.failed')
    void saveVideoDraft({ caption: caption.value, title: title.value, visibility: visibility.value, failed: true })
      .catch(() => { /* 草稿失败不阻塞 */ })
  } finally {
    publishing.value = false
  }
}

function cancelPublish() {
  if (publishing.value) { activeController?.abort(); return }
  router.back()
}

onMounted(async () => {
  try {
    const draft = await loadVideoDraft()
    if (draft && !source.value) {
      caption.value = draft.caption || ''
      title.value = draft.title || ''
      visibility.value = ALLOWED_VIS.includes(draft.visibility as VideoVisibility) ? draft.visibility : 'public'
      draftHint.value = draft.failed ? '上次没发出去，已恢复草稿' : '已恢复上次草稿'
    }
  } catch { /* 草稿读失败不影响发布 */ }
  if (route.query.sheet === 'visibility') showVisibility.value = true
})

onBeforeUnmount(() => {
  activeController?.abort()
  releasePreview()
  if (toastTimer) clearTimeout(toastTimer)
  if (draftTimer) clearTimeout(draftTimer)
})
</script>

<template>
  <section class="nc-page nc-page--form vp-root">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="cancelPublish"><NcIcon name="arrow-left" :size="20" /></button>
      <span class="nc-header__title">{{ '发布视频' }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll vp-body">
      <p class="vp-step">选视频 → 写文案 → 加话题 → 选可见范围</p>

      <button v-if="!source" type="button" class="vp-pick" @click="pickerVisible = true">
        <NcIcon name="video" :size="34" />
        <span>选择本机视频</span>
        <small>视频文件只在本机处理；超限会自动裁剪压缩</small>
      </button>

      <article v-else class="vp-preview">
        <video v-if="previewUrl" class="vp-preview__video" :src="previewUrl" :poster="cover || undefined" playsinline muted loop preload="metadata"></video>
        <div class="vp-preview__meta">
          <span>{{ source.fileName }}</span>
          <span>{{ sizeMB }} MB · {{ durationLabel }}</span>
        </div>
        <div class="vp-preview__acts">
          <button type="button" @click="pickerVisible = true">换视频</button>
          <button v-if="source.blob.size > VIDEO_PUBLISH_TARGET_BYTES || source.durationSec > 60" type="button" @click="trimSource = { blob: source.blob, durationSec: source.durationSec, fileName: source.fileName }">裁剪压缩</button>
        </div>
      </article>

      <div class="vp-cover">
        <div class="vp-cover__thumb">
          <img v-if="cover" :src="cover" alt="封面预览" />
          <span v-else>{{ coverBusy ? '正在截取封面…' : '无封面' }}</span>
        </div>
        <div class="vp-cover__side">
          <strong>封面</strong>
          <span>发布时自动截取首帧，可更换</span>
          <label class="vp-cover__btn">更换封面<input type="file" accept="image/*" @change="onCoverPicked" /></label>
        </div>
      </div>

      <label class="vp-field">
        <span>标题（可不写）</span>
        <input v-model="title" class="vp-input" maxlength="100" placeholder="给作品起个标题" />
      </label>

      <label class="vp-field">
        <span>文案</span>
        <textarea v-model="caption" class="vp-textarea" :maxlength="VIDEO_CAPTION_MAX" rows="4" placeholder="写一句介绍（可不写）"></textarea>
      </label>
      <div class="vp-count">{{ captionCount }}/{{ VIDEO_CAPTION_MAX }} · 话题 {{ topics.length }}/{{ VIDEO_TOPIC_MAX }}</div>
      <div v-if="topics.length" class="vp-topics"><span v-for="tag in topics" :key="tag">#{{ tag }}</span></div>

      <button type="button" class="vp-row" @click="showVisibility = !showVisibility">
        <span>可见范围</span><b>{{ visibilityLabel }}</b><NcIcon name="chevron-right" :size="16" />
      </button>
      <div v-if="showVisibility" class="vp-vis" role="group" aria-label="可见范围">
        <button type="button" :class="{ 'is-on': visibility === 'public' }" @click="visibility = 'public'; showVisibility = false">公开</button>
        <button type="button" :class="{ 'is-on': visibility === 'contacts' }" @click="visibility = 'contacts'; showVisibility = false">好友可见</button>
        <button type="button" :class="{ 'is-on': visibility === 'self' }" @click="visibility = 'self'; showVisibility = false">仅自己</button>
      </div>

      <p v-if="draftHint" class="vp-hint">{{ draftHint }}</p>
      <p v-if="error" class="vp-error">{{ error }}</p>
      <div v-if="publishing" class="vp-progress"><span :style="{ width: progress + '%' }"></span></div>
      <button type="button" class="vp-submit" :disabled="!canPublish" @click="submit">
        {{ publishing ? `正在发布 ${progress}%` : '发布' }}
      </button>
      <p class="vp-foot">发布后视频会先在本机回显；公开作品会进入视频号推荐。</p>
    </div>

    <VideoPickerSheet
      v-if="pickerVisible"
      :initial-mode="pickerMode"
      :allow-link="false"
      @publish="onPicked"
      @close="pickerVisible = false"
    />
    <VideoTrimSheet
      v-if="trimSource"
      :blob="trimSource.blob"
      :duration-sec="trimSource.durationSec"
      :file-name="trimSource.fileName"
      :size-bytes="trimSource.blob.size"
      @done="onTrimmed"
      @close="trimSource = null"
    />
    <div v-if="toast" class="vp-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.vp-root { background: var(--bg); }
.vp-body { padding: 12px 16px calc(24px + var(--safe-bottom)); }
.vp-step { margin: 0 0 14px; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale)); }
.vp-pick { width: 100%; min-height: 180px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; border: 1px dashed var(--border); border-radius: var(--radius-md); background: var(--surface); color: var(--primary); }
.vp-pick span { color: var(--text); font-size: calc(15px * var(--font-scale)); font-weight: 600; }
.vp-pick small { color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); }
.vp-preview { border: 1px solid var(--row-line); border-radius: var(--radius-md); overflow: hidden; background: var(--surface); }
.vp-preview__video { display: block; width: 100%; max-height: 280px; background: #000; object-fit: contain; }
.vp-preview__meta { display: flex; justify-content: space-between; gap: 8px; padding: 8px 12px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vp-preview__acts { display: flex; gap: 8px; padding: 0 12px 10px; }
.vp-preview__acts button { min-height: 34px; padding: 0 12px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface); color: var(--text-secondary); }
.vp-cover { display: flex; gap: 12px; margin: 14px 0; padding: 12px; border: 1px solid var(--row-line); border-radius: var(--radius-md); background: var(--surface); }
.vp-cover__thumb { flex: 0 0 84px; width: 84px; height: 112px; display: flex; align-items: center; justify-content: center; overflow: hidden; border-radius: var(--radius-xs); background: #23262b; color: var(--text-tertiary); font-size: 11px; text-align: center; }
.vp-cover__thumb img { width: 100%; height: 100%; object-fit: cover; }
.vp-cover__side { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.vp-cover__side strong { font-size: calc(14px * var(--font-scale)); }
.vp-cover__side span { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vp-cover__btn { align-self: flex-start; margin-top: auto; min-height: 32px; padding: 0 10px; display: inline-flex; align-items: center; border: 1px solid var(--border); border-radius: var(--radius-xs); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); cursor: pointer; }
.vp-cover__btn input { display: none; }
.vp-field { display: block; margin: 12px 0 4px; }
.vp-field > span { display: block; margin-bottom: 6px; color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.vp-input, .vp-textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface); color: var(--text); font: inherit; font-size: calc(14px * var(--font-scale)); }
.vp-textarea { resize: vertical; line-height: 1.5; }
.vp-count { color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); text-align: right; }
.vp-topics { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.vp-topics span { padding: 3px 8px; border-radius: var(--radius-pill); background: var(--primary-soft); color: var(--primary); font-size: calc(12px * var(--font-scale)); }
.vp-row { width: 100%; min-height: 48px; margin-top: 14px; padding: 0 12px; display: flex; align-items: center; gap: 8px; border: 0; border-bottom: 1px solid var(--row-line); background: var(--surface); color: var(--text); }
.vp-row span { margin-right: auto; font-size: calc(14px * var(--font-scale)); }
.vp-row b { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); font-weight: 500; }
.vp-vis { display: flex; gap: 8px; padding: 10px 0; }
.vp-vis button { flex: 1; min-height: 38px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface); color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.vp-vis button.is-on { border-color: var(--primary); color: var(--primary); }
.vp-hint { margin: 10px 0 0; color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); }
.vp-error { margin: 10px 0 0; color: var(--danger-ink); font-size: calc(12px * var(--font-scale)); line-height: 1.5; }
.vp-progress { height: 6px; margin-top: 12px; border-radius: 3px; overflow: hidden; background: var(--surface-tint); }
.vp-progress span { display: block; height: 100%; background: var(--primary); transition: width .2s linear; }
.vp-submit { width: 100%; min-height: 48px; margin-top: 18px; border: 0; border-radius: var(--radius-xs); background: var(--primary); color: var(--on-primary); font-size: calc(15px * var(--font-scale)); font-weight: 600; }
.vp-submit:disabled { opacity: .5; }
.vp-foot { margin: 10px 0 0; color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); text-align: center; }
.vp-toast { position: fixed; left: 50%; bottom: calc(90px + var(--safe-bottom)); z-index: 90; transform: translateX(-50%); padding: 8px 14px; border-radius: var(--radius-xs); background: var(--toast-bg); color: var(--toast-ink); font-size: calc(13px * var(--font-scale)); white-space: nowrap; }
</style>