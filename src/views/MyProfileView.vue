<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import { computed, ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { makeNCNumber } from '../core/nc-number'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t } = useI18n()
const displayName = ref('')
const avatar = ref('')
const ncPreview = ref('')
const toast = ref('')

const displayNC = computed(() => store.myNC || ncPreview.value)

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

async function copyNC() {
  if (!displayNC.value) return
  try { await navigator.clipboard.writeText(displayNC.value); flash(t('me.nc.copied')) }
  catch { flash(t('common.copyFail')) }
}

onMounted(() => {
  if (!store.myPub) return
  getProfile(store.myPub).then(p => {
    displayName.value = p?.displayName || ''
    avatar.value = p?.avatar || ''
    if (!store.myNC && !ncPreview.value && store.myPub) {
      // v2：号码=身份公钥的密码学指纹，异步自算，无需用户输入
      makeNCNumber(store.myPub).then(n => { ncPreview.value = n })
    }
  }).catch(() => { /* 还没资料 */ })
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.push('/me')">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('me.profile.title') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll">
      <p class="nc-hint mp-privacy">{{ t('me.profile.privacyHint') }}</p>
      <div class="nc-profile-hero">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="avatar" :src="avatar" :alt="displayName || t('me.title')" />
          <template v-else>{{ (displayName || t('me.title')).slice(0, 1) }}</template>
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ displayName || t('me.title') }}</div>
          <div class="nc-profile-hero__id">{{ displayNC ? t('qr.ncLabel', { nc: displayNC }) : '' }}</div>
        </div>
      </div>

      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="copyNC">
          <span class="nc-cell__label">{{ t('me.nc.label') }}</span>
          <span class="nc-cell__value">{{ displayNC }}</span>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/nc')">
          <span class="nc-cell__label">{{ t('me.ncEntry') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>
      <p class="nc-hint mp-copy-hint">{{ t('me.profile.copyHint') }}</p>
      <button class="nc-btn nc-btn--primary nc-btn--block mp-edit" type="button" @click="router.push('/profile/edit')">
        {{ t('profile.edit.title') }}
      </button>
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

.mp-privacy { margin: 12px 4px 8px; }
.mp-copy-hint { margin: 8px 4px 0; text-align: center; }
.mp-edit { margin-top: 16px; }
.nc-profile-hero { padding: 20px 16px; border-radius: 12px; }
.nc-profile-hero__name { font-size: calc(20px * var(--font-scale)); font-weight: 600; }
.nc-profile-hero__id { font-size: calc(13px * var(--font-scale)); color: var(--text-secondary); }
</style>
