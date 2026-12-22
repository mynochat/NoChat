<script setup lang="ts">
defineProps<{ visible: boolean; x: number; y: number; hasSelection: boolean; canPaste: boolean }>()
defineEmits<{ (e: 'close'): void; (e: 'copy'): void; (e: 'cut'): void; (e: 'paste'): void; (e: 'selectAll'): void }>()
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="input-ctx-overlay" @click="$emit('close')" @contextmenu.prevent="$emit('close')">
      <div class="input-ctx" :style="{ left: x + 'px', top: y + 'px' }" @click.stop @contextmenu.prevent>
        <button v-if="hasSelection" type="button" @click="$emit('copy')">复制</button>
        <button v-if="hasSelection" type="button" @click="$emit('cut')">剪切</button>
        <button type="button" :disabled="!canPaste" @click="$emit('paste')">粘贴</button>
        <button type="button" @click="$emit('selectAll')">全选</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.input-ctx-overlay { position: fixed; inset: 0; z-index: 20000; }
.input-ctx { position: fixed; min-width: 132px; padding: 4px; border-radius: 10px; background: var(--surface, #fff); border: 1px solid var(--border, #e5e7eb); box-shadow: 0 8px 28px rgba(0,0,0,.18); }
.input-ctx button { display: block; width: 100%; min-height: 38px; padding: 0 14px; border: 0; border-radius: 7px; background: transparent; color: var(--text, #111); font-size: 14px; text-align: left; cursor: pointer; }
.input-ctx button:hover:not(:disabled) { background: var(--primary-soft, #eef4ff); }
.input-ctx button:disabled { opacity: .42; cursor: default; }
</style>
