<script setup lang="ts">
// 收片中的视频卡：只展示 fetchCircleVideos 回调报上来的真实片数/字节，不猜总数。
import { computed } from 'vue'

const props = defineProps<{ received: number; total: number; bytes: number }>()

const pct = computed(() => {
  if (!props.total || props.total <= 0) return 0
  return Math.min(100, Math.max(0, (props.received / props.total) * 100))
})
const mb = computed(() => (Math.max(0, props.bytes) / (1024 * 1024)).toFixed(1))
</script>

<template>
  <div class="vsk" aria-live="polite">
    <div class="vsk-cover">
      <span class="vsk-pulse vsk-cover__fill"></span>
      <span class="vsk-badge">正在接收视频</span>
    </div>
    <div class="vsk-body">
      <div class="vsk-bar" role="progressbar" :aria-valuenow="received" :aria-valuemin="0" :aria-valuemax="total">
        <span class="vsk-bar__fill" :style="{ width: pct + '%' }"></span>
      </div>
      <p class="vsk-count">已接收 {{ received }} / {{ total }} 片 · {{ mb }} MB</p>
      <div class="vsk-lines">
        <span class="vsk-pulse vsk-line"></span>
        <span class="vsk-pulse vsk-line vsk-line--short"></span>
      </div>
      <p class="vsk-note">收齐就能播放，也可以先看别的</p>
    </div>
  </div>
</template>

<style scoped>
.vsk { border: 1px solid var(--row-line); border-radius: var(--radius-md); overflow: hidden; background: var(--surface); }
.vsk-cover { position: relative; height: 160px; background: #1f2227; overflow: hidden; }
.vsk-cover__fill { position: absolute; inset: 0; background: #2b2f36; }
.vsk-badge {
  position: absolute; left: 12px; bottom: 12px;
  padding: 3px 8px; border-radius: var(--radius-pill);
  background: rgba(0, 0, 0, .55); color: #fff; font-size: calc(12px * var(--font-scale));
}
.vsk-body { padding: 12px; }
.vsk-bar { height: 4px; border-radius: var(--radius-pill); background: var(--surface-tint); overflow: hidden; }
.vsk-bar__fill { display: block; height: 100%; background: var(--primary); border-radius: var(--radius-pill); transition: width .2s ease; }
.vsk-count { margin: 8px 0 10px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); font-variant-numeric: tabular-nums; }
.vsk-lines { display: flex; flex-direction: column; gap: 6px; }
.vsk-line { display: block; height: 10px; border-radius: var(--radius-xs); background: var(--surface-tint); width: 82%; }
.vsk-line--short { width: 56%; }
.vsk-note { margin: 10px 0 0; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }

.vsk-pulse { animation: vsk-pulse 1.4s ease-in-out infinite; }
@keyframes vsk-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .55; }
}
</style>
