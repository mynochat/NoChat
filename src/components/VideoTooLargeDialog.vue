<script setup lang="ts">
// 超限提示：只提示，不进入 48KB 分片流程（没有半截上传）。
import { computed } from 'vue'

const props = defineProps<{ fileName: string; sizeBytes: number }>()
const emit = defineEmits<{
  (e: 'replace'): void
  (e: 'trim'): void
  (e: 'close'): void
}>()

const mb = computed(() => (Math.max(0, props.sizeBytes) / (1024 * 1024)).toFixed(1))
const fileName = computed(() => props.fileName || '这个视频')
</script>

<template>
  <div class="vtd-scrim" @click.self="emit('close')">
    <section class="vtd-card" role="alertdialog" aria-modal="true" aria-label="视频超过上限">
      <div class="vtd-red">这个视频 {{ mb }} MB，超过 15 MB 上限</div>
      <div class="vtd-body">
        <div class="vtd-file">
          <span class="vtd-file__ico">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="2.5" y="6.5" width="13" height="11" rx="2"/><path d="m15.5 10.5 5-3v9l-5-3"/></svg>
          </span>
          <span class="vtd-file__name">{{ fileName }}</span>
          <span class="vtd-file__size">{{ mb }} MB</span>
        </div>
        <p class="vtd-tip">视频没有被上传。换一个小一点的，或在相册里剪到 60 秒内。</p>
        <button class="vtd-primary" @click="emit('replace')">换一个视频</button>
        <button class="vtd-ghost" @click="emit('trim')">剪短一点</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.vtd-scrim {
  position: fixed; inset: 0; z-index: 70;
  display: flex; align-items: center; justify-content: center;
  padding: 24px; background: var(--overlay-scrim);
}
.vtd-card {
  width: 100%; max-width: 340px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius-md); overflow: hidden;
}
.vtd-red {
  padding: 14px 16px;
  background: var(--danger-soft); border-bottom: 1px solid var(--danger-border);
  color: var(--danger-ink); font-size: calc(15px * var(--font-scale)); font-weight: 600; line-height: 1.5;
}
.vtd-body { padding: 14px 16px 16px; }
.vtd-file {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 0; border-bottom: 1px solid var(--row-line);
}
.vtd-file__ico {
  flex: 0 0 32px; width: 32px; height: 32px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: var(--radius-xs); background: var(--surface-tint); color: var(--text-secondary);
}
.vtd-file__ico svg { width: 18px; height: 18px; }
.vtd-file__name {
  flex: 1; min-width: 0; font-size: calc(14px * var(--font-scale)); color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.vtd-file__size { flex: 0 0 auto; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vtd-tip { margin: 10px 0 14px; font-size: calc(12px * var(--font-scale)); line-height: 1.6; color: var(--text-tertiary); }
.vtd-primary {
  width: 100%; min-height: 44px; border: 0; border-radius: var(--radius-xs);
  background: var(--primary); color: var(--on-primary); font-size: calc(15px * var(--font-scale)); font-weight: 600;
}
.vtd-ghost {
  width: 100%; min-height: 44px; margin-top: 8px;
  border: 1px solid var(--border); border-radius: var(--radius-xs);
  background: var(--surface); color: var(--text-secondary); font-size: calc(15px * var(--font-scale));
}
</style>
