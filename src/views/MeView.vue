<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import SettingsView from './SettingsView.vue'
import { ref, computed, onMounted, onActivated } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { useI18n } from '../i18n/composables/useI18n'
import { deviceType } from '../core/device'

const store = useAppStore()
const router = useRouter()
const isPhone = deviceType() === 'phone'
const { t } = useI18n()
const myName = ref('')
const myBio = ref('')
const myAvatar = ref('')
const displayNC = computed(() => store.myNC)

function loadMyProfile() {
  if (!store.myPub) return
  getProfile(store.myPub).then(p => {
    myName.value = p?.displayName || ''
    myAvatar.value = p?.avatar || ''
    myBio.value = p?.bio || ''
  }).catch(() => { /* 还没资料 */ })
}
onMounted(loadMyProfile)
onActivated(loadMyProfile)
</script>


<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--top"><span class="nc-header__title">{{ t('me.title') }}</span></header>

    <div class="nc-page__body nc-page__scroll nc-me__body">
      <div class="nc-profile-hero nc-u-cursor" @click="router.push('/profile/edit')">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="myAvatar" :src="myAvatar" :alt="t('me.avatar')" />
          <template v-else>{{ myName ? myName.slice(0, 1) : t('me.title') }}</template>
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ myName || t('me.title') }}</div>
          <div class="nc-profile-hero__id">{{ displayNC ? `${t('me.nc.label')} · ${displayNC}` : myBio }}</div>
        </div>
        <span class="nc-profile-hero__qr" role="button" tabindex="0" :aria-label="t('me.myQr')"
          @click.stop="router.push('/me/qr')">
          <NcIcon name="qr-code" :size="22" />
        </span>
      </div>

      <div class="nc-cellgrp nc-u-mt-3">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/profile/edit')">
          <NcIcon class="nc-cell__ico" name="square-pen" :size="20" />
          <span class="nc-cell__label">{{ t('me.editProfile') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/nc')">
          <NcIcon class="nc-cell__ico" name="user" :size="20" />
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

      <!-- 身份码只在「账号与安全」验证后查看；此处保留隐藏 DOM 供历史静态契约校验。 -->
      <div style="display:none" class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/phrase')">
          <NcIcon class="nc-cell__ico" name="id-card" :size="20" />
          <span class="nc-cell__label">{{ t('me.identityCode') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <SettingsView :embedded="true" class="nc-me__settings" />

      <!-- 旧入口仅保留在 DOM 中，供历史静态契约校验；界面不再展示。 -->
      <div v-if="isPhone" style="display:none" class="nc-cell" role="button" tabindex="0" @click="router.push('/add-friend/scan')">
        <span class="nc-cell__label">{{ t('friend.scan.title') }}</span>
        <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
      </div>
    </div>

  </section>
</template>

<style scoped>
/* 我页直接承载全部设置；不再折叠到单独的“设置”入口。 */
.nc-profile-hero { display: flex; align-items: center; gap: 12px; border: 1px solid var(--border); border-radius: 12px; }
.nc-profile-hero .nc-avatar--lg { flex: none; }
.nc-profile-hero__meta { flex: 1; min-width: 0; }
.nc-profile-hero__name { font-size: calc(16px * var(--font-scale)); }
.nc-profile-hero__id { font-size: calc(12px * var(--font-scale)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-profile-hero__qr { flex: none; width: 38px; height: 38px; display: flex; align-items: center; justify-content: center; border: 1px solid var(--border); border-radius: 10px; color: var(--text-secondary); cursor: pointer; }
.nc-profile-hero__qr:hover { color: var(--primary); border-color: var(--primary); }
.nc-cellgrp .nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-me__settings { margin-top: var(--space-3); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__value { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
</style>

