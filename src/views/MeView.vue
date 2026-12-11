<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, onActivated } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { checkUpdate, VERSION, type UpdateInfo } from '../core/update'
import { probeNetworkVersion } from '../core/version-beacon'
import { relay } from '../core/relay'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t } = useI18n()
const checking = ref(false)
const updateInfo = ref<UpdateInfo | null>(null)
const toast = ref('')
const aboutOpen = ref(false)
const logoutOpen = ref(false)
const logoutBusy = ref(false)
const myName = ref('')
const myBio = ref('')
const myAvatar = ref('')
const notifyState = ref('')
const displayNC = computed(() => store.myNC)
const relayStatus = ref(relay.getStatus())
const relayCounts = ref(relay.getStatusCounts())
let relayTimer: ReturnType<typeof setInterval> | null = null

// 一级页只显示转话站连通状态，配置一律去 /settings/network，不在「我」里铺开表单。
const relayStatusText = computed(() => {
  const { online, total } = relayCounts.value
  const s = relayStatus.value
  if (s === 'connected') return t('network.status.connected', { online, total })
  if (s === 'partial') return t('network.status.partial', { online, total })
  if (s === 'connecting') return t('network.status.connecting')
  return t('network.status.offline')
})

async function doLogout() {
  logoutBusy.value = true
  try {
    await store.logout()
    logoutOpen.value = false
    router.replace('/')
  } catch { flash(t('me.logoutFail')) }
  finally { logoutBusy.value = false }
}

function refreshNotifyState() {
  if (typeof Notification === 'undefined') { notifyState.value = t('me.notify.unsupportedShort'); return }
  notifyState.value = Notification.permission === 'granted' ? t('me.notify.onDevice')
    : Notification.permission === 'denied' ? t('me.notify.browserOff') : t('common.unset')
}

// 进入「我」页时若浏览器权限还是默认态，主动请求一次（在用户手势链里，拒绝也不打扰）。
async function autoEnableNotify() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  try {
    const ok = await store.requestNotifyPermission()
    if (ok) refreshNotifyState()
  } catch { /* 用户拒绝或浏览器不支持，静默 */ }
}

async function enableNotify() {
  if (typeof Notification === 'undefined') { flash(t('settings.notify.unsupported')); return }
  if (Notification.permission === 'denied') { flash(t('settings.notify.deniedHint')); return }
  if (Notification.permission === 'granted') { flash(t('me.notify.alreadyOn')); return }
  notifyState.value = t('me.notify.applying')
  try {
    const ok = await store.requestNotifyPermission()
    refreshNotifyState()
    flash(ok ? t('settings.notify.on') : t('settings.notify.noPermission'))
  } catch {
    refreshNotifyState()
    flash(t('settings.notify.permissionError'))
  }
}

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

