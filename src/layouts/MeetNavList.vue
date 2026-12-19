<script setup lang="ts">
// 「遇见」列表列（PC/平板）：广场 / 招呼收件箱 / 遇见设置。
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import { useAppStore } from '../stores/app'

const store = useAppStore()
const router = useRouter()
const route = useRoute()

const helloBadge = computed(() => Number(store.meetBadge?.hellos || 0))

function go(path: string) {
  if (route.path !== path) router.push(path)
}
</script>

<template>
  <div class="nc-pane nc-pane-meet">
    <header class="nc-pane__head">
      <span class="nc-pane__title">遇见</span>
    </header>
    <div class="nc-pane__body">
      <p class="nc-pane__note">只和附近的人打招呼，位置只显示到区县。名片 24 小时、临时对话 7 天自动到期。</p>
      <button type="button" class="nc-pane-row" :class="{ 'nc-pane-row--on': route.path === '/meet' }" @click="go('/meet')">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="m15.4 8.6-2 4.8-4.8 2 2-4.8 4.8-2Z"/></svg>
        <span class="nc-pane-row__label">广场</span>
        <NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" :class="{ 'nc-pane-row--on': route.path.startsWith('/meet/hellos') }" @click="go('/meet/hellos')">
        <NcIcon name="inbox" :size="18" />
        <span class="nc-pane-row__label">想认识我的人</span>
        <span v-if="helloBadge" class="nc-badge">{{ helloBadge > 99 ? '99+' : helloBadge }}</span>
        <NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" :class="{ 'nc-pane-row--on': route.path.startsWith('/meet/setup') }" @click="go('/meet/setup')">
        <NcIcon name="settings" :size="18" />
        <span class="nc-pane-row__label">遇见设置</span>
        <NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.nc-pane { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--list-bg); }
.nc-pane__head {
  flex: none; min-height: 54px; display: flex; align-items: center; padding: 0 14px;
  background: var(--topbar-bg); border-bottom: 1px solid var(--row-line);
}
.nc-pane__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-pane__body { flex: 1; min-height: 0; overflow-y: auto; }
.nc-pane__note {
  margin: 0; padding: 10px 14px; font-size: calc(11px * var(--font-scale)); line-height: 1.6;
  color: var(--text-tertiary); border-bottom: 1px solid var(--row-line);
}
.nc-pane-row {
  width: 100%; min-height: 48px; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); color: var(--text); font-size: calc(14px * var(--font-scale)); text-align: left; cursor: pointer;
}
.nc-pane-row:hover { background: var(--surface-tint); }
.nc-pane-row--on { background: var(--primary-soft); color: var(--primary); }
.nc-pane-row__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-pane__chev { color: var(--text-tertiary); flex: none; }
</style>
