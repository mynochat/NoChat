<script setup lang="ts">
// 「我」列表列（PC/平板）：资料头 + 二级页入口。
// 与手机 /me 页共用同一份 store，不重复请求；头像/昵称读本机 profile。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { readMyProfileSnapshot } from '../core/profile-cache'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const myAvatar = ref('')
const myName = ref('')

const newFriendsBadge = computed(() => (store.unreadRequests || 0) + (store.unreadIntros || 0))

function go(path: string) {
  if (route.path !== path) router.push(path)
}

async function loadProfile() {
  const snap = await readMyProfileSnapshot()
  if (snap) {
    myAvatar.value = snap.avatar || myAvatar.value
    myName.value = snap.displayName.trim() || myName.value || t('me.title')
  }
  if (!store.myPub) return
  try {
    const p = await getProfile(store.myPub)
    myAvatar.value = p?.avatar || myAvatar.value
    myName.value = p?.displayName || myName.value || t('me.title')
  } catch { /* 还没资料 */ }
}

onMounted(() => {
  void loadProfile()
  window.addEventListener('nochat:profile-updated', loadProfile)
  window.addEventListener('nochat:sync-applied', loadProfile)
})
onUnmounted(() => {
  window.removeEventListener('nochat:profile-updated', loadProfile)
  window.removeEventListener('nochat:sync-applied', loadProfile)
})
// 资料编辑回来刷新列表头，不重建整个壳
watch(() => route.path, p => { if (p === '/me' || p.startsWith('/profile')) void loadProfile() })
</script>

<template>
  <div class="nc-pane nc-pane-me">
    <header class="nc-pane__head">
      <span class="nc-pane__title">{{ t('me.title') }}</span>
    </header>
    <div class="nc-pane__body">
      <button type="button" class="nc-me-card" @click="go('/me')">
        <span class="nc-me-card__avatar">
          <img v-if="myAvatar" :src="myAvatar" alt="" />
          <NcIcon v-else name="user" :size="22" />
        </span>
        <span class="nc-me-card__body">
          <span class="nc-me-card__name">{{ myName || t('me.title') }}</span>
          <span class="nc-me-card__sub">{{ store.myNC || t('common.unset') }}</span>
        </span>
        <NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>

      <div class="nc-pane__sec">{{ t('me.sec.identity') }}</div>
      <button type="button" class="nc-pane-row" @click="go('/me/profile')">
        <NcIcon name="user" :size="18" /><span class="nc-pane-row__label">{{ t('me.myProfile') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/profile/edit')">
        <NcIcon name="square-pen" :size="18" /><span class="nc-pane-row__label">{{ t('me.editProfile') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/settings/nc')">
        <NcIcon name="user" :size="18" /><span class="nc-pane-row__label">{{ t('me.ncEntry') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/me/qr')">
        <NcIcon name="qr-code" :size="18" /><span class="nc-pane-row__label">{{ t('me.myQr') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>

      <div class="nc-pane__sec">{{ t('me.sec.friends') }}</div>
      <button type="button" class="nc-pane-row" @click="go('/requests')">
        <NcIcon name="user-plus" :size="18" /><span class="nc-pane-row__label">{{ t('contacts.newFriends') }}</span>
        <span v-if="newFriendsBadge" class="nc-badge">{{ newFriendsBadge > 99 ? '99+' : newFriendsBadge }}</span>
        <NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/add-friend/no')">
        <NcIcon name="plus" :size="18" /><span class="nc-pane-row__label">{{ t('requests.add') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>

      <div class="nc-pane__sec">{{ t('settings.title') }}</div>
      <button type="button" class="nc-pane-row" @click="go('/settings/language')">
        <NcIcon name="message-square" :size="18" /><span class="nc-pane-row__label">{{ t('settings.language') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/settings/font')">
        <NcIcon name="file" :size="18" /><span class="nc-pane-row__label">{{ t('settings.fontSize') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/settings/appearance')">
        <NcIcon name="settings" :size="18" /><span class="nc-pane-row__label">{{ t('me.theme.title') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/settings/network')">
        <NcIcon name="signal" :size="18" /><span class="nc-pane-row__label">{{ t('network.title') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/privacy')">
        <NcIcon name="shield" :size="18" /><span class="nc-pane-row__label">{{ t('settings.privacy') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/account/security')">
        <NcIcon name="lock" :size="18" /><span class="nc-pane-row__label">{{ t('settings.accountSecurity') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>

      <div class="nc-pane__sec">{{ t('settings.sec.account') }}</div>
      <button type="button" class="nc-pane-row" @click="go('/devices')">
        <NcIcon name="phone-device" :size="18" /><span class="nc-pane-row__label">{{ t('me.devices.title') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
      <button type="button" class="nc-pane-row" @click="go('/settings/clear-data')">
        <NcIcon name="trash" :size="18" /><span class="nc-pane-row__label">{{ t('clear.title') }}</span><NcIcon name="chevron-right" :size="16" class="nc-pane__chev" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.nc-pane { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--list-bg); }
.nc-pane__head {
  flex: none; min-height: 54px; display: flex; align-items: center; padding: 0 14px;
  background: var(--topbar-bg); border-bottom: 1px solid var(--row-line);
}
.nc-pane__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-pane__body { flex: 1; min-height: 0; overflow-y: auto; }
.nc-me-card {
  width: 100%; display: flex; align-items: center; gap: 10px; padding: 14px;
  border: 0; border-bottom: 1px solid var(--row-line); background: var(--surface);
  text-align: left; cursor: pointer;
}
.nc-me-card:hover { background: var(--surface-tint); }
.nc-me-card__avatar {
  width: 44px; height: 44px; flex: none; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  border-radius: 9px; background: var(--primary-soft); color: var(--primary);
}
.nc-me-card__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-me-card__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.nc-me-card__name { font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-me-card__sub { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-pane__sec { padding: 8px 14px 6px; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); background: var(--list-bg); border-bottom: 1px solid var(--row-line); }
.nc-pane-row {
  width: 100%; min-height: 48px; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); color: var(--text); font-size: calc(14px * var(--font-scale)); text-align: left; cursor: pointer;
}
.nc-pane-row:hover { background: var(--surface-tint); }
.nc-pane-row__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-pane__chev { color: var(--text-tertiary); flex: none; }
</style>