async function doCheck() {
  checking.value = true
  updateInfo.value = await checkUpdate()
  if (!updateInfo.value) {
    updateInfo.value = await new Promise<UpdateInfo | null>(resolve => {
      let done = false
      probeNetworkVersion(info => {
        if (done) return
        done = true
        resolve({ current: VERSION, latest: info.version, url: info.url, hasUpdate: true, source: t('me.network.status', { n: info.signals }) })
      }, 7000)
      setTimeout(() => { if (!done) { done = true; resolve(null) } }, 8000)
    })
  }
  checking.value = false
  if (!updateInfo.value) flash(t('about.check.fail'))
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
  refreshNotifyState()
  autoEnableNotify()
  loadMyProfile()
  relayTimer = setInterval(() => { relayStatus.value = relay.getStatus(); relayCounts.value = relay.getStatusCounts() }, 2000)
})
onUnmounted(() => { if (relayTimer) clearInterval(relayTimer) })
onActivated(() => { loadMyProfile() })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--top"><span class="nc-header__title">{{ t('me.title') }}</span></header>

    <div class="nc-page__body nc-page__scroll nc-me__body">
      <!-- 头像区 = 我的资料；编辑资料仍是独立入口，两者不再互相打架 -->
      <div class="nc-profile-hero nc-u-cursor" @click="router.push('/me/profile')">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="myAvatar" :src="myAvatar" :alt="t('me.avatar')" />
          <template v-else>{{ myName ? myName.slice(0, 1) : t('me.title') }}</template>
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ myName || t('me.title') }}</div>
          <div class="nc-profile-hero__id">{{ displayNC ? `${t('me.nc.label')} · ${displayNC}` : myBio }}</div>
        </div>
      </div>

      <!-- 分组一：身份资料 -->
      <div class="nc-cellgrp nc-u-mt-3">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/profile/edit')">
          <span class="nc-cell__label">{{ t('profile.edit.title') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/nc')">
          <span class="nc-cell__label">{{ t('me.myNC') }}</span>
          <span class="nc-cell__value">{{ displayNC }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/phrase')">
          <span class="nc-cell__label">{{ t('me.identityCode') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/qr')">
          <span class="nc-cell__label">{{ t('me.myQr') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
      </div>

      <!-- 分组二：设置与工具 -->
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="enableNotify">
          <span class="nc-cell__label">{{ t('me.notify.title') }}</span>
          <span class="nc-cell__value">{{ notifyState }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/add-device')">
          <span class="nc-cell__label">{{ t('device.add') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/add-friend/scan')">
          <span class="nc-cell__label">{{ t('friend.scan.title') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/appearance')">
          <span class="nc-cell__label">{{ t('me.theme.title') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
          <span class="nc-cell__label">{{ t('settings.language') }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/network')">
          <span class="nc-cell__label">{{ t('settings.relayStation') }}</span>
          <span class="nc-cell__value">
            <span v-if="relayStatus === 'connected'" class="nc-relay-dot nc-relay-dot--ok"></span>
            <span v-else-if="relayStatus === 'partial' || relayStatus === 'connecting'" class="nc-relay-dot nc-relay-dot--wait"></span>
            <span v-else class="nc-relay-dot nc-relay-dot--off"></span>
            {{ relayStatusText }}
          </span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
      </div>

      <!-- 分组三：关于 -->
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="doCheck">
          <span class="nc-cell__label">{{ t('me.update.check') }}</span>
          <span class="nc-cell__value">{{ checking ? t('about.check.checking') : '' }}</span>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="aboutOpen = true">
          <span class="nc-cell__label">{{ t('settings.about') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <svg class="nc-cell__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
      </div>

      <!-- 分组四：退出 -->
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--danger" role="button" tabindex="0" @click="logoutOpen = true">
          <span class="nc-cell__label">{{ t('me.logout.title') }}</span>
        </div>
      </div>

      <!-- 检查结果：只在有结果时出现，不再铺长文 -->
      <div v-if="updateInfo" class="nc-card nc-u-mt-4">
        <template v-if="updateInfo.hasUpdate">
          <div class="nc-u-title-primary">{{ t('about.check.available', { version: updateInfo.latest }) }}</div>
          <a :href="updateInfo.url" target="_blank" rel="noopener">{{ t('about.download', { version: updateInfo.latest }) }}</a>
        </template>
        <div v-else class="nc-u-success nc-u-strong">{{ t('about.check.latest') }} · v{{ updateInfo.current }}</div>
      </div>
    </div>

    <!-- 关于 -->
    <div v-if="aboutOpen" class="nc-overlay" @click.self="aboutOpen = false">
      <div class="nc-sheet nc-u-center">
        <div class="nc-onboard__brand nc-u-title-primary">{{ t('settings.about') }}</div>
        <p class="nc-hint">{{ t('about.version') }} {{ VERSION }}</p>
        <p class="nc-hint">{{ t('about.e2ee') }} · {{ t('about.e2ee.desc') }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-2" @click="aboutOpen = false">{{ t('common.close') }}</button>
      </div>
    </div>

    <!-- 退出确认 -->
    <div v-if="logoutOpen" class="nc-overlay" @click.self="logoutOpen = false">
      <div class="nc-sheet nc-u-center">
        <div class="nc-sheet__title">{{ t('me.logout.confirmTitle') }}</div>
        <p class="nc-hint">{{ t('me.logoutDesc') }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="logoutBusy" @click="doLogout">
          {{ logoutBusy ? t('lock.logout.busy') : t('lock.logout.confirm') }}
        </button>
        <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-2" :disabled="logoutBusy" @click="logoutOpen = false">{{ t('common.cancel') }}</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>
