<script setup lang="ts">
// 「我」页（FigCraft NC-029）：资料卡 → 身份资料 → 设置（设置工具 + 更多设置）→ 关于。
// 全部设置平铺可见，不做二级折叠；身份码只在「账号与安全」验证后查看。
import NcIcon from '../components/NcIcon.vue'
import SettingsView from './SettingsView.vue'
import { ref, computed, onMounted, onActivated, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { useI18n } from '../i18n/composables/useI18n'
import { checkUpdate, VERSION } from '../core/update'

const store = useAppStore()
const router = useRouter()
const { t } = useI18n()
const myName = ref('')
const myBio = ref('')
const myAvatar = ref('')
const displayNC = computed(() => store.myNC)

const checking = ref(false)
const toast = ref('')
function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}
async function onCheckUpdate() {
  if (checking.value) return
  checking.value = true
  try {
    const info = await checkUpdate()
    if (info?.hasUpdate) flash(t('about.check.available', { version: info.latest }))
    else if (info) flash(t('about.check.latest'))
    else flash(t('about.check.fail'))
  } catch {
    flash(t('about.check.fail'))
  } finally { checking.value = false }
}

function loadMyProfile() {
  if (!store.myPub) return
  getProfile(store.myPub).then(p => {
    myName.value = p?.displayName || ''
    myAvatar.value = p?.avatar || ''
    myBio.value = p?.bio || ''
  }).catch(() => { /* 还没资料 */ })
}
onMounted(() => {
  loadMyProfile()
  window.addEventListener('nochat:profile-updated', loadMyProfile)
  window.addEventListener('nochat:sync-applied', loadMyProfile)
})
onActivated(loadMyProfile)
onUnmounted(() => {
  window.removeEventListener('nochat:profile-updated', loadMyProfile)
  window.removeEventListener('nochat:sync-applied', loadMyProfile)
})
</script>

<template>
  <section class="nc-page nc-page--form nc-me">
    <header class="nc-header nc-header--top"><span class="nc-header__title">{{ t('me.title') }}</span></header>

    <div class="nc-page__body nc-page__scroll nc-me__body">
      <div class="nc-cellgrp nc-me__hero" role="button" tabindex="0" :aria-label="t('me.editProfile')" @click="router.push('/profile/edit')">
        <span class="nc-avatar nc-avatar--cell nc-me__avatar">
          <img v-if="myAvatar" :src="myAvatar" :alt="t('me.avatar')" />
          <template v-else>{{ myName ? myName.slice(0, 1) : t('me.title') }}</template>
        </span>
        <div class="nc-me__meta">
          <div class="nc-me__name">{{ myName || t('me.title') }}</div>
          <div class="nc-me__id">{{ displayNC ? `${t('me.nc.label')} · ${displayNC}` : myBio }}</div>
        </div>
        <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
      </div>

      <section class="nc-me__sec nc-me__sec--id">
      <div class="nc-section-label">{{ t('me.sec.identity') }}</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/profile/edit')">
          <NcIcon class="nc-cell__ico" name="square-pen" :size="20" />
          <span class="nc-cell__label">{{ t('me.editProfile') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/nc')">
          <NcIcon class="nc-cell__ico" name="at-sign" :size="20" />
          <span class="nc-cell__label">{{ t('me.ncEntry') }}</span>
          <span v-if="displayNC" class="nc-cell__value">{{ displayNC }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/qr')">
          <NcIcon class="nc-cell__ico" name="qr-code" :size="20" />
          <span class="nc-cell__label">{{ t('me.myQr') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>
      </section>

      <section class="nc-me__sec nc-me__sec--set">
        <SettingsView :embedded="true" class="nc-me__settings" />
      </section>

      <section class="nc-me__sec nc-me__sec--about">
      <div class="nc-section-label">{{ t('me.sec.about') }}</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="onCheckUpdate">
          <NcIcon class="nc-cell__ico" name="download" :size="20" />
          <span class="nc-cell__label">{{ t('me.update.check') }}</span>
          <span v-if="checking" class="nc-cell__value">{{ t('about.check.checking') }}</span>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/about')">
          <NcIcon class="nc-cell__ico" name="info" :size="20" />
          <span class="nc-cell__label">{{ t('settings.about') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>
      </section>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 我页直接承载全部设置；不再折叠到单独的“设置”入口。 */
.nc-me__body { padding-bottom: 32px; }
/* 自适应（0.8.26）：PC/平板宽屏用双列：左「身份资料+关于」/ 右「设置」，窗口变窄自动回落单列 */
@media (min-width: 900px) {
  .nc-me__body {
    display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.15fr);
    gap: 0 20px; align-items: start;
    max-width: 1120px; width: 100%; margin: 0 auto; padding: 12px 20px 32px;
    grid-template-areas: "hero hero" "id set" "about set";
  }
  .nc-me__hero { grid-area: hero; }
  .nc-me__sec--id { grid-area: id; }
  .nc-me__sec--set { grid-area: set; }
  .nc-me__sec--about { grid-area: about; }
  .nc-me__sec { min-width: 0; }
  .nc-me__body .nc-cell { min-height: 50px; }
  :global(.nc-shell__detail--center > .nc-page.nc-me) { max-width: none; border-left: 0; border-right: 0; background: var(--bg-subtle, #f7f7f9); }
}
.nc-page--form .nc-me__body { padding-left: 16px; padding-right: 16px; }
.nc-me__hero {
  display: flex; align-items: center; gap: 12px; min-height: 72px; padding: 12px 14px; cursor: pointer;
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
}
.nc-me__hero:active { background: var(--surface-tint); }
.nc-me__avatar { flex: none; }
.nc-me__meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.nc-me__name { font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-me__id { font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-section-label { margin: 16px 0 8px; padding: 0 4px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { display: inline-flex; align-items: center; gap: 4px; color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-me__settings { display: block; }
</style>
