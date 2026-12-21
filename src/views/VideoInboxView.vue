<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import { useI18n } from '../i18n/composables/useI18n'
import { listVideoInbox, markVideoInboxRead, type VideoInboxItem } from '../core/video-inbox'

const router = useRouter()
const { t } = useI18n()
const items = ref<VideoInboxItem[]>([])

onMounted(async () => {
  items.value = await listVideoInbox()
  await markVideoInboxRead()
})
</script>
<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()"><NcIcon name="arrow-left" :size="20" /></button>
      <span class="nc-header__title">{{ t('video.feed.inbox') }}</span>
      <span class="nc-header__spacer"></span>
    </header>
    <div class="nc-page__body nc-page__scroll">
      <p v-if="!items.length" class="nc-empty">{{ t('video.feed.empty') }}</p>
      <div v-for="it in items" :key="it.id" class="vi-item">
        <NcIcon name="heart" :size="18" />
        <span>{{ it.fromName || it.fromPub.slice(0, 8) }} · {{ it.kind }}</span>
        <span v-if="it.text" class="vi-text">{{ it.text }}</span>
      </div>
    </div>
  </section>
</template>
<style scoped>
.vi-item { display: flex; align-items: center; gap: 8px; min-height: 48px; border-bottom: 1px solid var(--row-line); font-size: calc(14px * var(--font-scale)); }
.vi-text { color: var(--text-tertiary); }
</style>
