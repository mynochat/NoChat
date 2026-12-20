<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 我的NC号：号码由身份公钥自动生成，进入页面即静默公布，用户不需要点“公布”。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const nc = computed(() => store.myNC || '')
const busy = ref(false)
const error = ref('')
const toast = ref('')
let alive = true

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

async function publish() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await store.setNCNumber()
  } catch (e) {
    if (!alive) return
    const msg = e instanceof Error ? e.message : ''
    error.value = msg.includes('转话站') || msg.includes('网络')
      ? t('nc.saveOffline')
      : (msg || t('nc.saveFail'))
  } finally {
    if (alive) busy.value = false
  }
}

async function copy() {
  if (!nc.value) return
  try { await navigator.clipboard.writeText(nc.value); flash(t('me.nc.copied')) }
  catch { flash(t('common.copyFail')) }
}

onMounted(() => { void publish() })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('nc.v2.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll n-body">
      <div class="n-ncshow" role="button" tabindex="0" :aria-label="t('me.nc.copied')" @click="copy">
        <div class="n-ncshow__num">{{ nc || '—' }}</div>
        <div class="n-ncshow__hint">{{ busy ? t('me.nc.publishing') : t('nc.v2.tapCopy') }}</div>
      </div>
      <p v-if="error" class="nc-hint nc-warn n-error" role="alert">{{ error }}</p>
      <button v-if="error && !busy" class="nc-btn nc-btn--primary nc-btn--block n-save" @click="publish">
        {{ t('common.retry') }}
      </button>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.n-body { padding: 16px; }
.n-ncshow {
  text-align: center; padding: 28px 16px; margin-bottom: 12px;
  background: var(--surface); border: 1px solid var(--row-line); border-radius: 12px;
  cursor: pointer; user-select: all;
}
.n-ncshow__num {
  font-size: calc(30px * var(--font-scale)); font-weight: 700; letter-spacing: 3px;
  color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-all;
}
.n-ncshow__hint { margin-top: 10px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.n-error { margin: 12px 0; }
.n-save { min-height: 48px; }
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
</style>