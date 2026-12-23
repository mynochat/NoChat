<script setup lang="ts">
// PC 右侧会话资料栏 290：头像/名字、通话入口、共同好友、会话开关与详情入口。
// 与 ChatDetailView 共用同一个 localStorage 偏好表（nochat-chat-prefs），两边状态一致。
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import NcIcon from './NcIcon.vue'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import type { Contact } from '../core/types'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const PREFS_KEY = 'nochat-chat-prefs'
interface ChatPrefs { mute: boolean; pinned: boolean }

// 群聊路由参数是 :gid（/group/:gid），单聊是 :convId —— 两边都要认，否则群聊资料栏会显示成「未命名好友」
const id = computed(() => String(route.params.convId || route.params.gid || ''))
const isSelf = computed(() => id.value === store.SELF_CONV)
const isGroup = computed(() => store.groupList.some(g => g.id === id.value))
const peer = computed(() => store.contactList.find(c => c.pubkey === id.value) || null)
const group = computed(() => store.groupList.find(g => g.id === id.value) || null)

const name = computed(() => {
  if (isSelf.value) return t('home.self')
  if (isGroup.value) return group.value?.name || t('contacts.groups')
  return peer.value ? (peer.value.remark || peer.value.profile?.displayName || t('common.unnamedFriend')) : t('common.unnamedFriend')
})
const avatar = computed(() => peer.value?.profile?.avatar || '')
const subtitle = computed(() => {
  if (isSelf.value) return t('aside.selfOnly')
  if (isGroup.value) return `${t('group.memberCount', { count: group.value?.members.length || 0 })} · ${t('about.e2ee')}`
  return `${t('about.e2ee')} · ${t('aside.localOnly')}`
})
const listSep = computed(() => (locale.value === 'en' ? ', ' : '、'))
const mutualLine = computed(() => {
  if (!mutuals.value.length) return t('aside.friendsNone')
  const names = mutuals.value.slice(0, 3).map(m => m.remark || m.profile?.displayName || t('aside.friend')).join(listSep.value)
  return t('aside.people', { n: mutuals.value.length }) + names
})

const mutuals = ref<Contact[]>([])
const prefs = ref<ChatPrefs>({ mute: false, pinned: false })
const toast = ref('')

function flash(msg: string) {
  toast.value = msg
  window.setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2400)
}

function readPrefs(): ChatPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    const table = raw ? JSON.parse(raw) as Record<string, ChatPrefs> : {}
    return table[id.value] || { mute: false, pinned: false }
  } catch { return { mute: false, pinned: false } }
}
function savePrefs(next: ChatPrefs) {
  prefs.value = next
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    const table = raw ? JSON.parse(raw) as Record<string, ChatPrefs> : {}
    table[id.value] = next
    localStorage.setItem(PREFS_KEY, JSON.stringify(table))
  } catch { /* 存不下不影响本次 */ }
}

function toggleMute() { savePrefs({ ...prefs.value, mute: !prefs.value.mute }) }
function togglePinned() { savePrefs({ ...prefs.value, pinned: !prefs.value.pinned }) }

function call(video: boolean) {
  if (isSelf.value) { flash(t('aside.callSelf')); return }
  if (isGroup.value) { flash(t('chatDetail.groupNoCall')); return }
  if (!peer.value) { flash(t('chatDetail.notInContacts')); return }
  router.push(`/call/${id.value}${video ? '?video=1' : ''}`)
}

function openDetail() { router.push(`/chat/${id.value}/detail`) }
function openSearch() { router.push('/search') }
function openPeer() {
  if (isGroup.value) { router.push(`/group/${id.value}/info`); return }
  if (peer.value) { router.push(`/contacts/${peer.value.pubkey}`); return }
  flash(t('aside.noProfile'))
}

async function load() {
  prefs.value = readPrefs()
  mutuals.value = []
  if (!id.value || isSelf.value || isGroup.value || !peer.value) return
  try { mutuals.value = await store.mutualOf(id.value) } catch { mutuals.value = [] }
}

onMounted(load)
watch(id, load)
</script>

