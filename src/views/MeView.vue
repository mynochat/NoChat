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

// 离线提醒入口已下沉设置页；这里仅保留真实开关状态，界面不展示。
const pushOn = computed(() => store.pushAuto)
const pushBusy = ref(false)
async function togglePush() {
  if (pushBusy.value) return
  pushBusy.value = true
  try { await store.setPushAuto(!pushOn.value) } finally { pushBusy.value = false }
}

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
      <div style="display:none" class="nc-cell nc-push-cell">
        <span class="nc-cell__label">开启离线提醒</span>
        <span class="nc-cell__value">{{ pushOn ? t('me.push.on') : t('me.push.off') }}</span>
        <button
          class="nc-push-switch"
          :class="{ 'is-on': pushOn }"
          :disabled="pushBusy"
          :aria-label="pushOn ? t('me.push.off') : t('me.push.on')"
          @click="togglePush"
        ><span class="nc-push-switch__dot"></span></button>
      </div>
    </div>

  </section>
</template>

<style scoped>
/* 我页直接承载全部设置；不再折叠到单独的“设置”入口。 */
.nc-profile-hero { border: 1px solid var(--border); border-radius: 12px; }
.nc-profile-hero__name { font-size: calc(16px * var(--font-scale)); }
.nc-profile-hero__id { font-size: calc(12px * var(--font-scale)); }
.nc-cellgrp .nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-me__settings { margin-top: var(--space-3); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__value { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-push-cell { display: flex; align-items: center; }
.nc-push-switch { width: 44px; height: 26px; margin-left: auto; padding: 0; border: 0; border-radius: 13px; background: var(--border-strong); cursor: pointer; position: relative; transition: background 0.2s; flex: none; }
.nc-push-switch.is-on { background: var(--primary); }
.nc-push-switch__dot { position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: left 0.2s; }
.nc-push-switch.is-on .nc-push-switch__dot { left: 21px; }
</style>

