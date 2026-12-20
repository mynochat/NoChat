<script setup lang="ts">
// 遇见 · 交友设置：自动读取设备定位并映射为预设四级区域；只保存粗略地区，不保存精确坐标。
import NcIcon from '../components/NcIcon.vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { locateCurrentArea } from '../core/meet-location'
import { loadImage, cropAvatar, coverSize, type CoverSize } from '../core/avatar'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const area = ref('')
const alias = ref('')
const avatar = ref('')
const bio = ref('')
const tags = ref<string[]>([])
const tagDraft = ref('')
const toast = ref('')
const busy = ref(false)
const avatarInput = ref<HTMLInputElement | null>(null)
const locating = ref(false)
const locateFailed = ref(false)
const confirmAction = ref<'' | 'revoke' | 'close'>('')

// 遇见头像裁切：与资料编辑同一套拖动/缩放，所见即所得，导出 256 方图。
const VIEW = 280
const cropOpen = ref(false)
const srcImg = ref<HTMLImageElement | null>(null)
const base = ref<CoverSize>({ w: 0, h: 0 })
const scale = ref(1)
const dx = ref(0)
const dy = ref(0)
const dragging = ref(false)
let startX = 0, startY = 0, startDx = 0, startDy = 0
const dispW = () => base.value.w * scale.value
const dispH = () => base.value.h * scale.value
function clampOffset() {
  dx.value = Math.min(0, Math.max(VIEW - dispW(), dx.value))
  dy.value = Math.min(0, Math.max(VIEW - dispH(), dy.value))
}
function onScale(e: Event) {
  const prev = scale.value
  scale.value = Number((e.target as HTMLInputElement).value)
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

const status = computed(() => store.meetStatus)
const online = computed(() => status.value?.status === 'online')
const expired = computed(() => status.value?.status === 'expired')
const hasCard = computed(() => !!status.value?.card)
const badge = computed(() => store.meetBadge?.total || 0)
const displayArea = computed(() => area.value ? area.value.replace(/-/g, ' ') : '')
const canPublish = computed(() => !!area.value && !!alias.value.trim())

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

onMounted(async () => {
  area.value = store.meetArea || ''
  // 进入即读取设备粗略位置并写回本机，不再让用户手动选国家/省/市/区县。
  void useMyLocation()
  await store.meetRefresh()
  const card = status.value?.card
  if (card) {
    alias.value = card.alias
    avatar.value = card.avatar
    bio.value = card.bio
    tags.value = [...card.tags]
  }
  window.addEventListener('pointerup', pointerUp)
})
onUnmounted(() => window.removeEventListener('pointerup', pointerUp))

async function useMyLocation() {
  if (locating.value) return
  locating.value = true
  locateFailed.value = false
  try {
    const located = await locateCurrentArea()
    if (!located.area) throw new Error('unmapped-area')
    area.value = located.area
    try { await store.meetSetArea(located.area) } catch { /* 已有地区在内存中，发布时会再带上 */ }
  } catch {
    locateFailed.value = true
  } finally {
    locating.value = false
  }
}

function addTag() {
  const v = tagDraft.value.trim().slice(0, 12)
  if (!v) return
  if (tags.value.length >= 5) { flash(t('meet.setup.tagsMax')); return }
  if (!tags.value.includes(v)) tags.value.push(v)
  tagDraft.value = ''
}
function removeTag(tag: string) { tags.value = tags.value.filter(x => x !== tag) }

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

async function publish() {
  if (busy.value) return
  if (!area.value) { flash(t('meet.setup.needArea')); return }
  if (!alias.value.trim()) { flash(t('meet.setup.needAlias')); return }
  busy.value = true
  try {
    const ok = await store.meetPublish({ alias: alias.value.trim(), avatar: avatar.value, bio: bio.value.trim(), tags: tags.value, area: area.value })
    if (!ok) { flash(t('meet.setup.fail')); return }
    flash(hasCard.value ? t('meet.setup.updated') : t('meet.setup.onlineOk', { area: area.value.split('-').slice(-1)[0] }))
    setTimeout(() => router.push('/meet'), 350)
  } catch { flash(t('meet.setup.fail')) }
  finally { busy.value = false }
}

function askRevoke() { confirmAction.value = 'revoke' }
function askClose() { confirmAction.value = 'close' }

async function doConfirm() {
  const action = confirmAction.value
  confirmAction.value = ''
  if (!action) return
  try {
    const ok = action === 'revoke' ? await store.meetRevoke() : await store.meetClose()
    if (!ok) { flash(t('meet.setup.failAction')); return }
    flash(action === 'revoke' ? t('meet.setup.revoked') : t('meet.setup.closed'))
    setTimeout(() => router.push('/me'), 350)
  } catch { flash(t('meet.setup.failAction')) }
}
</script>

<template>
  <section class="nc-page nc-page--form nc-meet-setup">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="nc-header__title">{{ t('meet.setup.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div v-if="expired" class="nc-meet-setup__expired">
      {{ t('meet.setup.expiredBanner') }}
      <span v-if="status?.activeChats" class="nc-meet-setup__expired-sub">{{ t('meet.setup.chatNotice', { n: status.activeChats }) }}</span>
    </div>

    <div class="nc-page__body nc-page__scroll nc-meet-setup__body">
      <!-- #1093：页眉不放图标；收件箱入口改为页内行 -->
      <button
        v-if="badge || status?.activeChats || status?.pendingHellos"
        type="button"
        class="nc-meet-setup__inboxrow"
        @click="router.push('/meet/hellos')"
      >
        <span class="nc-meet-setup__inboxrow-label">{{ t('meet.setup.inbox') }}</span>
        <span v-if="badge" class="nc-meet-badge">{{ badge > 99 ? '99+' : badge }}</span>
        <NcIcon name="chevron-right" :size="14" />
      </button>
      <section class="nc-meet-setup__block">
        <button type="button" class="nc-meet-setup__place" :disabled="locating" @click="useMyLocation">
          <span class="nc-meet-setup__place-pin" aria-hidden="true"><NcIcon name="location" :size="20" /></span>
          <span class="nc-meet-setup__place-meta">
            <span class="nc-meet-setup__place-label">{{ t('meet.setup.location') }}</span>
            <span class="nc-meet-setup__place-value" :class="{ 'is-muted': !area }">
              {{ locating ? t('meet.setup.locating') : (area ? displayArea : (locateFailed ? t('meet.setup.locateFail') : t('meet.setup.locating'))) }}
            </span>
          </span>
          <span v-if="locating" class="nc-meet-setup__spinner" aria-hidden="true"><NcIcon name="loader-circle" :size="18" /></span>
        </button>
      </section>

      <section class="nc-meet-setup__block">
        <h2 class="nc-meet-setup__h">{{ t('meet.setup.profile') }}</h2>
        <div class="nc-meet-setup__avatar-row">
          <label class="nc-meet-setup__avatar">
            <img v-if="avatar" :src="avatar" :alt="t('meet.setup.profile')" />
            <NcIcon v-else name="user" :size="30" />
            <input ref="avatarInput" type="file" accept="image/*" @change="onAvatar" />
          </label>
          <div class="nc-meet-setup__avatar-tip">
            <button type="button" class="nc-meet-setup__pick" @click="avatarInput?.click()">{{ t('meet.setup.pickAvatar') }}</button>
          </div>
        </div>

        <input v-model="alias" class="nc-input" maxlength="24" :placeholder="t('meet.setup.aliasPlaceholder')" />
        <textarea v-model="bio" class="nc-input nc-meet-setup__bio" maxlength="60" :placeholder="t('meet.setup.bioPlaceholder')"></textarea>

        <div class="nc-meet-setup__tags">
          <span v-for="tag in tags" :key="tag" class="nc-meet-setup__tag">
            {{ tag }}
            <button type="button" :aria-label="t('common.delete')" @click="removeTag(tag)"><NcIcon name="x" :size="14" /></button>
          </span>
        </div>
        <input
          v-model="tagDraft"
          class="nc-input"
          maxlength="12"
          :placeholder="t('meet.setup.tagPlaceholder')"
          :disabled="tags.length >= 5"
          @keyup.enter="addTag"
        />
        <p v-if="tags.length >= 5" class="nc-hint">{{ t('meet.setup.tagsMax') }}</p>
      </section>

      <section class="nc-meet-setup__block">
        <button
          class="nc-btn nc-btn--primary nc-btn--block"
          :class="{ 'nc-btn--muted': !canPublish }"
          :disabled="busy"
          @click="publish"
        >{{ busy ? t('common.loading') : (hasCard ? t('meet.setup.update') : t('meet.setup.online')) }}</button>
        <button v-if="hasCard && (online || expired)" type="button" class="nc-meet-setup__link" @click="askRevoke">{{ t('meet.setup.revoke') }}</button>
        <button v-if="hasCard" type="button" class="nc-meet-setup__link nc-meet-setup__link--danger" @click="askClose">{{ t('meet.setup.close') }}</button>
      </section>
    </div>

    <div v-if="confirmAction" class="nc-modal-scrim" @click.self="confirmAction = ''">
      <div class="nc-modal">
        <p class="nc-modal__text">{{ confirmAction === 'revoke' ? t('meet.setup.revokeConfirm') : t('meet.setup.closeConfirm') }}</p>
        <div class="nc-modal__actions">
          <button class="nc-btn nc-btn--ghost" @click="confirmAction = ''">{{ t('common.cancel') }}</button>
          <button class="nc-btn nc-btn--primary" @click="doConfirm">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>

    <!-- 头像裁切（与资料编辑一致）：拖动 + 双指/滑块缩放 -->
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
.nc-meet-setup__inboxrow { display: flex; align-items: center; gap: 8px; width: 100%; margin-top: var(--space-4); padding: 12px var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); color: var(--text); font-size: var(--font-sm); font-family: inherit; text-align: left; cursor: pointer; }
.nc-meet-setup__inboxrow-label { flex: 1; min-width: 0; }
.nc-meet-setup__inboxrow .nc-meet-badge { position: static; }
.nc-meet-badge { position: absolute; top: 4px; right: 2px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--primary); color: var(--on-primary); font-size: calc(10px * var(--font-scale)); line-height: 16px; text-align: center; }
.nc-meet-setup__expired { flex: none; margin: var(--space-3) var(--space-4) 0; padding: var(--space-3); border-radius: var(--radius-sm); background: #fff8e5; color: #7a5b00; font-size: var(--font-sm); }
.nc-meet-setup__expired-sub { display: block; margin-top: 4px; color: var(--text-tertiary); font-size: var(--font-xs); }
.nc-meet-setup__body { padding: 0 var(--space-4) var(--space-8); }
.nc-meet-setup__block { margin-top: var(--space-5); }
.nc-meet-setup__h { display: flex; align-items: center; gap: 6px; margin: 0 0 var(--space-3); color: var(--text-secondary); font-size: var(--font-sm); font-weight: 500; }
.nc-meet-setup__place { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 64px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); font-family: inherit; text-align: left; cursor: pointer; }
.nc-meet-setup__place:active { background: var(--bg-subtle); }
.nc-meet-setup__place:disabled { cursor: default; }
.nc-meet-setup__place-pin { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 10px; background: var(--primary-soft); color: var(--primary); }
.nc-meet-setup__place-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.nc-meet-setup__place-label { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.nc-meet-setup__place-value { font-size: calc(15px * var(--font-scale)); color: var(--text); line-height: 1.4; word-break: break-word; }
.nc-meet-setup__place-value.is-muted { color: var(--text-secondary); }
.nc-meet-setup__spinner { flex: none; display: inline-flex; color: var(--text-tertiary); animation: nc-meet-spin 0.9s linear infinite; }
@keyframes nc-meet-spin { to { transform: rotate(360deg); } }
.nc-meet-setup__avatar-row { display: flex; align-items: center; gap: var(--space-4); margin-bottom: var(--space-3); }
.nc-meet-setup__avatar { position: relative; width: 72px; height: 72px; border: 1px solid var(--border); border-radius: 16px; overflow: hidden; display: inline-flex; align-items: center; justify-content: center; background: var(--surface-tint); color: var(--text-tertiary); cursor: pointer; }
.nc-meet-setup__avatar img { width: 100%; height: 100%; object-fit: cover; }
.nc-meet-setup__avatar input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.nc-meet-setup__pick { border: 0; background: transparent; color: var(--primary); font-size: var(--font-xs); cursor: pointer; padding: 0; }
.nc-meet-setup__bio { min-height: 72px; margin-top: var(--space-2); resize: none; }
.nc-meet-setup__tags { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: var(--space-3) 0; }
.nc-meet-setup__tag { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; background: var(--primary-soft); color: var(--primary); font-size: var(--font-xs); }
.nc-meet-setup__tag button { border: 0; background: transparent; color: var(--primary); font-size: calc(14px * var(--font-scale)); line-height: 1; cursor: pointer; }
.nc-meet-setup__link { display: block; margin: var(--space-3) auto 0; border: 0; background: transparent; color: var(--text-secondary); font-size: var(--font-sm); cursor: pointer; }
.nc-meet-setup__link--danger { color: var(--danger); }
.nc-btn--muted { opacity: .55; }
.nc-modal__title { margin: 0; font-size: var(--font-lg); color: var(--text); text-align: center; }
</style>
