<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import MyPhraseShowView from './MyPhraseShowView.vue'
// 我的身份码 · 本机密码门禁（2026-12-18）
//
// 口径：
//   · 首次进入：设置本机密码（两次输入一致）后才展示；
//   · 之后进入：先验证本机密码，通过后才写入本次会话通行证并展示；
//   · 错误密码绝不写入通行标记；
//   · 忘记/修改密码：用已抄录的 12 词身份码校验本人后重置；
//   · 密码只存 PBKDF2-SHA256 盐值校验，不存明文，不动身份种子。
import { ref, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import { useAppStore } from '../stores/app'
import {
  hasPhraseLock,
  setPhrasePassphrase,
  verifyPhrasePassphrase,
  phraseWordsMatch,
  MIN_PASSPHRASE_LENGTH,
} from '../core/phrase-lock'

type Mode = 'loading' | 'setup' | 'verify' | 'recover'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const mode = ref<Mode>('loading')
const unlocked = ref(false)
const password = ref('')
const confirm = ref('')
const phraseInput = ref('')
const error = ref('')
const busy = ref(false)

function setSessionPass() {
  try { sessionStorage.setItem('nochat_phrase_ok', '1') } catch { /* 忽略 */ }
}
function clearSessionPass() {
  try { sessionStorage.removeItem('nochat_phrase_ok') } catch { /* 忽略 */ }
}

function markUnlocked() {
  setSessionPass()
  unlocked.value = true
}

function goBack() {
  if (window.history.length > 1) router.back()
  else router.replace('/me')
}

function validateNewPassword(): string {
  if (password.value.length < MIN_PASSPHRASE_LENGTH) return t('phrase.lock.tooShort')
  if (password.value !== confirm.value) return t('phrase.lock.mismatch')
  return ''
}

async function submitSetup() {
  error.value = validateNewPassword()
  if (error.value) return
  busy.value = true
  try {
    await setPhrasePassphrase(password.value)
    password.value = ''
    confirm.value = ''
    markUnlocked()
  } catch {
    error.value = t('phrase.lock.saveFail')
  } finally {
    busy.value = false
  }
}

async function submitVerify() {
  error.value = ''
  if (!password.value) { error.value = t('phrase.lock.wrong'); return }
  busy.value = true
  try {
    const ok = await verifyPhrasePassphrase(password.value)
    if (!ok) {
      clearSessionPass()
      error.value = t('phrase.lock.wrong')
      return
    }
    password.value = ''
    markUnlocked()
  } catch {
    clearSessionPass()
    error.value = t('phrase.lock.wrong')
  } finally {
    busy.value = false
  }
}

async function submitRecover() {
  error.value = validateNewPassword()
  if (error.value) return
  if (!phraseInput.value.trim()) { error.value = t('phrase.lock.phraseWrong'); return }
  busy.value = true
  try {
    const expected = await store.revealPhrase()
    if (!phraseWordsMatch(phraseInput.value, expected)) {
      error.value = t('phrase.lock.phraseWrong')
      return
    }
    await setPhrasePassphrase(password.value)
    phraseInput.value = ''
    password.value = ''
    confirm.value = ''
    markUnlocked()
  } catch {
    error.value = t('phrase.lock.phraseWrong')
  } finally {
    busy.value = false
  }
}

function openRecover() {
  error.value = ''
  password.value = ''
  confirm.value = ''
  phraseInput.value = ''
  mode.value = 'recover'
}

function backToVerify() {
  error.value = ''
  password.value = ''
  confirm.value = ''
  mode.value = 'verify'
}

onMounted(async () => {
  try {
    mode.value = (await hasPhraseLock()) ? 'verify' : 'setup'
  } catch {
    mode.value = 'setup'
    error.value = t('phrase.lock.saveFail')
  }
})

onUnmounted(() => {
  clearSessionPass()
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header">
      <button class="nc-icon-btn" type="button" :aria-label="t('aria.back')" @click="goBack">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('me.identityCode') }}</span>
    </header>

    <MyPhraseShowView v-if="unlocked" class="nc-phrase-host" />

    <div v-else class="nc-page__body nc-page__scroll nc-gate">
      <p v-if="mode === 'loading'" class="nc-hint">{{ t('phrase.show.reading') }}</p>

      <template v-else-if="mode === 'setup'">
        <h2 class="nc-gate__title">{{ t('phrase.lock.setupTitle') }}</h2>
        <p class="nc-gate__lead">{{ t('phrase.lock.setupLead') }}</p>
        <label class="nc-gate__field">
          <span>{{ t('phrase.lock.password') }}</span>
          <input
            v-model="password"
            class="nc-input"
            type="password"
            autocomplete="new-password"
            :placeholder="t('phrase.lock.placeholder')"
            @keyup.enter="submitSetup"
          />
        </label>
        <label class="nc-gate__field">
          <span>{{ t('phrase.lock.confirm') }}</span>
          <input
            v-model="confirm"
            class="nc-input"
            type="password"
            autocomplete="new-password"
            :placeholder="t('phrase.lock.placeholder')"
            @keyup.enter="submitSetup"
          />
        </label>
        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-gate__cta" type="button" :disabled="busy" @click="submitSetup">
          {{ t('phrase.lock.setup') }}
        </button>
      </template>

      <template v-else-if="mode === 'verify'">
        <span class="nc-gate__ico"><NcIcon name="lock" :size="30" /></span>
        <h2 class="nc-gate__title">{{ t('phrase.lock.verifyTitle') }}</h2>
        <p class="nc-gate__lead">{{ t('phrase.lock.verifyLead') }}</p>
        <label class="nc-gate__field">
          <span>{{ t('phrase.lock.password') }}</span>
          <input
            v-model="password"
            class="nc-input"
            type="password"
            autocomplete="current-password"
            :placeholder="t('phrase.lock.placeholder')"
            @keyup.enter="submitVerify"
          />
        </label>
        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-gate__cta" type="button" :disabled="busy" @click="submitVerify">
          {{ t('phrase.lock.verify') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-gate__link" type="button" @click="openRecover">
          {{ t('phrase.lock.forgot') }}
        </button>
      </template>

      <template v-else-if="mode === 'recover'">
        <h2 class="nc-gate__title">{{ t('phrase.lock.recoverTitle') }}</h2>
        <p class="nc-gate__lead">{{ t('phrase.lock.recoverLead') }}</p>
        <label class="nc-gate__field">
          <span>{{ t('phrase.lock.phrase') }}</span>
          <textarea
            v-model="phraseInput"
            class="nc-input nc-gate__textarea"
            rows="3"
            autocomplete="off"
            spellcheck="false"
            :placeholder="t('phrase.lock.phrasePlaceholder')"
          ></textarea>
        </label>
        <label class="nc-gate__field">
          <span>{{ t('phrase.lock.newPassword') }}</span>
          <input
            v-model="password"
            class="nc-input"
            type="password"
            autocomplete="new-password"
            :placeholder="t('phrase.lock.placeholder')"
          />
        </label>
        <label class="nc-gate__field">
          <span>{{ t('phrase.lock.confirm') }}</span>
          <input
            v-model="confirm"
            class="nc-input"
            type="password"
            autocomplete="new-password"
            :placeholder="t('phrase.lock.placeholder')"
          />
        </label>
        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-gate__cta" type="button" :disabled="busy" @click="submitRecover">
          {{ t('phrase.lock.reset') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-gate__link" type="button" @click="backToVerify">
          {{ t('phrase.lock.back') }}
        </button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-input, .nc-textarea { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
.nc-phrase-host { display: flex; flex: 1; flex-direction: column; min-height: 0; }

.nc-gate { padding: 24px 20px calc(24px + env(safe-area-inset-bottom, 0px)); }
.nc-gate__ico { display: flex; justify-content: center; margin: 8px 0 14px; color: var(--primary); }
.nc-gate__title { margin: 0 0 6px; font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); text-align: center; }
.nc-gate__lead { margin: 0 0 18px; font-size: calc(14px * var(--font-scale)); line-height: 1.6; color: var(--text-secondary); text-align: center; }
.nc-gate__field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; font-size: calc(13px * var(--font-scale)); color: var(--text-secondary); }
.nc-gate__field .nc-input { width: 100%; padding: 0 12px; font-family: inherit; color: var(--text); font-size: calc(15px * var(--font-scale)); box-sizing: border-box; }
.nc-gate__textarea { min-height: 92px; padding: 10px 12px; resize: vertical; line-height: 1.5; }
.nc-gate__cta { margin-top: 6px; }
.nc-gate__link { margin-top: 10px; }
</style>

