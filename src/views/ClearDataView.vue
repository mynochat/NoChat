<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 清除本机数据（唯一会真的删掉本机聊天记录、通讯录和身份的入口）。
// 门禁复用「查看身份码」时设置的本机密码：
//   未设置过 → 先设置本机密码；已设置 → 验证本机密码。
// 通过后再勾选确认并输入「清除」，不展示、不抄录身份码。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { hasPhraseLock, setPhrasePassphrase, verifyPhrasePassphrase } from '../core/phrase-lock'

const store = useAppStore()
const router = useRouter()
const { t } = useI18n()

const step = ref<1 | 2 | 3>(1)
const lockChecked = ref(false)
const needSetup = ref(false)
const password = ref('')
const confirmPw = ref('')
const busy = ref(false)
const error = ref('')
const acked = ref(false)
const typed = ref('')

const canClear = computed(() => acked.value && typed.value.trim() === t('clear.confirmWord'))

function flash(msg: string) {
  error.value = msg
  setTimeout(() => { if (error.value === msg) error.value = '' }, 3200)
}

async function unlock() {
  if (busy.value) return
  error.value = ''
  const pw = password.value
  if (needSetup.value) {
    if (pw.length < 6) { error.value = t('phrase.lock.tooShort'); return }
    if (pw !== confirmPw.value) { error.value = t('phrase.lock.mismatch'); return }
    busy.value = true
    try {
      await setPhrasePassphrase(pw)
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      error.value = msg === 'PASSPHRASE_TOO_SHORT' ? t('phrase.lock.tooShort') : t('phrase.lock.saveFail')
      return
    } finally { busy.value = false }
  } else {
    busy.value = true
    try {
      const ok = await verifyPhrasePassphrase(pw)
      if (!ok) { error.value = t('phrase.lock.wrong'); return }
    } catch {
      error.value = t('phrase.lock.wrong')
      return
    } finally { busy.value = false }
  }
  password.value = ''
  confirmPw.value = ''
  step.value = 2
}

async function doClear() {
  if (!canClear.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await store.clearData()
    step.value = 3
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('clear.fail')
  } finally { busy.value = false }
}

onMounted(async () => {
  try { needSetup.value = !(await hasPhraseLock()) } catch { needSetup.value = true }
  lockChecked.value = true
})

onUnmounted(() => { password.value = ''; confirmPw.value = '' })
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
      <!-- 第 3 步：清除成功 -->
      <template v-if="step === 3">
        <div class="nc-clear-done">
          <div class="nc-clear-done__ico"><NcIcon name="check" :size="30" /></div>
          <h2 class="nc-dev-lead">{{ t('clear.doneTitle') }}</h2>
          <p class="nc-hint nc-u-hint-flush">{{ t('clear.doneDesc') }}</p>
        </div>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="router.replace('/identity')">{{ t('clear.doneBack') }}</button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.replace('/identity')">{{ t('clear.backToEntry') }}</button>
      </template>

      <!-- 第 1 步：本机密码验证 / 首次设置 -->
      <template v-else-if="step === 1">
        <template v-if="lockChecked">
          <h2 class="nc-dev-lead">{{ needSetup ? t('phrase.lock.setupTitle') : t('phrase.lock.verifyTitle') }}</h2>
          <p class="nc-hint nc-u-hint-flush nc-u-mb-4">
            {{ needSetup ? t('phrase.lock.setupLead') : t('phrase.lock.verifyLead') }}
          </p>
          <div class="nc-field">
            <label class="nc-label">{{ needSetup ? t('phrase.lock.newPassword') : t('phrase.lock.password') }}</label>
            <input v-model="password" class="nc-input" type="password" autocomplete="new-password"
              :placeholder="t('phrase.lock.placeholder')" @keydown.enter.prevent="unlock" />
          </div>
          <div v-if="needSetup" class="nc-field nc-u-mt-3">
            <label class="nc-label">{{ t('phrase.lock.confirm') }}</label>
            <input v-model="confirmPw" class="nc-input" type="password" autocomplete="new-password"
              :placeholder="t('phrase.lock.placeholder')" @keydown.enter.prevent="unlock" />
          </div>
          <p v-if="error" class="nc-hint nc-warn nc-u-mt-3" role="alert">{{ error }}</p>
          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" :disabled="busy" @click="unlock">
            {{ needSetup ? t('phrase.lock.setup') : t('phrase.lock.verify') }}
          </button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.back()">
            {{ t('common.cancel') }}
          </button>
        </template>
        <p v-else class="nc-hint nc-clear-busy">{{ t('phrase.opening') }}</p>
      </template>

      <!-- 第 2 步：最终确认 -->
      <template v-else>
        <h2 class="nc-dev-lead">{{ t('clear.step2.typeHint', { confirmWord: t('clear.confirmWord') }) }}</h2>
        <div class="nc-field nc-u-mt-4">
          <input v-model="typed" class="nc-input" type="text" :placeholder="t('clear.confirmWord')"
            autocomplete="off" spellcheck="false" />
        </div>

        <label class="nc-check nc-check--strong nc-u-mt-4">
          <input v-model="acked" type="checkbox" />
          <span>{{ t('clear.step2.acked') }}</span>
        </label>

        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--danger-solid nc-btn--block nc-u-mt-3" :disabled="!canClear || busy" @click="doClear">
          {{ busy ? t('clear.step2.clearing') : t('clear.step2.clearAll') }}
        </button>
        <p v-if="busy" class="nc-hint nc-u-mt-2 nc-clear-busy" role="status" aria-live="polite">{{ t('clear.step2.busyStatus') }}</p>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="router.back()">{{ t('common.cancel') }}</button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.nc-clear-done { padding: 40px 12px 24px; text-align: center; }
.nc-clear-done__ico { width: 64px; height: 64px; margin: 0 auto 16px; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: var(--on-primary, #fff); background: var(--primary); }
.nc-clear-busy { text-align: center; }
.nc-field .nc-input { min-height: 46px; }
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-dev-lead { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-input { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
</style>