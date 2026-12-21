<script setup lang="ts">
import NcIcon from './NcIcon.vue'

type EmptyIcon = 'inbox' | 'message-square' | 'user-plus' | 'search' | 'users' | 'shield' | 'shield-check' | 'settings' | 'user' | 'file' | 'qr-code' | 'heart' | 'alert-circle' | 'lock' | 'key-round'
const props = withDefaults(defineProps<{
  title: string
  description?: string
  descriptionHtml?: boolean
  actionLabel?: string
  icon?: EmptyIcon
  size?: 'normal' | 'compact'
  loading?: boolean
}>(), {
  description: '',
  descriptionHtml: false,
  actionLabel: '',
  icon: 'inbox',
  size: 'normal',
  loading: false,
})
const emit = defineEmits<{ action: [] }>()
</script>

<template>
  <div class="nc-empty-state" :class="'nc-empty-state--' + props.size">
    <div v-if="props.loading" class="nc-empty-state__skeleton" role="status" aria-label="加载中">
      <span class="nc-skeleton nc-skeleton__circle nc-empty-state__skeleton-icon"></span>
      <span class="nc-skeleton nc-skeleton__line nc-skeleton__line--md"></span>
      <span class="nc-skeleton nc-skeleton__line nc-skeleton__line--sm"></span>
    </div>
    <template v-else>
      <div class="nc-empty-state__icon">
        <NcIcon :name="props.icon" :size="props.size === 'compact' ? 30 : 44" />
      </div>
      <h3 class="nc-empty-state__title">{{ props.title }}</h3>
      <p v-if="props.descriptionHtml" class="nc-empty-state__description" v-html="props.description"></p>
      <p v-else-if="props.description" class="nc-empty-state__description">{{ props.description }}</p>
      <button
        v-if="props.actionLabel"
        class="nc-btn nc-btn--primary nc-btn--block nc-empty-state__action"
        type="button"
        :aria-label="props.actionLabel"
        @click="emit('action')"
      >{{ props.actionLabel }}</button>
      <div v-if="$slots.actions" class="nc-empty-state__extra"><slot name="actions" /></div>
    </template>
  </div>
</template>

<style scoped>
.nc-empty-state {
  display: flex; flex-direction: column; align-items: center; text-align: center;
  padding: var(--space-8) var(--space-5) 0; color: var(--text-tertiary);
}
.nc-empty-state--compact { padding: var(--space-4) var(--space-3) var(--space-2); }
.nc-empty-state__icon {
  width: 54px; height: 54px; margin-bottom: 16px;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.nc-empty-state--compact .nc-empty-state__icon { width: 36px; height: 36px; margin-bottom: 8px; }
.nc-empty-state__title {
  margin: 0 0 var(--space-2); font-size: var(--font-md); font-weight: 600; color: var(--text-secondary);
}
.nc-empty-state__description {
  margin: 0; max-width: 320px; font-size: var(--font-14); line-height: 1.7; color: var(--text-tertiary);
}
.nc-empty-state__action { max-width: 260px; margin-top: var(--space-5); }
.nc-empty-state__extra {
  display: flex; flex-direction: column; gap: var(--space-2);
  width: 100%; max-width: 260px; margin-top: var(--space-2);
}
.nc-empty-state__extra :deep(.nc-btn) { margin-top: 0; }
.nc-empty-state__skeleton {
  width: 100%; max-width: 260px;
  display: flex; flex-direction: column; align-items: center;
}
.nc-empty-state__skeleton-icon { margin-bottom: var(--space-4); }
</style>

