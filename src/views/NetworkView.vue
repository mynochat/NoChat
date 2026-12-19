<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 网络与转话站：只显示自动连接状态，所有转话站由默认池自动连接。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import type { RelayStatus } from '../core/relay'
import { getRelayCount } from '../core/relay-vault'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const status = ref<RelayStatus>(relay.getStatus())
const counts = ref(relay.getStatusCounts())
const relayCount = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

const statusDot = computed(() => {
  if (status.value === 'connected') return 'nc-relay-dot--ok'
  if (status.value === 'partial' || status.value === 'connecting') return 'nc-relay-dot--wait'
  return 'nc-relay-dot--off'
})
const statusText = computed(() => {
  const { online, total } = counts.value
  if (status.value === 'connected') return t('network.status.connected', { online, total })
  if (status.value === 'partial') return t('network.status.partial', { online, total })
  if (status.value === 'connecting') return t('network.status.connecting')
  return t('network.status.offline')
})

function refresh() {
  status.value = relay.getStatus()
  counts.value = relay.getStatusCounts()
  void getRelayCount().then(n => { relayCount.value = n })
}
function retry() {
  relay.reconnect()
  store.configureRelay()
  setTimeout(refresh, 300)
}
onMounted(() => {
  refresh()
  timer = setInterval(refresh, 2000)
})
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('network.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>
    <div class="nc-page__body nc-page__scroll w-body">
      <div class="nc-cellgrp">
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('network.status.label') }}</span>
          <span class="nc-cell__value"><span class="nc-relay-dot" :class="statusDot"></span>{{ statusText }}</span>
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('network.count.label') }}</span>
          <span class="nc-cell__value">{{ t('network.count.value', { n: relayCount }) }}</span>
        </div>
      </div>
      <button class="nc-btn nc-btn--secondary nc-btn--block" @click="retry">{{ t('network.reconnect') }}</button>
    </div>
  </section>
</template>

<style scoped>
.w-body { padding: 16px; }
.nc-header__title { font-size: calc(17px * var(--font-scale)); }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__value { font-size: calc(13px * var(--font-scale)); }
.nc-btn { min-height: 46px; font-size: calc(16px * var(--font-scale)); }
</style>
