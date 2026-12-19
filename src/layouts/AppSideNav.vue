<script setup lang="ts">
// PC 导轨 64：图标导航（消息 / 通讯录 / 圈子 / 遇见 / 我），底部设置。
// 只做导航与未读汇总，不在这里加载任何业务数据。
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { useI18n } from '../i18n/composables/useI18n'
import { resolvePane } from '../composables/useLayout'

const store = useAppStore()
const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const myAvatar = ref('')

const pane = computed(() => resolvePane(route.path, !!route.query.c))
const totalUnread = computed(() => Object.values(store.unread || {}).reduce((n, v) => n + (Number(v) || 0), 0))

type RailIcon = 'message-square' | 'users' | 'user'
interface RailItem {
  path: string
  label: string
  key: 'messages' | 'contacts' | 'circles' | 'meet' | 'me'
  icon: 'message-square' | 'users' | 'circle' | 'compass' | 'user'
  ncIcon: RailIcon
}
const items: readonly RailItem[] = [
  { path: '/messages', label: '消息', key: 'messages', icon: 'message-square', ncIcon: 'message-square' },
  { path: '/contacts', label: '通讯录', key: 'contacts', icon: 'users', ncIcon: 'users' },
  { path: '/circle', label: '发现', key: 'circles', icon: 'circle', ncIcon: 'message-square' },
  { path: '/meet', label: '遇见', key: 'meet', icon: 'compass', ncIcon: 'user' },
  { path: '/me', label: '我', key: 'me', icon: 'user', ncIcon: 'user' },
]
function isActive(key: string): boolean {
  // 设置页只亮底部齿轮，避免「我」和设置同时高亮
  if (key === 'me' && route.path.startsWith('/settings')) return false
  return pane.value.section === key
}
function go(path: string) {
  if (route.path !== path) router.push(path)
}

async function loadAvatar() {
  if (!store.myPub) return
  try { myAvatar.value = (await getProfile(store.myPub))?.avatar || '' } catch { /* 未设置资料 */ }
}

onMounted(loadAvatar)
watch(() => route.path, p => { if (p === '/me' || p.startsWith('/profile')) void loadAvatar() })
</script>

<template>
  <button type="button" class="nc-rail-avatar" :aria-label="t('me.myProfile')" :title="t('me.myProfile')" @click="go('/me')">
    <img v-if="myAvatar" :src="myAvatar" alt="" />
    <NcIcon v-else name="user" :size="19" />
  </button>

  <div class="nc-rail-group">
    <button v-for="item in items" :key="item.path" type="button" class="nc-rail-btn"
      :class="{ 'nc-rail-btn--on': isActive(item.key) }"
      :aria-label="item.label" :title="item.label" :aria-current="isActive(item.key) ? 'page' : undefined"
      @click="go(item.path)">
      <svg v-if="item.icon === 'circle'" class="nc-rail-btn__ic" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.4"/><circle cx="12" cy="12" r="3"/></svg>
      <svg v-else-if="item.icon === 'compass'" class="nc-rail-btn__ic" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="m15.4 8.6-2 4.8-4.8 2 2-4.8 4.8-2Z"/></svg>
      <NcIcon v-else :name="item.ncIcon" :size="20" class="nc-rail-btn__ic" />
      <span v-if="item.key === 'messages' && totalUnread" class="nc-rail-btn__badge">{{ totalUnread > 99 ? '99+' : totalUnread }}</span>
    </button>
  </div>

  <button type="button" class="nc-rail-btn nc-rail-btn--foot" aria-label="设置" title="设置"
    :class="{ 'nc-rail-btn--on': route.path.startsWith('/settings') }" @click="go('/settings')">
    <NcIcon name="settings" :size="20" class="nc-rail-btn__ic" />
  </button>
</template>

<style scoped>
.nc-rail-avatar {
  width: 40px; height: 40px; flex: none; margin-bottom: 8px;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--border); border-radius: 9px;
  background: var(--primary-soft); color: var(--primary); cursor: pointer; overflow: hidden;
}
.nc-rail-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-rail-group { display: flex; flex-direction: column; gap: 4px; width: 100%; align-items: center; }
.nc-rail-btn {
  position: relative; width: 44px; height: 42px; flex: none;
  display: flex; align-items: center; justify-content: center;
  border: 0; border-radius: 10px; background: transparent;
  color: var(--text-secondary); cursor: pointer;
  transition: background .14s ease, color .14s ease;
}
.nc-rail-btn:hover { background: var(--search-bg); color: var(--text); }
.nc-rail-btn--on { background: var(--primary-soft); color: var(--primary); }
.nc-rail-btn--on:hover { background: var(--primary-soft); color: var(--primary); }
.nc-rail-btn__ic { display: block; }
.nc-rail-btn__badge {
  position: absolute; top: 2px; right: 2px; min-width: 16px; height: 16px; padding: 0 4px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 8px; background: var(--primary); color: var(--on-primary);
  font-size: calc(10px * var(--font-scale)); font-weight: 600; line-height: 1;
}
.nc-rail-btn--foot { margin-top: auto; }
</style>
