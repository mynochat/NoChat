<script setup lang="ts">
// PC 导轨 64：图标导航（消息 / 通讯录 / 发现 / 我），设置只从「我」进入。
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
function badgeText(n: number) { return n > 99 ? '99+' : String(n) }

interface RailItem {
  path: string
  labelKey: 'nav.messages' | 'nav.contacts' | 'nav.discover' | 'nav.me'
  key: 'messages' | 'contacts' | 'circles' | 'me'
  icon: 'message-square' | 'users' | 'compass' | 'user'
}
const items: readonly RailItem[] = [
  { path: '/messages', labelKey: 'nav.messages', key: 'messages', icon: 'message-square' },
  { path: '/contacts', labelKey: 'nav.contacts', key: 'contacts', icon: 'users' },
  { path: '/circle', labelKey: 'nav.discover', key: 'circles', icon: 'compass' },
  { path: '/me', labelKey: 'nav.me', key: 'me', icon: 'user' },
]
function isActive(key: string): boolean {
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
      :aria-label="t(item.labelKey)" :title="t(item.labelKey)" :aria-current="isActive(item.key) ? 'page' : undefined"
      @click="go(item.path)">
      <NcIcon :name="item.icon" :size="20" class="nc-rail-btn__ic" />
      <span v-if="item.key === 'messages' && totalUnread" class="nc-rail-btn__badge">{{ badgeText(totalUnread) }}</span>
    </button>
  </div>
</template>

<style scoped>
.nc-rail-avatar {
  width: 40px; height: 40px; flex: none; margin-bottom: 8px;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--border); border-radius: 9px;
  background: var(--primary-soft); color: var(--primary); cursor: pointer; overflow: hidden;
}
.nc-rail-avatar img { width: 100%; height: 100%; aspect-ratio: 1; object-fit: cover; object-position: center 25%; display: block; }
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
  position: absolute; top: 2px; right: 2px; min-width: 18px; height: 18px; padding: 0 5px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 12px; background: var(--danger); color: #fff;
  font-size: calc(11px * var(--font-scale)); font-weight: 400; line-height: 1;
}
</style>