<template>
  <div class="nc-aside">
    <header class="nc-aside__head">{{ t('aside.title') }}</header>

    <button type="button" class="nc-aside__profile" @click="openPeer">
      <span class="nc-aside__avatar">
        <img v-if="avatar" :src="avatar" alt="" />
        <template v-else>{{ name.slice(0, 1) }}</template>
      </span>
      <span class="nc-aside__name">{{ name }}</span>
      <span class="nc-aside__sub">{{ subtitle }}</span>
    </button>

    <div class="nc-aside__acts">
      <button type="button" class="nc-aside__act" :disabled="isSelf || isGroup" @click="call(false)">
        <NcIcon name="phone" :size="18" /><span>{{ t('aside.voice') }}</span>
      </button>
      <button type="button" class="nc-aside__act" :disabled="isSelf || isGroup" @click="call(true)">
        <NcIcon name="video" :size="18" /><span>{{ t('aside.video') }}</span>
      </button>
    </div>

    <template v-if="!isSelf && !isGroup && peer">
      <div class="nc-aside__sec">{{ t('mutual.title') }}</div>
      <button type="button" class="nc-aside__row" @click="router.push(`/mutual/${peer.pubkey}`)">
        <NcIcon name="users" :size="17" />
        <span class="nc-aside__label">
          {{ mutualLine }}
        </span>
        <NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
    </template>

    <template v-if="isGroup">
      <div class="nc-aside__sec">{{ t('contacts.groups') }}</div>
      <button type="button" class="nc-aside__row" @click="router.push(`/group/${id}/info`)">
        <NcIcon name="users" :size="17" /><span class="nc-aside__label">{{ t('group.info.title') }}</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
      <button type="button" class="nc-aside__row" @click="router.push(`/group/${id}/notice`)">
        <NcIcon name="bell" :size="17" /><span class="nc-aside__label">{{ t('group.notice') }}</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
      <button type="button" class="nc-aside__row" @click="router.push(`/group/${id}/members`)">
        <NcIcon name="user" :size="17" /><span class="nc-aside__label">{{ t('group.members') }}</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
    </template>

    <div class="nc-aside__sec">{{ t('aside.session') }}</div>
    <button type="button" class="nc-aside__row" @click="toggleMute">
      <NcIcon name="bell" :size="17" />
      <span class="nc-aside__label">{{ t('chatDetail.mute') }}</span>
      <span class="nc-aside__state">{{ prefs.mute ? t('me.notify.on') : t('me.notify.off') }}</span>
    </button>
    <button type="button" class="nc-aside__row" @click="togglePinned">
      <NcIcon name="inbox" :size="17" />
      <span class="nc-aside__label">{{ t('chatDetail.pin') }}</span>
      <span class="nc-aside__state">{{ prefs.pinned ? t('me.notify.on') : t('me.notify.off') }}</span>
    </button>
    <button type="button" class="nc-aside__row" @click="openSearch">
      <NcIcon name="search" :size="17" /><span class="nc-aside__label">{{ t('chatDetail.findHistory') }}</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
    </button>
    <button type="button" class="nc-aside__row" @click="openDetail">
      <NcIcon name="settings" :size="17" /><span class="nc-aside__label">{{ t('chat.detail.title') }}</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
    </button>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.nc-aside { display: flex; flex-direction: column; min-height: 100%; background: var(--surface); }
.nc-aside__head {
  flex: none; min-height: 54px; display: flex; align-items: center; padding: 0 16px;
  font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text);
  background: var(--topbar-bg); border-bottom: 1px solid var(--row-line);
}
.nc-aside__profile {
  width: 100%; display: flex; flex-direction: column; align-items: center; gap: 4px;
  padding: 20px 16px 16px; border: 0; border-bottom: 1px solid var(--row-line);
  background: transparent; cursor: pointer; text-align: center;
}
.nc-aside__avatar {
  width: 64px; height: 64px; margin-bottom: 6px; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  border-radius: 13px; background: var(--primary-soft); color: var(--primary);
  font-size: calc(20px * var(--font-scale)); font-weight: 600;
}
.nc-aside__avatar img { width: 100%; height: 100%; aspect-ratio: 1; object-fit: cover; object-position: center 25%; display: block; }
.nc-aside__name { font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-aside__sub { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.nc-aside__acts { display: flex; gap: 8px; padding: 12px 16px; border-bottom: 1px solid var(--row-line); }
.nc-aside__act {
  flex: 1; min-height: 38px; display: flex; align-items: center; justify-content: center; gap: 6px;
  border: 1px solid var(--border); border-radius: 8px; background: var(--surface);
  color: var(--text); font-size: calc(12px * var(--font-scale)); cursor: pointer;
}
.nc-aside__act:hover:not(:disabled) { border-color: var(--brand-line); color: var(--primary); }
.nc-aside__act:disabled { opacity: .45; cursor: default; }
.nc-aside__sec { padding: 8px 16px 6px; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); background: var(--list-bg); border-bottom: 1px solid var(--row-line); }
.nc-aside__row {
  width: 100%; min-height: 46px; display: flex; align-items: center; gap: 10px;
  padding: 0 16px; border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); color: var(--text); font-size: calc(13px * var(--font-scale)); text-align: left; cursor: pointer;
}
.nc-aside__row:hover { background: var(--surface-tint); }
.nc-aside__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-aside__state { flex: none; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.nc-aside__chev { color: var(--text-tertiary); flex: none; }
.nc-aside__foot { margin: auto 0 0; padding: 16px; font-size: calc(11px * var(--font-scale)); line-height: 1.6; color: var(--text-tertiary); }
</style>
