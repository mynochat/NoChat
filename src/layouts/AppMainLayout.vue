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

const route = useRoute()
const router = useRouter()
const { isPc, isTablet } = useLayout()

// 聊天/群聊详情页不显示底部 TabBar（微信式：对话内只有输入区，不再叠一层导航）
const hideTabbar = computed(() => /^\/chat\//.test(route.path) || /^\/group\/(?!new$)[^/]+$/.test(route.path))
const pane = computed(() => resolvePane(route.path, !!route.query.c))
const title = computed(() => String((route.meta as Record<string, unknown>).title || ''))
const quickTabs = [
  { path: '/messages', label: '消息', key: 'messages', icon: 'message-square' },
  { path: '/contacts', label: '通讯录', key: 'contacts', icon: 'users' },
  { path: '/circle', label: '发现', key: 'circles', icon: 'circle' },
  { path: '/meet', label: '遇见', key: 'meet', icon: 'compass' },
  { path: '/me', label: '我', key: 'me', icon: 'user' },
] as const

const tabs = [
  { path: '/messages', label: '消息', key: 'messages' },
  { path: '/contacts', label: '通讯录', key: 'contacts' },
  { path: '/circle', label: '发现', key: 'circles' },
  { path: '/me', label: '我', key: 'me' },
] as const

function tabActive(key: string): boolean {
  return pane.value.section === key
}
function quickActive(key: string) {
  if (key === 'me' && route.path.startsWith('/settings')) return false
  return pane.value.section === key
}
function goTab(path: string) {
  if (route.path !== path) router.push(path)
}
</script>

<template>
  <PcShell v-if="isPc" :title="title" :aside="pane.aside">
    <template #rail><AppSideNav /></template>
    <template #list><AppListPane :list="pane.list" /></template>
    <template #main><AppDetailPane /></template>
    <template #aside><ChatAside v-if="pane.aside" /></template>
  </PcShell>

  <TabletShell v-else-if="isTablet" :title="title">
    <template #top>
      <nav class="nc-tab-quick" aria-label="平板主导航">
        <button v-for="item in quickTabs" :key="item.path" type="button" class="nc-tab-quick__btn"
          :class="{ 'is-on': quickActive(item.key) }" :aria-label="item.label" :title="item.label" @click="goTab(item.path)">
          <svg v-if="item.icon === 'circle'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/></svg>
          <svg v-else-if="item.icon === 'compass'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="m15.4 8.6-2 4.8-4.8 2 2-4.8 4.8-2Z"/></svg>
          <NcIcon v-else :name="item.icon" :size="18" />
        </button>
        <button type="button" class="nc-tab-quick__btn" :class="{ 'is-on': route.path.startsWith('/settings') }" aria-label="设置" title="设置" @click="goTab('/settings')">
          <NcIcon name="settings" :size="18" />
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
    <template #main><AppDetailPane /></template>
  </TabletShell>

  <div v-else class="nc-shell">
    <AppDetailPane />
    <nav v-if="!hideTabbar" class="nc-tabbar">
      <button v-for="tab in tabs" :key="tab.path" type="button" class="nc-tab"
        :class="{ 'nc-tab--active': tabActive(tab.key) }" :aria-label="tab.label" @click="goTab(tab.path)">
        <NcIcon v-if="tab.key === 'messages'" name="message-square" :size="22" class="nc-tab__icon" />
        <NcIcon v-else-if="tab.key === 'contacts'" name="users" :size="22" class="nc-tab__icon" />
        <svg v-else-if="tab.key === 'circles'" class="nc-tab__icon" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.4"/></svg>
        <NcIcon v-else name="user" :size="22" class="nc-tab__icon" />
        <span>{{ tab.label }}</span>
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
.nc-tab-quick__btn { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: var(--text-secondary); cursor: pointer; }
.nc-tab-quick__btn:hover { background: var(--search-bg); color: var(--text); }
.nc-tab-quick__btn.is-on { background: var(--primary-soft); color: var(--primary); }
</style>

