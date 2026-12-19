<script setup lang="ts">
// 统一「ⓘ 详情」组件（老板 #950 / WB 规格）：小圆圈 i，点开看 ≤3 行说明，再点关。
// 一页最多放 1 个；只收「为什么/边界/名词」，错误/安全必读留原位短提示。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  title?: string
  body: string
}>(), { title: '' })

const open = ref(false)
const triggerRef = ref<HTMLButtonElement | null>(null)
const dialogRef = ref<HTMLElement | null>(null)
const heading = computed(() => (props.title || '').trim())
const text = computed(() => (props.body || '').trim())

function show() { open.value = true }
function close() {
  if (!open.value) return
  open.value = false
  try { triggerRef.value?.focus?.() } catch { /* ignore */ }
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.stopPropagation(); close() }
}

watch(open, async (isOpen) => {
  if (typeof document === 'undefined') return
  if (isOpen) {
    document.addEventListener('keydown', onKey)
    try { document.body.classList.add('nc-infotip-open') } catch { /* ignore */ }
    await nextTick()
    try { dialogRef.value?.focus?.() } catch { /* ignore */ }
  } else {
    document.removeEventListener('keydown', onKey)
    try { document.body.classList.remove('nc-infotip-open') } catch { /* ignore */ }
  }
})
onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.removeEventListener('keydown', onKey)
  try { document.body.classList.remove('nc-infotip-open') } catch { /* ignore */ }
})
</script>

<template>
  <span class="nc-infotip">
    <button
      ref="triggerRef"
      type="button"
      class="nc-infotip__btn"
      aria-label="详情"
      :aria-expanded="open ? 'true' : 'false'"
      @click="show"
    >i</button>
    <Teleport to="body">
      <div v-if="open" class="nc-infotip__mask" data-testid="nc-infotip-mask" @click.self="close">
        <div
          ref="dialogRef"
          class="nc-infotip__panel"
          role="dialog"
          aria-modal="true"
          :aria-label="heading || '详情'"
          tabindex="-1"
        >
          <h3 v-if="heading" class="nc-infotip__title">{{ heading }}</h3>
          <p class="nc-infotip__body">{{ text }}</p>
          <button type="button" class="nc-infotip__ok" @click="close">知道了</button>
        </div>
      </div>
    </Teleport>
  </span>
</template>

<style scoped>
.nc-infotip { display: inline-flex; align-items: center; vertical-align: middle; }
.nc-infotip__btn {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin: -13px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-tertiary, #9aa0a6);
  font-size: calc(11px * var(--font-scale));
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.nc-infotip__btn::before {
  content: '';
  position: absolute;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.nc-infotip__btn:active { color: var(--text-secondary, #5f6670); }
.nc-infotip__btn:focus-visible { outline: none; }
.nc-infotip__btn:focus-visible::before { box-shadow: 0 0 0 2px var(--primary-soft, rgba(47,111,237,.18)); }

.nc-infotip__mask {
  position: fixed;
  inset: 0;
  z-index: 160;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: rgba(0, 0, 0, .35);
}
.nc-infotip__panel {
  width: 100%;
  max-height: 45vh;
  overflow-y: auto;
  box-sizing: border-box;
  padding: 18px 20px calc(18px + env(safe-area-inset-bottom, 0px));
  border-radius: 16px 16px 0 0;
  background: var(--surface, #fff);
  color: var(--text, #111318);
  outline: none;
}
.nc-infotip__title { margin: 0 0 8px; font-size: calc(15px * var(--font-scale)); font-weight: 600; line-height: 1.4; color: var(--text, #111318); }
.nc-infotip__body { margin: 0; font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary, #5f6670); white-space: pre-wrap; word-break: break-word; }
.nc-infotip__ok {
  display: block;
  width: 100%;
  margin-top: 16px;
  padding: 11px 12px;
  border: 0;
  border-radius: 10px;
  background: var(--primary, #2f6fed);
  color: #fff;
  font-size: calc(14px * var(--font-scale));
  font-weight: 600;
  cursor: pointer;
}
@media (min-width: 640px) {
  .nc-infotip__mask { align-items: center; }
  .nc-infotip__panel { width: 300px; max-height: none; border-radius: 12px; padding: 16px 18px 18px; }
}
</style>