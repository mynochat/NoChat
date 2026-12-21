<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import { ref, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { loadImage, cropAvatar, coverSize, type CoverSize } from '../core/avatar'
import { saveMyProfileSnapshot } from '../core/profile-cache'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()
const displayName = ref('')
const realName = ref('')
const bio = ref('')
const avatar = ref('')
const busy = ref(false)
const toast = ref('')

// ---- 头像裁切 ----
const VIEW = 280 // 裁切框屏幕边长 px
const cropOpen = ref(false)
const srcImg = ref<HTMLImageElement | null>(null)
const base = ref<CoverSize>({ w: 0, h: 0 }) // 图片等比铺满框时的绘制宽高
const scale = ref(1)     // 用户缩放倍数（>=1）
const dx = ref(0)        // 绘制图左上角相对框的偏移
const dy = ref(0)
const dragging = ref(false)
let startX = 0, startY = 0, startDx = 0, startDy = 0

// 当前实际绘制宽高 = 基础宽高 × 缩放，始终保持原图比例
const dispW = () => base.value.w * scale.value
const dispH = () => base.value.h * scale.value

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

function clampOffset() {
  // 限制拖动范围，图片始终盖住裁切框，不留白边
  dx.value = Math.min(0, Math.max(VIEW - dispW(), dx.value))
  dy.value = Math.min(0, Math.max(VIEW - dispH(), dy.value))
}

async function onAvatar(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const img = await loadImage(file)
    srcImg.value = img
    base.value = coverSize(img, VIEW)
    scale.value = 1
    dx.value = (VIEW - base.value.w) / 2
    dy.value = (VIEW - base.value.h) / 2
    clampOffset()
    cropOpen.value = true
  } catch { flash(t('profile.imageFail')) }
}

function onScale(e: Event) {
  const prev = scale.value
  scale.value = Number((e.target as HTMLInputElement).value)
  // 以裁切框中心为锚点缩放，保持居中观感
  const center = VIEW / 2
  dx.value = center - (center - dx.value) * (scale.value / prev)
  dy.value = center - (center - dy.value) * (scale.value / prev)
  clampOffset()
}

function pointerDown(e: PointerEvent) {
  dragging.value = true
  startX = e.clientX; startY = e.clientY
  startDx = dx.value; startDy = dy.value
  ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
}
function pointerMove(e: PointerEvent) {
  if (!dragging.value) return
  dx.value = startDx + (e.clientX - startX)
  dy.value = startDy + (e.clientY - startY)
  clampOffset()
}
function pointerUp() { dragging.value = false }

function confirmCrop() {
  if (!srcImg.value) return
  avatar.value = cropAvatar(srcImg.value, 256, VIEW, dispW(), dispH(), dx.value, dy.value)
  cropOpen.value = false
  flash(t('profile.cropped'))
}

async function save() {
  busy.value = true
  try {
    // 本机快照先落盘：下次进圈子/聊天立即显示，不等 relay。
    await saveMyProfileSnapshot({ displayName: displayName.value.trim(), avatar: avatar.value, bio: bio.value })
    await store.updateProfile({
      displayName: displayName.value.trim(),
      realName: realName.value.trim(),
      bio: bio.value.trim(),
      avatar: avatar.value
    })
    flash(t('profile.saved'))
    setTimeout(() => router.back(), 600)
  } catch { flash(t('contacts.remarkFail')) }
  finally { busy.value = false }
}

onMounted(async () => {
  try {
    const p = await getProfile(store.myPub)
    if (p) {
      displayName.value = p.displayName || ''
      realName.value = p.realName || ''
      bio.value = p.bio || ''
      avatar.value = p.avatar || ''
    }
  } catch { /* 首次编辑无资料 */ }
  window.addEventListener('pointerup', pointerUp)
})
onUnmounted(() => window.removeEventListener('pointerup', pointerUp))
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('profile.edit.title') }}</span>
      <button class="nc-btn nc-btn--primary nc-btn--sm nc-u-ml-auto" :disabled="busy" @click="save">{{ busy ? t('common.saving') : t('common.save') }}</button>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-card">
        <div class="nc-u-flex nc-u-gap-4 nc-u-mb-5">
          <span class="nc-avatar nc-avatar--lg">
            <img v-if="avatar" :src="avatar" :alt="t('me.avatar')" />
            <template v-else>{{ (displayName || t('me.title')).slice(0, 1) }}</template>
          </span>
          <label class="nc-btn nc-btn--secondary nc-btn--sm nc-u-cursor">
            {{ t('profile.pickAvatar') }}
            <input type="file" accept="image/*" class="nc-u-hidden" @change="onAvatar" />
          </label>
        </div>

        <div class="nc-field">
          <label class="nc-label">{{ t('profile.nickname') }}</label>
          <input v-model="displayName" class="nc-input" :placeholder="t('profile.nicknamePlaceholder')" />
        </div>
        <div class="nc-field">
          <label class="nc-label">{{ t('profile.realName') }}</label>
          <input v-model="realName" class="nc-input" :placeholder="t('profile.optional')" />
        </div>
        <div class="nc-field">
          <label class="nc-label">{{ t('profile.bio') }}</label>
          <input v-model="bio" class="nc-input" :placeholder="t('profile.bioPlaceholder')" />
        </div>
        <p class="nc-hint nc-u-hint-flush">{{ t('profile.honest') }}</p>
      </div>
    </div>

    <!-- 头像裁切弹层 -->
    <div v-if="cropOpen" class="nc-overlay nc-overlay--center" @click.self="cropOpen = false">
      <div class="nc-crop">
        <div class="nc-sheet__title">{{ t('profile.crop.title') }}</div>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">{{ t('profile.crop.hint') }}</p>
        <div class="nc-crop__stage" :style="{ width: VIEW + 'px', height: VIEW + 'px' }"
             @pointerdown="pointerDown" @pointermove="pointerMove">
          <img v-if="srcImg" :src="srcImg.src" :alt="t('profile.crop.alt')" draggable="false"
               :style="{ position:'absolute', left: dx+'px', top: dy+'px', width: dispW()+'px', height: dispH()+'px', maxWidth:'none', userSelect:'none' }" />
          <div class="nc-crop__frame"></div>
        </div>
        <div class="nc-crop__zoom">
          <span>{{ t('profile.crop.smaller') }}</span>
          <input type="range" min="1" max="3" step="0.01" :value="scale" @input="onScale" />
          <span>{{ t('profile.crop.bigger') }}</span>
        </div>
        <div class="nc-btn-stack nc-u-mt-4">
          <button class="nc-btn nc-btn--primary nc-btn--block" @click="confirmCrop">{{ t('profile.crop.use') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block" @click="cropOpen = false">{{ t('profile.crop.retake') }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* UI 接线批次3：顶栏 / 列表 / 按钮统一走设计 Token */
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-choice { display: block; width: 100%; min-height: 46px; margin-top: 8px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); color: var(--text); font-size: calc(16px * var(--font-scale)); font-weight: 600; text-align: center; cursor: pointer; font-family: inherit; }
.nc-choice--on { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-dev-lead { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-input, .nc-textarea { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
.nc-sheet { border-radius: 12px; border: 1px solid var(--border); }

.nc-input, .nc-textarea { min-height: 46px; border-radius: 8px; }
</style>
