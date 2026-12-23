<script setup lang="ts">
/**
 * 平板壳（画布 #tablet-landscape / #tablet-resize）
 * 顶栏 70 + 列表 248 + 主区 flex。竖屏窄于 768 时由 useLayout 落回手机单栏。
 */
withDefaults(defineProps<{ title?: string; showList?: boolean }>(), { title: '', showList: true })

const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || (import.meta.env.BASE_URL + 'nc-logo-vector.svg')
</script>

<template>
  <div class="nc-tab-shell">
    <header class="nc-tab-shell__top">
      <img class="nc-tab-shell__logo" :src="logoSrc" alt="NoChat" />
      <div class="nc-tab-shell__heading">
        <span class="nc-tab-shell__brand">NoChat</span>
        <span v-if="title" class="nc-tab-shell__title">{{ title }}</span>
      </div>
      <div class="nc-tab-shell__actions"><slot name="top" /></div>
    </header>
    <div class="nc-tab-shell__body">
      <section v-if="showList" class="nc-tab-shell__list" aria-label="列表">
        <slot name="list" />
      </section>
      <main class="nc-tab-shell__main">
        <slot name="main" />
      </main>
    </div>
  </div>
</template>

<style scoped>
.nc-tab-shell {
  display: flex; flex-direction: column;
  height: 100%; min-height: 0; overflow: hidden;
  background: var(--surface); color: var(--text);
}
/* 顶栏 70 */
.nc-tab-shell__top {
  flex: 0 0 70px; height: 70px; display: flex; align-items: center; gap: 12px;
  padding: 0 18px; background: var(--topbar-bg); border-bottom: 1px solid var(--border);
}
.nc-tab-shell__logo { width: 34px; height: 34px; border-radius: 8px; display: block; }
.nc-tab-shell__heading { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.nc-tab-shell__brand { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); letter-spacing: .02em; }
.nc-tab-shell__title {
  font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.nc-tab-shell__actions { display: flex; align-items: center; gap: 8px; flex: none; }

.nc-tab-shell__body { flex: 1; min-height: 0; display: flex; }

/* 列表 248 */
.nc-tab-shell__list {
  flex: 0 0 248px; width: 248px; min-width: 0;
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--list-bg); border-right: 1px solid var(--border);
}
.nc-tab-shell__list :deep(> .nc-page) { height: 100%; border: 0; }
.nc-tab-shell__list :deep(.nc-header) { min-height: 54px; padding-left: 12px; padding-right: 12px; }
.nc-tab-shell__list :deep(.nc-search) { padding-left: 10px; padding-right: 10px; }

.nc-tab-shell__main {
  flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column;
  background: var(--bg-subtle); overflow: hidden;
}
</style>
