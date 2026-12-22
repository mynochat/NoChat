<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 我的设备（方案 §1.2 路径 E / U2-3）
//
// 任何一端都能进——不再有「只有主设备才能管设备」。
// 老板 2026-12-12：「05-添加设备」这一页废除，没有「添加设备」这个功能，只有扫一扫。
// 所以本页不再有「添加新设备」入口，只留说明：在 PC/平板上打开 NoChat，用本机扫一扫扫它的登录码。
// 唯一动作：「移出」→ 二次确认弹层。
//
// 口径铁律（§6.3，逐字，不许软化）：
//   无中心架构下「移出」= 不再给这台设备同步，不是远程销毁。
//   真要彻底断开，只能重置身份。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import type { DeviceInfo } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()

const toast = ref('')
const confirmTarget = ref<DeviceInfo | null>(null)
const busy = ref(false)

import { dedupeDevices } from '../core/device'
const devices = computed<DeviceInfo[]>(() => dedupeDevices(store.deviceList || [], store.deviceMe))
const activeCount = computed(() => devices.value.filter(d => d.status !== 'removed').length)

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3200)
}

function isMe(d: DeviceInfo) { return !!store.deviceMe && d.id === store.deviceMe }
function isRemoved(d: DeviceInfo) { return d.status === 'removed' }

function deviceDetail(d: DeviceInfo): string {
  const p = d.profile
  if (!p) return ''
  return [p.os, p.arch, p.appVersion ? `NoChat ${p.appVersion}` : '', d.relay?.enabled ? d.relay.name : ''].filter(Boolean).join(' · ')
}

function deviceTime(ts: number) {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function askRemove(d: DeviceInfo) { confirmTarget.value = d }

async function doRemove() {
  const d = confirmTarget.value
  if (!d || busy.value) return
  busy.value = true
  try {
    const ok = await store.removeDevice(d.id)
    confirmTarget.value = null
    if (!ok) { flash(t('device.remove.failed')); return }
    const left = activeCount.value - (isRemoved(d) ? 0 : 1)
    flash(left <= 1 ? t('device.remove.lastOne') : t('device.remove.done'))
  } catch {
    flash(t('device.remove.failed'))
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  try { await store.refresh() } catch { /* 没连上也能看本地清单 */ }
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('me.devices.title') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-card">
        <NcEmptyState
          v-if="!devices.length"
          :title="t('device.empty.title')"
          icon="inbox"
          size="compact"
        />

        <div v-for="d in devices" :key="d.id" class="nc-device" :class="{ 'nc-device--off': isRemoved(d) }">
          <span class="nc-device__icon">
            <NcIcon v-if="d.type === 'phone'" name="phone-device" :size="20" />
            <NcIcon v-else-if="d.type === 'tablet'" name="tablet" :size="20" />
            <NcIcon v-else name="monitor" :size="20" />
          </span>
          <div class="nc-device__body">
            <div class="nc-device__name">
              {{ d.name || t('device.fallbackName') }}
              <span v-if="isMe(d)" class="nc-device__tag">{{ t('device.thisDevice') }}</span>
            </div>
            <div v-if="isRemoved(d)" class="nc-device__time">{{ t('device.removedHint') }}</div>
            <div v-else class="nc-device__time">{{ d.ts ? t('device.lastSeen', { time: deviceTime(d.ts) }) : t('device.neverOnline') }}</div>
            <div v-if="deviceDetail(d)" class="nc-device__detail">{{ deviceDetail(d) }}</div>
          </div>
          <button v-if="!isRemoved(d)" class="nc-btn nc-btn--sm nc-btn--danger" @click="askRemove(d)">{{ t('device.remove') }}</button>
        </div>
      </div>

      <div class="nc-honest nc-u-mt-4">
        <p class="nc-honest__lead">{{ t('device.scanToAdd.title') }}</p>
      </div>
    </div>
    <div v-if="confirmTarget" class="nc-overlay" @click.self="confirmTarget = null">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('device.remove.confirmTitle') }}</div>
        <button class="nc-btn nc-btn--danger-solid nc-btn--block nc-u-mt-4" :disabled="busy" @click="doRemove">
          {{ busy ? t('device.remove.removing') : t('device.remove') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" :disabled="busy" @click="confirmTarget = null">{{ t('common.cancel') }}</button>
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

.nc-device { padding: 12px 16px; border-bottom: 1px solid var(--row-line); }
.nc-device:last-child { border-bottom: 0; }
.nc-device__icon { color: var(--text-secondary); }
.nc-device__detail { margin-top: 2px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.nc-device__time { font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary); }
</style>

