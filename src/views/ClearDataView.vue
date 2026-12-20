<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 清除本机数据（02 篇 §3.2 第 59 条 · A-3 唯一删数据入口）
//
// 与「退出登录」的区别（S50 / 01 篇）：退出只锁界面、记录保留；
// 这里是**唯一**会真的删掉本机聊天记录、通讯录和身份的地方。
// 因此必须走完三步才允许动手：
//   1. 先把 12 词身份码抄下来（不抄就没法把号找回来）；
//   2. 勾选「我抄好了」；
//   3. 手动输入「清除」两个字（二次确认）。
// 三步缺一步按钮都是禁用的——不是弹个确认框就算数。
import { ref, computed, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()

const step = ref<1 | 2 | 3>(1)
const words = ref<string[]>([])
const busy = ref(false)
const error = ref('')
/** 读取身份码失败态（设计稿 NC-277 error 读取失败）：留在 step1，给「重试」「回到入口」两个出口 */
const readFailed = ref(false)
const copied = ref(false)
const acked = ref(false)
const typed = ref('')
const toast = ref('')

const canClear = computed(() => acked.value && typed.value.trim() === t('clear.confirmWord') && words.value.length === 12)

function flash(msg: string) { toast.value = msg; setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3200) }

async function showPhrase() {
  busy.value = true
  error.value = ''
  readFailed.value = false
  try {
    const p = await store.revealPhrase()
    words.value = p.split(' ')
    step.value = 2
  } catch {
    readFailed.value = true
    error.value = t('clear.phrase.readError')
  } finally { busy.value = false }
}

async function copyAll() {
  try {
    await navigator.clipboard.writeText(words.value.join(' '))
    copied.value = true
    setTimeout(() => { copied.value = false }, 3000)
  } catch {
    error.value = t('clear.phrase.copyError')
  }
}

async function doClear() {
  if (!canClear.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    words.value = []
    await store.clearData()
    step.value = 3
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('clear.fail')
  } finally { busy.value = false }
}

onUnmounted(() => { words.value = [] })
</script>

<template>
  <section class="nc-page">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('clear.title') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4 nc-u-mt-4">
      <!-- 第 3 步：清除成功（设计稿 NC-277 清除成功态） -->
      <template v-if="step === 3">
        <div class="nc-clear-done">
          <div class="nc-clear-done__ico"><NcIcon name="check" :size="30" /></div>
          <h2 class="nc-dev-lead">{{ t('clear.doneTitle') }}</h2>
          <p class="nc-hint nc-u-hint-flush">{{ t('clear.doneDesc') }}</p>
        </div>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="router.replace('/identity')">{{ t('clear.doneBack') }}</button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.replace('/identity')">{{ t('clear.backToEntry') }}</button>
      </template>

      <!-- 第 1 步：先抄身份码 -->
      <template v-else-if="step === 1">
        <template v-if="readFailed">
          <div class="nc-clear-fail" role="alert">
            <h2 class="nc-dev-lead">{{ t('clear.phrase.readError') }}</h2>
            <p class="nc-hint nc-u-hint-flush">{{ t('clear.readFailHint') }}</p>
          </div>
          <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="busy" @click="showPhrase">{{ busy ? t('clear.step1.reading') : t('common.retry') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.replace('/identity')">{{ t('clear.backToEntry') }}</button>
        </template>
        <template v-else>
        <h2 class="nc-dev-lead">{{ t('clear.step1.lead') }}</h2>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-4">
          {{ t('clear.step1.desc') }}
        </p>

        <div class="nc-warning-box nc-u-mb-4">
          {{ t('clear.step1.warn') }}
        </div>

        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="busy" @click="showPhrase">
          {{ busy ? t('clear.step1.reading') : t('clear.step1.reveal') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.back()">
          {{ t('clear.step1.later') }}
        </button>
        </template>
      </template>

      <!-- 第 2 步：抄下来 + 二次确认 -->
      <template v-else>
        <h2 class="nc-dev-lead">{{ t('clear.step2.lead') }}</h2>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-4">
          {{ t('clear.step2.copyHint', { confirmWord: t('clear.confirmWord') }) }}
        </p>

        <div class="nc-phrase">
          <div v-for="(w, i) in words" :key="i" class="nc-phrase__word">
            <span class="nc-phrase__no">{{ String(i + 1).padStart(2, '0') }}</span><span>{{ w }}</span>
          </div>
        </div>
        <button class="nc-btn nc-btn--secondary nc-btn--block" @click="copyAll">
          {{ copied ? t('clear.step2.copied') : t('identity.code.copy') }}
        </button>
        <p class="nc-warning-copy">{{ t('clear.step2.offlineHint') }}</p>

        <label class="nc-check nc-check--strong nc-u-mt-4">
          <input v-model="acked" type="checkbox" />
          <span>{{ t('clear.step2.acked') }}</span>
        </label>

        <div class="nc-field">
          <label class="nc-label">{{ t('clear.step2.typeHint', { confirmWord: t('clear.confirmWord') }) }}</label>
          <input v-model="typed" class="nc-input" type="text" :placeholder="t('clear.confirmWord')"
            autocomplete="off" spellcheck="false" />
        </div>

        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--danger-solid nc-btn--block nc-u-mt-3" :disabled="!canClear || busy" @click="doClear">
          {{ busy ? t('clear.step2.clearing') : t('clear.step2.clearAll') }}
        </button>
        <p v-if="busy" class="nc-hint nc-u-mt-2 nc-clear-busy" role="status" aria-live="polite">{{ t('clear.step2.busyStatus') }}</p>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.back()">{{ t('common.cancel') }}</button>

        <div class="nc-honest nc-u-mt-5">
          <p class="nc-honest__lead">{{ t('clear.honest.lead') }}</p>
          <p>{{ t('clear.honest.local') }}</p>
          <p>{{ t('clear.honest.otherDevices') }}</p>
          <p>{{ t('clear.honest.return') }}</p>
          <p>{{ t('clear.honest.logout') }}</p>
        </div>
      </template>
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

.nc-phrase { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.nc-phrase__word { min-height: 48px; padding: 0 6px; border-radius: 8px; background: var(--bg-subtle); color: var(--text); display: flex; align-items: center; justify-content: center; gap: 4px; font-size: calc(15px * var(--font-scale)); }
.nc-phrase__no { display: none; }
.nc-field .nc-input { min-height: 46px; }
.nc-clear-done { padding: 40px 12px 24px; text-align: center; }
.nc-clear-done__ico { width: 64px; height: 64px; margin: 0 auto 16px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: calc(30px * var(--font-scale)); color: var(--on-primary, #fff); background: var(--primary); }
.nc-clear-fail { margin-bottom: 16px; }
.nc-clear-busy { text-align: center; }
</style>
