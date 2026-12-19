<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import { listMissedCalls, clearMissedCall, type MissedCall } from '../core/call'
import * as db from '../core/db'
import type { Message, Contact } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import { readPrivacyPrefs, PRIVACY_PREFS_EVENT } from '../core/privacy-prefs'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()
const showMenu = ref(false)
const pickContact = ref(false)
const lastById = ref<Record<string, Message>>({})
const missedCalls = ref<MissedCall[]>([])
const previewEnabled = ref(true)
function refreshPreview() { previewEnabled.value = readPrivacyPrefs().preview }

// 层 0：未接来电（一键回拨）。
async function loadMissed() { missedCalls.value = await listMissedCalls() }
function missedName(m: MissedCall): string {
  const c = store.contactList.find(x => x.pubkey === m.peerPub)
  return (c && (c.remark || c.profile?.displayName)) || t('common.unnamedFriend')
}
function missedTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
async function redial(m: MissedCall) {
  await clearMissedCall(m.sid)
  missedCalls.value = missedCalls.value.filter(x => x.sid !== m.sid)
  router.push({ path: `/call/${m.peerPub}`, query: m.video ? { video: '1' } : {} })
}
const allMessages = ref<Message[]>([])
const searchQuery = ref('')
const toast = ref('')

function flash(msg: string, ms = 3000) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, ms)
}

// 转话站掉线：顶部给一条不拦截的提示，别让用户以为"消息坏了"
const relayStatus = ref(relay.getStatus())
const relayDown = computed(() => relayStatus.value === 'offline')
let relayTimer: ReturnType<typeof setInterval> | null = null

// 每个会话的最后一条消息摘要
async function loadLast() {
  const ids = [
    ...store.contactList.map(c => c.pubkey),
    ...store.groupList.map(g => g.id)
  ]
  const map: Record<string, Message> = {}
  const all: Message[] = []
  await Promise.all(ids.map(async id => {
    try {
      const ms = await db.listMessages(id)
      if (ms.length) map[id] = ms[ms.length - 1]
      all.push(...ms)
    } catch { /* ignore */ }
  }))
  lastById.value = map
  allMessages.value = all
  await loadMissed()
}

// 搜索：按会话名 / 消息正文过滤；命中消息显示在哪段对话里。
const q = computed(() => searchQuery.value.trim().toLowerCase())
const matchedContacts = computed(() => q.value
  ? store.contactList.filter(c => nameOf(c).toLowerCase().includes(q.value))
  : store.contactList)
const matchedGroups = computed(() => q.value
  ? store.groupList.filter(g => (g.name || t('contacts.groups')).toLowerCase().includes(q.value))
  : store.groupList)
const matchedMessages = computed(() => {
  if (!q.value || !previewEnabled.value) return []
  return allMessages.value
    .filter(m => (m.plaintext || '').toLowerCase().includes(q.value))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 30)
})
function convLabel(id: string): string {
  const c = store.contactList.find(x => x.pubkey === id)
  if (c) return nameOf(c)
  const g = store.groupList.find(x => x.id === id)
  return g ? (g.name || t('contacts.groups')) : t('home.self')
}
function goMessage(m: Message) {
  searchQuery.value = ''
  if (m.convId === store.SELF_CONV) router.push('/chat/' + store.SELF_CONV)
  else if (store.groupList.some(g => g.id === m.convId)) router.push('/group/' + m.convId)
  else router.push('/chat/' + m.convId)
}

function summary(id: string): string {
  const m = lastById.value[id]
  if (!m) return t('msg.empty')
  // 隐私设置「显示消息内容预览」关掉后，不显示正文摘要
  if (!previewEnabled.value) {
    if (m.type === 'text' || m.type === 'emoji') return t('msg.summary.text')
    if (m.type === 'image') return t('msg.summary.image')
    if (m.type === 'voice') return t('msg.summary.voice')
    return t('msg.summary.text')
  }
  if (m.type === 'text') return m.plaintext || t('chat.msg.placeholder')
  if (m.type === 'emoji') return m.plaintext || t('msg.summary.emoji')
  if (m.type === 'image') return t('chat.image.placeholder')
  if (m.type === 'voice') return t('msg.summary.voice')
  return t('chat.msg.placeholder')
}

