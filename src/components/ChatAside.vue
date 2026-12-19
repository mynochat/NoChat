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
const { t } = useI18n()

const PREFS_KEY = 'nochat-chat-prefs'
interface ChatPrefs { mute: boolean; pinned: boolean }

const id = computed(() => String(route.params.convId || ''))
const isSelf = computed(() => id.value === store.SELF_CONV)
const isGroup = computed(() => store.groupList.some(g => g.id === id.value))
const peer = computed(() => store.contactList.find(c => c.pubkey === id.value) || null)
const group = computed(() => store.groupList.find(g => g.id === id.value) || null)

const name = computed(() => {
  if (isSelf.value) return '多端传输助手'
  if (isGroup.value) return group.value?.name || '群聊'
  return peer.value ? (peer.value.remark || peer.value.profile?.displayName || '未命名好友') : '未命名好友'
})
const avatar = computed(() => peer.value?.profile?.avatar || '')
const subtitle = computed(() => {
  if (isSelf.value) return '仅本机可见'
  if (isGroup.value) return `${group.value?.members.length || 0} 位成员 · 端到端加密`
  return '端到端加密 · 仅本机保存'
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
  if (isSelf.value) { flash('不能和自己通话'); return }
  if (isGroup.value) { flash('群聊暂不支持通话'); return }
  if (!peer.value) { flash('对方不在通讯录'); return }
  router.push(`/call/${id.value}${video ? '?video=1' : ''}`)
}

function openDetail() { router.push(`/chat/${id.value}/detail`) }
function openSearch() { router.push('/search') }
function openPeer() {
  if (isGroup.value) { router.push(`/group/${id.value}/info`); return }
  if (peer.value) { router.push(`/contacts/${peer.value.pubkey}`); return }
  flash('没有可查看的资料')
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
    <header class="nc-aside__head">聊天信息</header>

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
        <NcIcon name="phone" :size="18" /><span>语音</span>
      </button>
      <button type="button" class="nc-aside__act" :disabled="isSelf || isGroup" @click="call(true)">
        <NcIcon name="video" :size="18" /><span>视频</span>
      </button>
    </div>

    <template v-if="!isSelf && !isGroup && peer">
      <div class="nc-aside__sec">共同好友</div>
      <button type="button" class="nc-aside__row" @click="router.push(`/mutual/${peer.pubkey}`)">
        <NcIcon name="users" :size="17" />
        <span class="nc-aside__label">
          {{ mutuals.length ? `${mutuals.length} 人：${mutuals.slice(0, 3).map(m => m.remark || m.profile?.displayName || '好友').join('、')}` : '暂时没有共同好友' }}
        </span>
        <NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
    </template>

    <template v-if="isGroup">
      <div class="nc-aside__sec">群聊</div>
      <button type="button" class="nc-aside__row" @click="router.push(`/group/${id}/info`)">
        <NcIcon name="users" :size="17" /><span class="nc-aside__label">群资料</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
      <button type="button" class="nc-aside__row" @click="router.push(`/group/${id}/notice`)">
        <NcIcon name="bell" :size="17" /><span class="nc-aside__label">群公告</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
      <button type="button" class="nc-aside__row" @click="router.push(`/group/${id}/members`)">
        <NcIcon name="user" :size="17" /><span class="nc-aside__label">群成员</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
      </button>
    </template>

    <div class="nc-aside__sec">会话</div>
    <button type="button" class="nc-aside__row" @click="toggleMute">
      <NcIcon name="bell" :size="17" />
      <span class="nc-aside__label">消息免打扰</span>
      <span class="nc-aside__state">{{ prefs.mute ? '已开启' : '已关闭' }}</span>
    </button>
    <button type="button" class="nc-aside__row" @click="togglePinned">
      <NcIcon name="inbox" :size="17" />
      <span class="nc-aside__label">置顶聊天</span>
      <span class="nc-aside__state">{{ prefs.pinned ? '已开启' : '已关闭' }}</span>
    </button>
    <button type="button" class="nc-aside__row" @click="openSearch">
      <NcIcon name="search" :size="17" /><span class="nc-aside__label">查找聊天记录</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
    </button>
    <button type="button" class="nc-aside__row" @click="openDetail">
      <NcIcon name="settings" :size="17" /><span class="nc-aside__label">聊天详情</span><NcIcon name="chevron-right" :size="15" class="nc-aside__chev" />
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
.nc-aside__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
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
