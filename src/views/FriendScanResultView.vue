<script setup lang="ts">
// 扫码结果（画布 #friend-scan-ok / #friend-scan-fail，01 篇 S18 / S19）
// 成功：绿色对勾 64px + 「识别成功」+「名字 · NC号」+「发送好友申请」
// 失败：红色叉 64px + 「没识别到二维码」+「请把二维码完整放进框里，对准后重试。」+「重新扫描」
// 三种失败原因（太模糊 / 不是名片码 / 签名对不上被改过）共用这一屏，只换一行小字说明。
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import type { Profile } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'

const props = defineProps<{
  state: 'ok' | 'fail'
  profile?: Profile | null
  /** 对方的NC号：名片里不带这个字段，由调用方从本机号码表里查出来传进来 */
  nc?: string
  reason?: string
}>()
const emit = defineEmits<{ (e: 'retry'): void; (e: 'back'): void }>()

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const SENT_KEY = 'nochat-sent-requests'
const NC_MAP_KEY = 'nochat-nc-map'

const busy = ref(false)
const sent = ref(false)
const error = ref('')

const name = computed(() => props.profile?.displayName || t('friendProfile.fallback'))
const nc = computed(() => (props.nc || '').trim())

// 失败原因分开说，别让用户以为是自己的手机坏了
const failDetail = computed(() => {
  if (props.reason === 'tampered') return t('friend.result.tampered')
  if (props.reason === 'unreadable') return t('friend.result.notCard')
  return ''
})

function remember(key: string, pub: string, value: unknown) {
  try {
    const raw = localStorage.getItem(key)
    const map = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    map[pub] = value
    localStorage.setItem(key, JSON.stringify(map))
  } catch { /* 存不下不影响加好友 */ }
}

async function send() {
  if (!props.profile || busy.value) return
  error.value = ''
  busy.value = true
  try {
    await store.sendFriendRequest(JSON.stringify({ p: props.profile, ts: Date.now() }), '')
    remember(SENT_KEY, props.profile.pubkey, { ts: Date.now(), name: name.value })
    sent.value = true
    setTimeout(() => router.push('/messages'), 900)
  } catch {
    error.value = t('friend.result.sendFail')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="emit('back')">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="nc-header__title">{{ state === 'ok' ? t('friend.result.ok') : t('friend.result.fail') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <!-- 画布 .result-big -->
      <div class="nc-result">
        <svg
          v-if="state === 'ok'"
          class="nc-result__ico nc-result__ico--ok"
          viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="m8 12 3 3 5-6" />
        </svg>
        <svg v-else class="nc-result__ico nc-result__ico--err" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5" />
          <circle cx="12" cy="16.4" r="0.9" fill="currentColor" stroke="none" />
        </svg>

        <div class="nc-result__title">{{ state === 'ok' ? t('friend.result.ok') : t('friend.result.failLong') }}</div>
        <div v-if="state === 'ok'" class="nc-result__sub">
          {{ name }}<template v-if="nc"> · {{ t('search.ncLabel', { nc }) }}</template>
        </div>
        <div v-else class="nc-result__sub">
          {{ t('friend.result.retryHint') }}<br />
          <span v-if="failDetail" class="nc-result__note">{{ failDetail }}</span>
        </div>
      </div>

      <!-- 名片必须验签：签名对得上才敢显示名字（S18 要点） -->
      <p v-if="state === 'ok'" class="nc-hint nc-u-center">{{ t('friend.result.verified') }}</p>
      <p v-if="state === 'ok' && sent" class="nc-hint nc-u-success nc-u-center">{{ t('friend.result.sent') }}</p>
      <p v-if="error" class="nc-hint nc-warn nc-u-mb-3">{{ error }}</p>

      <button
        v-if="state === 'ok'"
        class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg"
        :disabled="busy || sent"
        @click="send"
      >
        {{ sent ? t('friend.result.sentCta') : busy ? t('friend.wait.busy') : t('friend.sendFriendRequest') }}
      </button>
      <button v-else class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg" @click="emit('retry')">{{ t('friend.result.rescan') }}</button>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .result-big：居中、padding 46 20、图标 64、标题 18-600、说明 14-1.7 */
.nc-result { text-align: center; padding: 46px 20px; }
.nc-result__ico { width: 64px; height: 64px; margin: 0 auto 16px; display: block; }
.nc-result__ico--ok { color: var(--success); }
.nc-result__ico--err { color: var(--danger); }
.nc-result__title { font-size: 18px; font-weight: 600; color: var(--text); }
.nc-result__sub { margin-top: 8px; font-size: 14px; line-height: 1.7; color: var(--text-secondary); }
.nc-result__note { color: var(--text-tertiary); }
</style>
