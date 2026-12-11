<script setup lang="ts">
// 我的身份码 · 查看入口（01 篇 S30 / 02 篇 §3.2 第 21 条）
//
// 2026-12-11 修正（老板反馈问题6/9）：
//   旧版这里要求「刷脸 / 输入 12 词身份码」才能看自己的身份码——等于
//   「怕你忘记又不让你看」，逻辑死循环，功能形同虚设，已废除。
//   本机已持有身份，看自己的身份码属本地敏感展示：一次明确点击即可查看，
//   展示页仍有 60s 自动隐藏 / 立即隐藏 / 离开即清 DOM 的保护。
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t } = useI18n()

// 点「查看」给本次会话一次性通行证，进 reveal 页临时显示（离开即失效）。
function openReveal() {
  try { sessionStorage.setItem('nochat_phrase_ok', '1') } catch { /* 忽略 */ }
  router.push('/me/phrase/reveal')
}

// 进来就直接把通行证备好：这是本机自己的身份码，不是别人的，无需再验一次本人。
onMounted(openReveal)
</script>

<template>
  <section class="nc-page">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="nc-header__title">{{ t('me.identityCode') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4 nc-u-mt-4">
      <p class="nc-hint nc-u-hint-flush nc-u-mb-4">{{ t('phrase.opening') }}</p>
      <button class="nc-btn nc-btn--primary nc-btn--block" @click="openReveal">{{ t('phrase.viewButton') }}</button>
    </div>
  </section>
</template>
