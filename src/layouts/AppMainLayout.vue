<script setup lang="ts">
// 三端主壳：phone 单栏 / tablet 两栏 / pc 三栏。
// App.vue 只负责欢迎页、身份门禁、全局浮层；这里只做布局与导航。
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import ChatAside from '../components/ChatAside.vue'
import PcShell from './PcShell.vue'
import TabletShell from './TabletShell.vue'
import AppSideNav from './AppSideNav.vue'
import AppListPane from './AppListPane.vue'
import AppDetailPane from './AppDetailPane.vue'
import { resolvePane, useLayout } from '../composables/useLayout'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const { isPc, isTablet } = useLayout()
const store = useAppStore()
const { t } = useI18n()
const totalUnread = computed(() => Object.values(store.unread || {}).reduce((n, v) => n + (Number(v) || 0), 0))
function badgeText(n: number) { return n > 99 ? '99+' : String(n) }
const pane = computed(() => resolvePane(route.path, !!route.query.c))
const title = computed(() => String((route.meta as Record<string, unknown>).title || ''))
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
const isIOS = /iPhone|iPad|iPod/i.test(ua) || (typeof navigator !== 'undefined' && /Macintosh/.test(ua) && (navigator as any).maxTouchPoints > 1)
// /me 在 PC/平板单页平铺全部设置，不再同时渲染左侧 MeNavList（否则左右两个「我」重复）
const hideMeList = computed(() => route.path === '/me')
const routeKey = computed(() => route.fullPath)
const routeTransitionName = computed(() => {
  const meta = route.meta as Record<string, unknown>
  if (meta.sheet === true || meta.dialog === true) return 'nc-sheet'
  return isIOS ? 'nc-route-ios' : 'nc-route-fade'
})
const quickTabs = [
  { path: '/messages', labelKey: 'nav.messages', key: 'messages', icon: 'message-square' },
  { path: '/contacts', labelKey: 'nav.contacts', key: 'contacts', icon: 'users' },
  { path: '/circle', labelKey: 'nav.discover', key: 'circles', icon: 'compass' },
  { path: '/me', labelKey: 'nav.me', key: 'me', icon: 'user' },
] as const

const tabs = [
  { path: '/messages', labelKey: 'nav.messages', key: 'messages' },
  { path: '/contacts', labelKey: 'nav.contacts', key: 'contacts' },
  { path: '/circle', labelKey: 'nav.discover', key: 'circles' },
  { path: '/me', labelKey: 'nav.me', key: 'me' },
] as const

// 只有四个根栏目显示底部 TabBar；会话与二/三级页一律隐藏（route.meta.tab 可显式声明根栏目）
const hideTabbar = computed(() => !route.meta.tab && !tabs.some(t => t.path === route.path))

function tabActive(key: string): boolean {
  return pane.value.section === key
}
function quickActive(key: string) {
  return pane.value.section === key
}
function goTab(path: string) {
  if (route.path !== path) router.push(path)
}
</script>

<template>
  <PcShell v-if="isPc" :title="title" :aside="pane.aside" :show-list="!hideMeList">
    <template #rail><AppSideNav /></template>
    <template #list><AppListPane :list="pane.list" /></template>
    <template #main><Transition :name="routeTransitionName" mode="out-in"><AppDetailPane :key="routeKey" /></Transition></template>
    <template #aside><ChatAside v-if="pane.aside" /></template>
  </PcShell>

  <TabletShell v-else-if="isTablet" :title="title" :show-list="!hideMeList">
    <template #top>
      <nav class="nc-tab-quick" aria-label="平板主导航">
        <button v-for="item in quickTabs" :key="item.path" type="button" class="nc-tab-quick__btn"
          :class="{ 'is-on': quickActive(item.key) }" :aria-label="t(item.labelKey)" :title="t(item.labelKey)" @click="goTab(item.path)">
          <NcIcon :name="item.icon" :size="18" />
          <span v-if="item.key === 'messages' && totalUnread" class="nc-badge nc-tab-quick__badge">{{ badgeText(totalUnread) }}</span>
        </button>
      </nav>
      <button type="button" class="nc-tab-topbtn" aria-label="搜索" title="搜索" @click="goTab('/search')">
        <NcIcon name="search" :size="20" />
      </button>
      <button type="button" class="nc-tab-topbtn" aria-label="添加朋友" title="添加朋友" @click="goTab('/add-friend/no')">
        <NcIcon name="plus" :size="20" />
      </button>
    </template>
    <template #list><AppListPane :list="pane.list" /></template>
    <template #main><Transition :name="routeTransitionName" mode="out-in"><AppDetailPane :key="routeKey" /></Transition></template>
  </TabletShell>

  <div v-else class="nc-shell">
    <Transition :name="routeTransitionName" mode="out-in"><AppDetailPane :key="routeKey" /></Transition>
    <nav v-if="!hideTabbar" class="nc-tabbar">
      <button v-for="tab in tabs" :key="tab.path" type="button" class="nc-tab"
        :class="{ 'nc-tab--active': tabActive(tab.key) }" :aria-label="t(tab.labelKey)" @click="goTab(tab.path)">
        <NcIcon v-if="tab.key === 'messages'" name="message-square" :size="22" class="nc-tab__icon" />
        <NcIcon v-else-if="tab.key === 'contacts'" name="users" :size="22" class="nc-tab__icon" />
        <NcIcon v-else-if="tab.key === 'circles'" name="compass" :size="22" class="nc-tab__icon" />
        <NcIcon v-else name="user" :size="22" class="nc-tab__icon" />
        <span v-if="tab.key === 'messages' && totalUnread" class="nc-badge nc-tab__badge">{{ badgeText(totalUnread) }}</span>
        <span>{{ t(tab.labelKey) }}</span>
      </button>
    </nav>
  </div>
</template>

<style scoped>
.nc-tab-topbtn {
  width: 36px; height: 36px; display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface); color: var(--text-secondary); cursor: pointer;
}
.nc-tab-topbtn:hover { border-color: var(--brand-line); color: var(--primary); }
.nc-tab-quick { display: flex; align-items: center; gap: 2px; margin-right: 6px; }
.nc-tab-quick__btn { position: relative; width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: var(--text-secondary); cursor: pointer; }
.nc-tab-quick__badge.nc-badge { position: absolute; top: 0; right: 0; min-width: 16px; height: 16px; padding: 0 4px; background: var(--danger); color: #fff; font-size: calc(9px * var(--font-scale)); }
.nc-tab__badge.nc-badge { position: absolute; top: 5px; left: calc(50% + 6px); min-width: 16px; height: 16px; padding: 0 4px; background: var(--danger); color: #fff; font-size: calc(9px * var(--font-scale)); }
.nc-tab-quick__btn:hover { background: var(--search-bg); color: var(--text); }
.nc-tab-quick__btn.is-on { background: var(--primary-soft); color: var(--primary); }
</style>

