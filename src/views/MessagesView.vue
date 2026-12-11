<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import * as db from '../core/db'
import type { Message, Contact } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()
const showMenu = ref(false)
const pickContact = ref(false)
const lastById = ref<Record<string, Message>>({})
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
  if (!q.value) return []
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
  await store.refresh()
  await loadLast()
  // 刚配对完成的轻提示，不拦路
  const notice = sessionStorage.getItem('nochat_pair_notice')
  if (notice) {
    sessionStorage.removeItem('nochat_pair_notice')
    flash(notice, 3500)
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches
      || (navigator as Navigator & { standalone?: boolean }).standalone
    if (!standalone) setTimeout(() => flash(t('msg.install.hint'), 4500), 3800)
  }
  relayTimer = setInterval(() => { relayStatus.value = relay.getStatus() }, 2000)
})

onUnmounted(() => { if (relayTimer) clearInterval(relayTimer) })
</script>

<template>
  <section class="nc-page nc-page--list">
    <header class="nc-header nc-header--top">
      <span class="nc-header__title">NoChat</span>
      <button class="nc-icon-btn" :aria-label="t('aria.newChat')" @click="showMenu = true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
      </button>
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
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input v-model="searchQuery" type="search" :placeholder="t('msg.search.placeholder')" :aria-label="t('common.search')" />
      </label>

      <ul v-if="!q" class="nc-list nc-u-mb-3">
        <li class="nc-list-item nc-list-item--pinned" @click="goChat(store.SELF_CONV)" role="button" tabindex="0">
          <span class="nc-avatar nc-avatar--tint">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.6 12.3 20.7a5 5 0 0 1-7.1-7.1l9.2-9.2a3.3 3.3 0 1 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l8.5-8.5"/></svg>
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
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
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

      <div v-if="!store.contactList.length && !store.groupList.length" class="nc-empty nc-empty--guide">
        <div class="nc-empty__icon">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
        </div>
        <div class="nc-empty__title">{{ t('msg.noOne') }}</div>
        <p class="nc-empty__desc" v-html="t('msg.empty.desc')"></p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="router.push('/add-friend')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
          {{ t('msg.addFirst') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="createGroup">{{ t('msg.createGroup') }}</button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="router.push('/devices')">{{ t('me.devices.title') }}</button>
      </div>

      <template v-else>
        <div v-if="q && !matchedContacts.length && !matchedGroups.length && !matchedMessages.length" class="nc-empty">
          <div class="nc-empty__title">{{ t('msg.noResult') }}</div>
          <p class="nc-empty__desc">{{ t('msg.tryAnother') }}</p>
        </div>
        <template v-if="matchedContacts.length">
          <div class="nc-section-title">{{ t('msg.privateChat') }}</div>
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
          <div class="nc-section-title">{{ t('search.messagesGroup', { n: matchedMessages.length }) }}</div>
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
          <button @click="showMenu = false; router.push('/add-friend')">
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
        <div v-if="!store.contactList.length" class="nc-empty">{{ t('msg.noContacts') }}</div>
        <div class="nc-menu">
          <button v-for="c in store.contactList" :key="c.pubkey" @click="startDM(c.pubkey)">
            <span class="nc-avatar nc-avatar--sm">{{ nameOf(c).slice(0, 1) }}</span>
            {{ nameOf(c) }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>
