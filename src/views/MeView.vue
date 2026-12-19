<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import { ref, computed, onMounted, onUnmounted, onActivated } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { VERSION } from '../core/update'
import { isP2PRelayEnabled, setP2PRelayEnabled } from '../core/p2p-relay-poc'
import { relay } from '../core/relay'
import { useI18n } from '../i18n/composables/useI18n'
import { areaShort } from '../core/meet-area'
import { deviceType } from '../core/device'

const store = useAppStore()
const router = useRouter()
const isPhone = deviceType() === 'phone'
const { t } = useI18n()
const toast = ref('')
const aboutOpen = ref(false)
const myName = ref('')
const myBio = ref('')
const myAvatar = ref('')
const notifyState = ref('')
const displayNC = computed(() => store.myNC)
const meetBadge = computed(() => store.meetBadge?.total || 0)
const meetSub = computed(() => {
  const st = store.meetStatus
  if (!st || st.status === 'never') return t('meet.sub.never')
  if (st.status === 'offline') return t('meet.sub.offline')
  if (st.status === 'revoked') return t('meet.sub.revoked')
  if (st.status === 'expired') return t('meet.sub.expired')
  const area = areaShort(st.area)
  return st.hours <= 1 ? t('meet.sub.onlineLess', { area }) : t('meet.sub.online', { area, n: st.hours })
})
function openMeet() {
  const status = store.meetStatus?.status
  if (status === 'online') router.push('/meet')
  else router.push('/meet/setup')
}
const relayStatus = ref(relay.getStatus())
const relayCounts = ref(relay.getStatusCounts())
let relayTimer: ReturnType<typeof setInterval> | null = null

const pushOn = computed(() => store.pushAuto)
const pushBusy = ref(false)
async function togglePush() {
  if (pushBusy.value) return
  pushBusy.value = true
  try { await store.setPushAuto(!pushOn.value) } finally { pushBusy.value = false }
}

const p2pOn = ref(true)
async function loadP2P() { p2pOn.value = await isP2PRelayEnabled() }
async function toggleP2P() {
  p2pOn.value = !p2pOn.value
  await setP2PRelayEnabled(p2pOn.value)
}

