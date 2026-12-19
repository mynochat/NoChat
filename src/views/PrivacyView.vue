<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 隐私（设计稿 NC-PC-17 / NC-TAB-17 / 手机版）
//
// 只保留真实接线的两项：显示消息内容预览 / 发送已读回执。
// 开关落本机 localStorage（core/privacy-prefs.ts），切换立即生效并记住：
// 读回执开关真的决定 ChatView 是否发已读回执；预览开关真的决定消息列表是否显示正文。
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import type { MessageKey } from '../i18n/types'
import { PRIVACY_DEFAULTS, readPrivacyPrefs, writePrivacyPrefs, type PrivacyPrefs } from '../core/privacy-prefs'

type WiredPrivacyKey = 'preview' | 'readReceipt'

const router = useRouter()
const { t } = useI18n()

const prefs = ref<PrivacyPrefs>({ ...PRIVACY_DEFAULTS })
const toast = ref('')

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

function toggle(key: WiredPrivacyKey, e: Event) {
  const on = (e.target as HTMLInputElement).checked
  prefs.value = { ...prefs.value, [key]: on }
  writePrivacyPrefs(prefs.value)
  const labels: Record<WiredPrivacyKey, MessageKey> = {
    preview: 'privacy.preview',
    readReceipt: 'privacy.readReceipt',
  }
  flash(`${t(labels[key])}：${t(on ? 'privacy.on' : 'privacy.off')}`)
}

onMounted(() => { prefs.value = readPrivacyPrefs() })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('me.privacy') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll p-body">
      <p class="nc-hint pv-lead">{{ t('privacy.lead') }}</p>

      <div class="pv-group">
        <div class="pv-group__head">
          <span class="pv-group__title">{{ t('privacy.group.msgTitle') }}</span>
          <span class="pv-group__sub">{{ t('privacy.group.msgSub') }}</span>
        </div>
        <div class="nc-cellgrp">
          <div class="nc-cell nc-cell--switch">
            <span class="nc-cell__label">{{ t('privacy.preview') }}</span>
            <label class="nc-switch" @click.stop>
              <input type="checkbox" :checked="prefs.preview" :aria-label="t('privacy.preview')" @change="toggle('preview', $event)" />
              <span class="nc-switch__track"></span>
            </label>
          </div>
          <div class="nc-cell nc-cell--switch">
            <span class="nc-cell__label">{{ t('privacy.readReceipt') }}</span>
            <label class="nc-switch" @click.stop>
              <input type="checkbox" :checked="prefs.readReceipt" :aria-label="t('privacy.readReceipt')" @change="toggle('readReceipt', $event)" />
              <span class="nc-switch__track"></span>
            </label>
          </div>
        </div>
        <p class="nc-hint pv-foot">{{ t('privacy.foot') }}</p>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.p-body { padding: 16px; }
.pv-lead { margin: 0 0 14px; }
.pv-group { margin-bottom: 18px; }
.pv-group__head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0 2px 8px; }
.pv-group__title { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); }
.pv-group__sub { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.pv-foot { margin: 10px 2px 0; }

/* UI 接线批次3：顶栏 / 列表 / 按钮统一走设计 Token */
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-cell--switch { display: flex; align-items: center; }
</style>