function nameOf(c: Contact): string {
  return c.remark || c.profile?.displayName || t('common.unnamedFriend')
}

function avatarOf(c: Contact): string { return c.profile?.avatar || '' }

function unreadOf(id: string): number { return store.unread[id] || 0 }

/** 会话行右侧时间：画布 .meta .time（12 / --text-3），今天只显示 HH:MM，更早显示「昨天」/「MM-DD」 */
function timeOf(id: string): string {
  const m = lastById.value[id]
  if (!m) return ''
  const d = new Date(m.ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  if (isYest) return t('time.yesterday')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 「发给自己」行的时间与摘要：画布口径 10:32 / 「发给自己的消息·文件·图片」 */
const selfTime = computed(() => timeOf(store.SELF_CONV))
const selfSummary = computed(() => {
  const m = lastById.value[store.SELF_CONV]
  if (!m) return t('msg.self.desc')
  if (!previewEnabled.value) {
    if (m.type === 'image') return t('msg.summary.image')
    if (m.type === 'voice') return t('msg.summary.voice')
    if (m.type === 'file') return t('msg.summary.file')
    return t('msg.summary.text')
  }
  if (m.type === 'text') return m.plaintext || t('chat.msg.placeholder')
  if (m.type === 'emoji') return m.plaintext || t('msg.summary.emoji')
  if (m.type === 'image') return t('chat.image.placeholder')
  if (m.type === 'voice') return t('msg.summary.voice')
  if (m.type === 'file') return t('chat.file.placeholder')
  return t('chat.msg.placeholder')
})

function goChat(id: string) { router.push('/chat/' + id) }
function goGroup(id: string) { router.push('/group/' + id) }

async function createGroup() {
  showMenu.value = false
  const id = await store.createGroup()
  router.push('/group/' + id)
}

async function startDM(pubkey: string) {
  pickContact.value = false
  router.push('/chat/' + pubkey)
}

onMounted(async () => {
  refreshPreview()
  window.addEventListener(PRIVACY_PREFS_EVENT, refreshPreview)
  await store.refresh()
  await loadLast()
  // 刚配对完成的轻提示，不拦路
  const notice = sessionStorage.getItem('nochat_pair_notice')
  if (notice) {
    sessionStorage.removeItem('nochat_pair_notice')
    flash(notice, 3500)

  }
  relayTimer = setInterval(() => { relayStatus.value = relay.getStatus() }, 2000)
})

onUnmounted(() => {
  if (relayTimer) clearInterval(relayTimer)
  window.removeEventListener(PRIVACY_PREFS_EVENT, refreshPreview)
})
</script>

<template>
  <section class="nc-page nc-page--list nc-msg-page">
    <header class="nc-header nc-header--top">
      <span class="nc-header__title">NoChat</span>
    </header>

    <!-- 连不上转话站：如实告诉用户现在收不到新消息，并给一条能走的路（方案 §5 / §6.3） -->
    <div v-if="relayDown" class="nc-banner nc-banner--warn">
      <div class="nc-banner__body">
        {{ t('msg.relay.down') }}
      </div>
      <button class="nc-btn nc-btn--sm nc-btn--ghost" @click="router.push('/me')">{{ t('msg.relay.switch') }}</button>
    </div>

    <div class="nc-page__body">
      <label class="nc-search nc-u-mb-3">
        <NcIcon name="search" :size="18"  />
        <input v-model="searchQuery" type="search" :placeholder="t('msg.search.placeholder')" :aria-label="t('common.search')" />
      </label>

      <ul v-if="!q" class="nc-list nc-u-mb-3">
        <li class="nc-list-item nc-list-item--pinned" @click="goChat(store.SELF_CONV)" role="button" tabindex="0">
          <span class="nc-avatar nc-avatar--tint">
            <NcIcon name="paperclip" :size="22"  />
          </span>
          <div class="nc-list-item__body">
            <div class="nc-list-item__l1">
              <span class="nc-list-item__name">{{ t('home.self') }}</span>
              <span class="nc-list-item__ags"><span class="nc-list-item__time">{{ selfTime }}</span></span>
            </div>
            <div class="nc-list-item__desc">{{ selfSummary }}</div>
          </div>
        </li>
        <li class="nc-list-item" @click="router.push('/requests')" role="button" tabindex="0">
          <span class="nc-avatar nc-avatar--tint">
            <NcIcon name="user-plus" :size="24"  />
          </span>
          <div class="nc-list-item__body">
            <div class="nc-list-item__l1">
              <span class="nc-list-item__name">{{ t('contacts.newFriends') }}</span>
              <span class="nc-list-item__ags">
                <span v-if="store.requests.length" class="nc-badge nc-badge--alert">{{ store.requests.length }}</span>
              </span>
            </div>
            <div class="nc-list-item__desc">{{ store.requests.length ? t('msg.requests.lead') : t('msg.requests.none') }}</div>
          </div>
        </li>
      </ul>

      <NcEmptyState
        v-if="!store.contactList.length && !store.groupList.length"
        icon="message-square"
        :title="t('msg.empty')"
        :action-label="t('msg.addFirst')"
        @action="router.push('/add-friend/no')"
      />

      <template v-else>
        <NcEmptyState
          v-if="q && !matchedContacts.length && !matchedGroups.length && !matchedMessages.length"
          icon="search"
          :title="t('msg.noResult')"
          :description="t('msg.tryAnother')"
        />
        <template v-if="matchedContacts.length">
          <div class="nc-section-title">{{ t('msg.privateChat') }}</div>
          <!-- 层 0：未接来电（一键回拨） -->
      <div v-if="missedCalls.length" class="nc-missed-calls">
        <div v-for="m in missedCalls" :key="m.sid" class="nc-missed-call" role="button" tabindex="0" @click="redial(m)">
          <NcIcon class="nc-missed-call__ico" :name="m.video ? 'video' : 'phone'" :size="16" />
          <span class="nc-missed-call__body">
            <span class="nc-missed-call__title">{{ missedName(m) }} · {{ m.direction === 'in' ? '未接来电' : '对方未接听' }}</span>
            <span class="nc-missed-call__time">{{ missedTime(m.ts) }} · 点击回拨</span>
          </span>
        </div>
      </div>

      <ul class="nc-list">
            <li v-for="c in matchedContacts" :key="c.pubkey" class="nc-list-item" @click="goChat(c.pubkey)" role="button" tabindex="0">
              <span class="nc-avatar">
                <img v-if="avatarOf(c)" :src="avatarOf(c)" :alt="nameOf(c)" />
                <template v-else>{{ nameOf(c).slice(0, 1) }}</template>
              </span>
              <div class="nc-list-item__body">
                <div class="nc-list-item__l1">
                  <span class="nc-list-item__name">{{ nameOf(c) }}</span>
                  <span class="nc-list-item__ags">
                    <span v-if="unreadOf(c.pubkey)" class="nc-badge">{{ unreadOf(c.pubkey) }}</span>
                    <span class="nc-list-item__time">{{ timeOf(c.pubkey) }}</span>
                  </span>
                </div>
                <div class="nc-list-item__desc">{{ summary(c.pubkey) }}</div>
              </div>
            </li>
          </ul>
        </template>

        <template v-if="matchedGroups.length">
          <div class="nc-section-title">{{ t('contacts.groups') }}</div>
          <ul class="nc-list">
            <li v-for="g in matchedGroups" :key="g.id" class="nc-list-item" @click="goGroup(g.id)" role="button" tabindex="0">
              <span class="nc-avatar">{{ t('msg.groupShort') }}</span>
              <div class="nc-list-item__body">
                <div class="nc-list-item__l1">
                  <span class="nc-list-item__name">{{ g.name || t('contacts.groups') }}（{{ t('msg.group.memberCount', { n: g.members.length }) }}）</span>
                  <span class="nc-list-item__ags">
                    <span v-if="unreadOf(g.id)" class="nc-badge">{{ unreadOf(g.id) }}</span>
                    <span class="nc-list-item__time">{{ timeOf(g.id) }}</span>
                  </span>
                </div>
                <div class="nc-list-item__desc">{{ summary(g.id) }}</div>
              </div>
            </li>
          </ul>
        </template>

        <template v-if="q && matchedMessages.length">
          <div class="nc-section-title">{{ t('msg.chatResults', { n: matchedMessages.length }) }}</div>
          <ul class="nc-list">
            <li v-for="m in matchedMessages" :key="m.id" class="nc-list-item" @click="goMessage(m)" role="button" tabindex="0">
              <div class="nc-list-item__body">
                <div class="nc-list-item__l1">
                  <span class="nc-list-item__name nc-search-msg__conv">{{ convLabel(m.convId) }}</span>
                </div>
                <div class="nc-list-item__desc nc-search-msg__text">{{ m.plaintext }}</div>
              </div>
            </li>
          </ul>
        </template>
      </template>
    </div>

    <!-- 右上角 + 菜单 -->
    <div v-if="showMenu" class="nc-overlay" @click.self="showMenu = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('msg.startConv') }}</div>
        <div class="nc-menu">
          <button @click="showMenu = false; pickContact = true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
            {{ t('msg.findFriend') }}
          </button>
          <button @click="createGroup">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M17 8v6M14 11h6"/></svg>
            {{ t('msg.createGroupCta') }}
          </button>
          <button @click="showMenu = false; router.push('/add-friend/no')">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
            {{ t('msg.addFriendCta') }}
          </button>
        </div>
      </div>
    </div>

    <!-- 选择联系人发起单聊 -->
    <div v-if="pickContact" class="nc-overlay" @click.self="pickContact = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('msg.pickContact') }}</div>
        <NcEmptyState v-if="!store.contactList.length" icon="inbox" :title="t('msg.noContacts')" size="compact" />
        <div class="nc-menu">
          <button v-for="c in store.contactList" :key="c.pubkey" @click="startDM(c.pubkey)">
            <span class="nc-avatar nc-avatar--sm">{{ nameOf(c).slice(0, 1) }}</span>
            {{ nameOf(c) }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
    <button type="button" class="nc-fab" :aria-label="t('aria.newChat')" @click="showMenu = true">＋</button>
</section>
</template>

<style scoped>
/* 批次2视觉接线 */

.nc-page--messages .nc-cellgrp--flush > .nc-cell { min-height: 72px; }
.nc-page--messages .nc-badge--alert { background: var(--accent); color: var(--on-primary); border-radius: 999px; }
.nc-page--messages .nc-avatar { border-radius: 10px; }

.nc-missed-calls { margin: 8px 12px 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
.nc-missed-call { display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--surface); border-bottom: 1px solid var(--row-line); cursor: pointer; }
.nc-missed-call:last-child { border-bottom: 0; }
.nc-missed-call__ico { font-size: calc(20px * var(--font-scale)); }
.nc-missed-call__body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.nc-missed-call__title { font-size: calc(14px * var(--font-scale)); color: var(--text); }
.nc-missed-call__time { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.nc-msg-page { position: relative; }
.nc-fab { position: absolute; right: 14px; bottom: calc(64px + var(--safe-bottom, 0px)); z-index: 4; width: 46px; height: 46px; border: 0; border-radius: 50%; background: var(--primary, #2f6fed); color: #fff; font-size: calc(26px * var(--font-scale)); line-height: 1; font-family: inherit; box-shadow: 0 6px 18px rgba(47,111,237,.32); cursor: pointer; }
</style>

