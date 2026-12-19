<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { parseCard } from '../core/friend'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const status = ref<'loading' | 'sending' | 'done' | 'error'>('loading')
const msg = ref('')
const greeting = ref('')
const peerName = ref('')
const peerAvatar = ref('')
let code = ''

onMounted(async () => {
  code = String(route.query.c || '')
  if (!code) { status.value = 'error'; msg.value = t('invite.invalid.noCard'); return }
  try {
    const profile = await parseCard(code)
    peerName.value = profile.displayName || t('invite.defaultName')
    peerAvatar.value = profile.avatar || ''
    status.value = 'sending'
  } catch (e) {
    status.value = 'error'
    msg.value = e instanceof Error ? e.message : t('invite.invalid.unreadable')
    return
  }
  // 留一瞬给「我是谁」，不填也照发——不用点任何确认按钮
  await new Promise(r => setTimeout(r, 800))
  await send()
})

async function send() {
  try {
    await store.sendFriendRequest(code, greeting.value.trim())
    status.value = 'done'
  } catch {
    status.value = 'error'
    msg.value = t('invite.networkError')
  }
}
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.replace('/messages')">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('invite.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-invite">
      <div v-if="status === 'loading'" class="nc-hint">{{ t('invite.loading') }}</div>

      <template v-else-if="status === 'sending'">
        <span class="nc-avatar nc-avatar--lg nc-invite__avatar">
          <img v-if="peerAvatar" :src="peerAvatar" :alt="peerName" />
          <template v-else>{{ peerName.slice(0, 1) }}</template>
        </span>
        <div class="nc-invite__name">{{ peerName }}</div>
        <p class="nc-hint">{{ t('invite.sending') }}</p>
        <div class="nc-invite__form">
          <label class="nc-label">{{ t('invite.greeting.label') }}</label>
          <input v-model="greeting" class="nc-input" :placeholder="t('invite.greeting.placeholder')" maxlength="60" />
          <p class="nc-hint">{{ t('invite.greeting.hint') }}</p>
        </div>
      </template>

      <template v-else-if="status === 'done'">
        <div class="nc-invite__ok">
          <NcIcon name="check" :size="18" />
        </div>
        <div class="nc-invite__name">{{ t('invite.done', { name: peerName }) }}</div>
        <p class="nc-hint">{{ t('invite.done.hint') }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-5" @click="router.replace('/messages')">{{ t('invite.back') }}</button>
      </template>

      <template v-else>
        <div class="nc-invite__ok nc-u-danger"><NcIcon name="x" :size="34" /></div>
        <div class="nc-invite__name">{{ t('invite.failed') }}</div>
        <p class="nc-hint nc-warn">{{ msg }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="send">{{ t('common.retry') }}</button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="router.replace('/messages')">{{ t('invite.back') }}</button>
      </template>
    </div>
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

.nc-invite { display: flex; flex-direction: column; align-items: center; padding: 48px 24px; text-align: center; }
.nc-invite__avatar { width: 72px; height: 72px; border-radius: 8px; }
.nc-invite__name { margin: 16px 0 8px; font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-invite__form { width: 100%; max-width: 320px; margin-top: 24px; text-align: left; }
.nc-invite__ok { width: 56px; height: 56px; border-radius: 999px; background: var(--primary); color: var(--on-primary); display: flex; align-items: center; justify-content: center; }
.nc-invite__ok.nc-u-danger { background: var(--danger); color: var(--on-primary); }
</style>
