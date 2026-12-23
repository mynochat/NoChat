<script setup lang="ts">
/**
 * PC 壳（画布 #pc-window / #pc-main）
 * 标题栏 38 + 导轨 64 + 列表 300 + 主区 flex + 资料栏 290。
 * 只做骨架与 1px 分隔线：无阴影、无渐变、头像由槽内组件保持圆角方形。
 */
withDefaults(defineProps<{
  title?: string
  /** 是否显示右侧资料栏（聊天/群聊才开） */
  aside?: boolean
  /** 列表列是否渲染（/me 单页平铺时隐藏，避免「我」在左右重复） */
  showList?: boolean
}>(), { title: '', aside: false, showList: true })

// Electron 桌面版用原生标题栏，隐藏应用内标题栏，避免左上角图标+名称重复
const isDesktop = typeof window !== 'undefined' && !!(window as unknown as { nochatDesktop?: { isDesktop?: boolean } }).nochatDesktop?.isDesktop
const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || (import.meta.env.BASE_URL + 'nc-logo-vector.svg')
</script>

<template>
  <div class="nc-pc">
    <header v-if="!isDesktop" class="nc-pc__titlebar">
      <img class="nc-pc__logo" :src="logoSrc" alt="NoChat" />
      <span class="nc-pc__name">NoChat</span>
      <span v-if="title" class="nc-pc__title">{{ title }}</span>
      <span class="nc-pc__trail"><slot name="trail">端到端加密</slot></span>
    </header>
    <div class="nc-pc__body">
      <nav class="nc-pc__rail" aria-label="主导航">
        <slot name="rail" />
      </nav>
      <section v-if="showList" class="nc-pc__list" aria-label="列表">
        <slot name="list" />
      </section>
      <main class="nc-pc__main">
        <slot name="main" />
      </main>
      <aside v-if="aside" class="nc-pc__aside" aria-label="会话资料">
        <slot name="aside" />
      </aside>
    </div>
  </div>
</template>

<style scoped>
.nc-pc {
  display: flex; flex-direction: column;
  height: 100%; min-height: 0; overflow: hidden;
  background: var(--surface); color: var(--text);
}
.nc-pc__titlebar {
  flex: 0 0 38px; height: 38px; display: flex; align-items: center; gap: 8px;
  padding: 0 12px; background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.nc-pc__logo { width: 20px; height: 20px; border-radius: 5px; display: block; }
.nc-pc__name { font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text-secondary); letter-spacing: .01em; }
.nc-pc__title {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary);
}
.nc-pc__title::before { content: '·'; margin-right: 8px; color: var(--border-strong); }
.nc-pc__trail { margin-left: auto; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); white-space: nowrap; }

.nc-pc__body { flex: 1; min-height: 0; display: flex; }

/* 导轨 64 */
.nc-pc__rail {
  flex: 0 0 64px; width: 64px; min-width: 0;
  display: flex; flex-direction: column; align-items: center; gap: 4px;
  padding: 10px 0; background: var(--topbar-bg);
  border-right: 1px solid var(--border); overflow-y: auto;
}

/* 列表 300 */
.nc-pc__list {
  flex: 0 0 300px; width: 300px; min-width: 0;
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--list-bg); border-right: 1px solid var(--border);
}
.nc-pc__list :deep(> .nc-page) { height: 100%; border: 0; }
.nc-pc__list :deep(.nc-header) { min-height: 54px; padding-left: 14px; padding-right: 14px; }
.nc-pc__list :deep(.nc-search) { padding-left: 12px; padding-right: 12px; }

/* 主区 */
.nc-pc__main {
  flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column;
  background: var(--bg-subtle); overflow: hidden;
}

/* 资料栏 290 */
.nc-pc__aside {
  flex: 0 0 290px; width: 290px; min-width: 0;
  background: var(--surface); border-left: 1px solid var(--border); overflow-y: auto;
}
</style>