const relayStatusText = computed(() => {
  const { online, total } = relayCounts.value
  const s = relayStatus.value
  if (s === 'connected') return t('network.status.connected', { online, total })
  if (s === 'partial') return t('network.status.partial', { online, total })
  if (s === 'connecting') return t('network.status.connecting')
  return t('network.status.offline')
})
function refreshNotifyState() {
  if (typeof Notification === 'undefined') { notifyState.value = t('me.notify.unsupportedShort'); return }
  notifyState.value = Notification.permission === 'granted' ? t('me.notify.onDevice')
    : Notification.permission === 'denied' ? t('me.notify.browserOff') : t('common.unset')
}
async function autoEnableNotify() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  try { const ok = await store.requestNotifyPermission(); if (ok) refreshNotifyState() } catch { /* 静默 */ }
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
  } catch { refreshNotifyState(); flash(t('settings.notify.permissionError')) }
}
function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }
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
  void loadP2P()
  autoEnableNotify()
  loadMyProfile()
  relayTimer = setInterval(() => { relayStatus.value = relay.getStatus(); relayCounts.value = relay.getStatusCounts() }, 2000)
})
onUnmounted(() => { if (relayTimer) clearInterval(relayTimer) })
onActivated(() => { loadMyProfile(); void store.meetRefresh() })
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
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/nc')">
          <span class="nc-cell__label">{{ t('me.myNC') }}</span>
          <span class="nc-cell__value">{{ displayNC }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/phrase')">
          <span class="nc-cell__label">{{ t('me.identityCode') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/qr')">
          <span class="nc-cell__label">{{ t('me.myQr') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 设置总入口 / 账号安全 / 隐私 / 设备：审计发现手机端原先无入口 -->
      <div class="nc-cellgrp nc-u-mt-3">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings')">
          <span class="nc-cell__label">设置</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/account/security')">
          <span class="nc-cell__label">账号与安全</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/privacy')">
          <span class="nc-cell__label">隐私</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/devices')">
          <span class="nc-cell__label">我的设备</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 分组二：设置与工具 -->
      <div class="nc-cellgrp">

        <!-- 通知权限（浏览器基础） -->
        <div class="nc-cell" role="button" tabindex="0" @click="enableNotify">
          <span class="nc-cell__label">{{ t('me.notify.title') }}</span>
          <span class="nc-cell__value">{{ notifyState }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <!-- 层 1：来电通知（Web Push） -->
        <div class="nc-cell nc-push-cell">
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
        <div v-if="isPhone" class="nc-cell" role="button" tabindex="0" @click="router.push('/add-friend/scan')">
          <span class="nc-cell__label">{{ t('friend.scan.title') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/appearance')">
          <span class="nc-cell__label">{{ t('me.theme.title') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
          <span class="nc-cell__label">{{ t('settings.language') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <!-- P0-2：通话 TURN 中继 -->
        <!-- P3：用户互助转话站（opt-in，救命备份） -->
        <div class="nc-cell nc-push-cell">
          <span class="nc-cell__label">{{ t('me.p2p.title') }}</span>
          <span class="nc-cell__value">{{ p2pOn ? t('me.p2p.on') : t('me.p2p.off') }}</span>
          <button class="nc-push-switch" :class="{ 'is-on': p2pOn }" :aria-label="t('me.p2p.title')" @click="toggleP2P"><span class="nc-push-switch__dot"></span></button>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/network')">
          <span class="nc-cell__label">{{ t('settings.relayStation') }}</span>
          <span class="nc-cell__value">
            <span v-if="relayStatus === 'connected'" class="nc-relay-dot nc-relay-dot--ok"></span>
            <span v-else-if="relayStatus === 'partial' || relayStatus === 'connecting'" class="nc-relay-dot nc-relay-dot--wait"></span>
            <span v-else class="nc-relay-dot nc-relay-dot--off"></span>
            {{ relayStatusText }}
          </span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 分组三：关于 -->
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="aboutOpen = true">
          <span class="nc-cell__label">{{ t('settings.about') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>
    </div>

    <!-- 关于 -->
    <div v-if="aboutOpen" class="nc-overlay" @click.self="aboutOpen = false">
      <div class="nc-sheet nc-u-center">
        <div class="nc-onboard__brand nc-u-title-primary">{{ t('settings.about') }}</div>
        <p class="nc-hint">{{ t('about.version') }} {{ VERSION }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-2" @click="aboutOpen = false">{{ t('common.close') }}</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 批次2视觉接线 */

.nc-profile-hero { border: 1px solid var(--border); border-radius: 12px; }
.nc-cellgrp .nc-cell { min-height: 52px; }
.nc-push-cell { display: flex; align-items: center; }
.nc-push-switch { width: 44px; height: 26px; margin-left: auto; padding: 0; border: 0; border-radius: 13px; background: var(--border-strong); cursor: pointer; position: relative; transition: background 0.2s; flex: none; }
.nc-push-switch.is-on { background: var(--primary); }
.nc-push-switch__dot { position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: left 0.2s; }
.nc-push-switch.is-on .nc-push-switch__dot { left: 21px; }
.nc-push-gw { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-turn-detail { padding: 12px 16px; background: var(--surface-tint); border-top: 1px solid var(--row-line); }
.nc-turn-row { margin-bottom: 10px; }
.nc-turn-label { display: block; margin-bottom: 4px; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.nc-turn-textarea { min-height: 60px; resize: vertical; font-family: monospace; font-size: calc(12px * var(--font-scale)); }
.nc-turn-actions { display: flex; gap: 8px; }
.nc-turn-result { margin: 8px 0 0; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-turn-hint { margin: 8px 0 0; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); line-height: 1.4; }
.nc-push-test { margin-left: 8px; border: 0; background: transparent; color: var(--primary); font-size: calc(12px * var(--font-scale)); cursor: pointer; flex: none; }


</style>

