<script setup lang="ts">
import NcIcon from './NcIcon.vue'

defineEmits<{ acknowledge: [] }>()

const points = [
  '不显示真实姓名、在线状态和精确位置',
  '位置只到区县，别人看不到具体地址',
  '名片随时可下架，不想认识就关掉',
]
</script>

<template>
  <div class="nc-meet-privacy-scrim">
    <section
      class="nc-meet-privacy-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nc-meet-privacy-title"
    >
      <h2 id="nc-meet-privacy-title" class="nc-meet-privacy-modal__title">认识新朋友前，先说清楚</h2>
      <ul class="nc-meet-privacy-modal__list">
        <li v-for="point in points" :key="point" class="nc-meet-privacy-modal__item">
          <span class="nc-meet-privacy-modal__check" aria-hidden="true"><NcIcon name="check" :size="12" /></span>
          <span>{{ point }}</span>
        </li>
      </ul>
      <button type="button" class="nc-meet-privacy-modal__ok" @click="$emit('acknowledge')">明白了</button>
    </section>
  </div>
</template>

<style scoped>
.nc-meet-privacy-scrim {
  position: fixed; inset: 0; z-index: 300;
  display: flex; align-items: flex-end; justify-content: center;
  padding: var(--space-4);
  background: rgba(0, 0, 0, 0.32);
}
.nc-meet-privacy-modal {
  width: 100%; max-width: 420px;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--text);
}
.nc-meet-privacy-modal__title {
  margin: 0;
  font-size: calc(20px * var(--font-scale)); line-height: 1.35; font-weight: 700;
  color: var(--text);
}
.nc-meet-privacy-modal__list {
  display: flex; flex-direction: column; gap: 12px;
  margin: 18px 0 20px; padding: 0;
  list-style: none;
}
.nc-meet-privacy-modal__item {
  display: flex; align-items: flex-start; gap: 10px;
  color: var(--text-secondary);
  font-size: calc(14px * var(--font-scale)); line-height: 1.55;
}
.nc-meet-privacy-modal__check {
  width: 18px; height: 18px; flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  margin-top: 1px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  color: var(--primary);
}
.nc-meet-privacy-modal__ok {
  width: 100%; min-height: 42px;
  border: 1px solid var(--primary);
  border-radius: 8px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: calc(14px * var(--font-scale)); font-weight: 600;
  cursor: pointer;
}
@media (min-width: 600px) {
  .nc-meet-privacy-scrim { align-items: center; }
}
</style>
