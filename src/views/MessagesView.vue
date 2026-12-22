<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import { listMissedCalls, clearMissedCall, type MissedCall } from '../core/call'
import * as db from '../core/db'
import type { Message, Contact } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import { readPrivacyPrefs, PRIVACY_PREFS_EVENT } from '../core/privacy-prefs'
import { deviceType } from '../core/device'
import { listConversationPrefs, setConversationPref, type ConversationPrefs } from '../core/conversation-prefs'
import { delMessagesByConv } from '../core/db'
import { placeContextMenu } from '../core/context-menu'
import {
  formatMessageSummary, formatConversationTime, isMentionedMessage,
  readChatDraft, clearChatDraft,
} from '../core/attachment'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()
const showMenu = ref(false)
const isPhone = deviceType() === 'phone'
type ConversationPrefsWithHidden = ConversationPrefs & { hidden?: boolean }
const convPrefs = ref<Record<string, ConversationPrefsWithHidden>>({})
const pickContact = ref(false)
const lastById = ref<Record<string, Message>>({})
const missedCalls = ref<MissedCall[]>([])
const previewEnabled = ref(true)
const draftById = ref<Record<string, string>>({})
const convMenu = ref<{ id: string; x: number; y: number } | null>(null)
const convMenuEl = ref<HTMLElement | null>(null)
const confirmDeleteId = ref('')
let convMenuSeq = 0
let convPressTimer: number | undefined
let convPressStart = { x: 0, y: 0 }
let convLongPressed = false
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
const searchInput = ref<HTMLInputElement | null>(null)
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
const isPinned = (id: string) => !!convPrefs.value[id]?.pinned
const isMuted = (id: string) => !!convPrefs.value[id]?.muted
const isHidden = (id: string) => !!convPrefs.value[id]?.hidden

function refreshDrafts() {
  const map: Record<string, string> = {}
  for (const id of [store.SELF_CONV, ...store.contactList.map(c => c.pubkey), ...store.groupList.map(g => g.id)]) {
    map[id] = readChatDraft(id)
  }
  draftById.value = map
}
const matchedContacts = computed(() => {
  const list = q.value
    ? store.contactList.filter(c => !isHidden(c.pubkey) && nameOf(c).toLowerCase().includes(q.value))
    : store.contactList.filter(c => !isHidden(c.pubkey))
  return list.slice().sort((a, b) => Number(isPinned(b.pubkey)) - Number(isPinned(a.pubkey)))
})
const matchedGroups = computed(() => {
  const list = q.value
    ? store.groupList.filter(g => !isHidden(g.id) && (g.name || t('contacts.groups')).toLowerCase().includes(q.value))
    : store.groupList.filter(g => !isHidden(g.id))
  return list.slice().sort((a, b) => Number(isPinned(b.id)) - Number(isPinned(a.id)))
})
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
  if (!m && !draftById.value[id]) return t('msg.empty')
  return formatMessageSummary(m, {
    preview: previewEnabled.value,
    draft: draftById.value[id],
    mention: isMentionedMessage(m, store.myPub),
    mine: m?.from === store.myPub,
    translator: (key: string) => (t as (k: string) => string)(key),
  })
}

function nameOf(c: Contact): string {
  return c.remark || c.profile?.displayName || t('common.unnamedFriend')
}

function avatarOf(c: Contact): string { return c.profile?.avatar || '' }

function unreadOf(id: string): number { return store.unread[id] || 0 }

/** 会话行右侧时间：今天 HH:MM、昨天「昨天」、同年 MM-DD、跨年 YYYY/MM/DD，全应用共用。 */
function timeOf(id: string): string {
  const m = lastById.value[id]
  return m ? formatConversationTime(m.ts, Date.now(), t('time.yesterday')) : ''
}

/** 「发给自己」行的时间与摘要：画布口径 10:32 / 「发给自己的消息·文件·图片」 */
const selfTime = computed(() => timeOf(store.SELF_CONV))
const selfSummary = computed(() => {
  const m = lastById.value[store.SELF_CONV]
  if (!m && !draftById.value[store.SELF_CONV]) return t('msg.self.desc')
  return formatMessageSummary(m, {
    preview: previewEnabled.value,
    draft: draftById.value[store.SELF_CONV],
    mine: true,
    translator: (key: string) => (t as (k: string) => string)(key),
  })
})

async function focusSearch() {
  await nextTick(() => searchInput.value?.focus())
}
function goRequests() {
  if (convLongPressed) { convLongPressed = false; return }
  router.push('/requests')
}
/** 「新的朋友」角标：未读好友请求数（与通讯录「新的朋友」同一数据源）。 */
const requestBadge = computed(() => {
  const n = Number(store.unreadRequests || 0)
  return n > 99 ? '99+' : (n > 0 ? String(n) : '')
})

function goChat(id: string) {
  if (convLongPressed) { convLongPressed = false; return }
  router.push('/chat/' + id)
}
function goGroup(id: string) {
  if (convLongPressed) { convLongPressed = false; return }
  router.push('/group/' + id)
}

/* ===== 会话长按菜单：标为未读 / 置顶 / 删除（微信式，真实落本机） ===== */
function menuViewport() {
  if (typeof window === 'undefined') return { width: 1024, height: 768 }
  const docEl = document.documentElement
  const vv = window.visualViewport
  const vw = Math.min(window.innerWidth, docEl?.clientWidth || window.innerWidth, vv?.width || window.innerWidth)
  const vh = Math.min(window.innerHeight, docEl?.clientHeight || window.innerHeight, vv?.height || window.innerHeight)
  return { width: Math.max(0, vw), height: Math.max(0, vh) }
}
async function openConvMenu(id: string, x: number, y: number) {
  const seq = ++convMenuSeq
  convMenu.value = { id, x, y }
  await nextTick()
  if (seq !== convMenuSeq || !convMenu.value) return
  const el = convMenuEl.value
  const w = el?.offsetWidth || 150
  const h = el?.offsetHeight || 180
  const { width: vw, height: vh } = menuViewport()
  const pos = placeContextMenu({ x, y, width: w, height: h, viewportWidth: vw, viewportHeight: vh, margin: 8 })
  if (seq !== convMenuSeq) return
  convMenu.value = { id, x: pos.x, y: pos.y }
}
function onConvTouchStart(id: string, e: TouchEvent) {
  const pt = e.touches[0] || e.changedTouches[0]
  if (!pt) return
  convPressStart = { x: pt.clientX, y: pt.clientY }
  if (convPressTimer) window.clearTimeout(convPressTimer)
  convPressTimer = window.setTimeout(() => {
    convPressTimer = undefined
    convLongPressed = true
    void openConvMenu(id, convPressStart.x, convPressStart.y)
  }, 550)
}
function onConvTouchMove(e: TouchEvent) {
  if (!convPressTimer) return
  const pt = e.touches[0] || e.changedTouches[0]
  if (!pt) return
  if (Math.abs(pt.clientX - convPressStart.x) > 10 || Math.abs(pt.clientY - convPressStart.y) > 10) {
    window.clearTimeout(convPressTimer)
    convPressTimer = undefined
  }
}
function onConvTouchEnd() {
  if (convPressTimer) { window.clearTimeout(convPressTimer); convPressTimer = undefined }
}
function onConvContextMenu(id: string, e: MouseEvent) {
  e.preventDefault()
  convLongPressed = true
  void openConvMenu(id, e.clientX, e.clientY)
}
function closeConvMenu() { convMenuSeq++; convMenu.value = null }
function onConvViewportChange() { if (convMenu.value) closeConvMenu() }
function markUnread(id: string) {
  store.unread[id] = Math.max(1, Number(store.unread[id]) || 0)
  if (isHidden(id)) {
    convPrefs.value = { ...convPrefs.value, [id]: { ...convPrefs.value[id], hidden: false } as ConversationPrefs }
    void setConversationPref(id, { hidden: false } as ConversationPrefs)
  }
  closeConvMenu()
  flash('已标为未读')
}
async function togglePin(id: string) {
  const next = !isPinned(id)
  convPrefs.value = { ...convPrefs.value, [id]: { ...convPrefs.value[id], pinned: next } as ConversationPrefs }
  await setConversationPref(id, { pinned: next })
  closeConvMenu()
  flash(next ? t('chatDetail.pinOn') : t('chatDetail.pinOff'))
}
function askDeleteConv(id: string) {
  closeConvMenu()
  confirmDeleteId.value = id
}
async function confirmDeleteConv() {
  const id = confirmDeleteId.value
  if (!id) return
  await delMessagesByConv(id)
  clearChatDraft(id)
  delete draftById.value[id]
  delete store.unread[id]
  convPrefs.value = { ...convPrefs.value, [id]: { ...convPrefs.value[id], hidden: true } as ConversationPrefs }
  await setConversationPref(id, { hidden: true } as ConversationPrefs)
  if (store.activeConv === id && Array.isArray(store.messages)) store.messages.splice(0, store.messages.length)
  confirmDeleteId.value = ''
  flash('已删除该聊天')
}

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
  window.addEventListener('resize', onConvViewportChange)
  window.addEventListener('scroll', onConvViewportChange, true)
  await store.refresh()
  convPrefs.value = await listConversationPrefs()
  refreshDrafts()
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
  if (convPressTimer) window.clearTimeout(convPressTimer)
  window.removeEventListener(PRIVACY_PREFS_EVENT, refreshPreview)
  window.removeEventListener('resize', onConvViewportChange)
  window.removeEventListener('scroll', onConvViewportChange, true)
})
</script>

<template>
  <section class="nc-page nc-page--list nc-msg-page">
    <header class="nc-header nc-header--top">
      <span class="nc-header__title">{{ t('home.tab.chats') }}</span>
      <div class="nc-header__actions">
        <button type="button" class="nc-icon-btn" :aria-label="t('common.search')" @click="focusSearch">
          <NcIcon name="search" :size="22" />
        </button>
        <button type="button" class="nc-icon-btn" :aria-label="t('aria.newChat')" @click="showMenu = true">
          <NcIcon name="plus" :size="22" />
        </button>
      </div>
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
        <input ref="searchInput" v-model="searchQuery" type="search" :placeholder="t('msg.search.placeholder')" :aria-label="t('common.search')" />
      </label>

      <ul v-if="!q" class="nc-list nc-u-mb-3 nc-quick">
        <li v-if="!isHidden(store.SELF_CONV)" class="nc-list-item nc-quick-row" :class="{ 'is-pinned': isPinned(store.SELF_CONV) }" @click="goChat(store.SELF_CONV)" @contextmenu.prevent="onConvContextMenu(store.SELF_CONV, $event)" @touchstart.passive="onConvTouchStart(store.SELF_CONV, $event)" @touchmove.passive="onConvTouchMove" @touchend.passive="onConvTouchEnd" @touchcancel.passive="onConvTouchEnd" role="button" tabindex="0">
          <span class="nc-avatar nc-avatar--tint">
            <NcIcon name="paperclip" :size="20"  />
          </span>
          <div class="nc-list-item__body">
            <div class="nc-list-item__l1">
              <span class="nc-list-item__name">{{ t('msg.self.label') }}</span>
              <span class="nc-list-item__ags"><span class="nc-list-item__time">{{ selfTime }}</span></span>
            </div>
            <div class="nc-list-item__desc">{{ selfSummary }}</div>
          </div>
          <NcIcon class="nc-row-chev" name="chevron-right" :size="16" />
        </li>
        <li class="nc-list-item nc-quick-row" role="button" tabindex="0" :aria-label="t('contacts.newFriends')" @click="goRequests">
          <span class="nc-avatar nc-avatar--tint">
            <NcIcon name="user-plus" :size="20" />
          </span>
          <div class="nc-list-item__body">
            <div class="nc-list-item__l1">
              <span class="nc-list-item__name">{{ t('contacts.newFriends') }}</span>
            </div>
            <div class="nc-list-item__desc">{{ t('msg.newFriends.desc') }}</div>
          </div>
          <span v-if="requestBadge" class="nc-badge nc-quick-row__badge">{{ requestBadge }}</span>
          <NcIcon class="nc-row-chev" name="chevron-right" :size="16" />
        </li>
      </ul>

      <NcEmptyState
        v-if="!matchedContacts.length && !matchedGroups.length && isHidden(store.SELF_CONV)"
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
        />
        <template v-if="matchedContacts.length">
          <div class="nc-section-title">{{ t('msg.privateChat') }}</div>
          <!-- 层 0：未接来电（一键回拨） -->
      <div v-if="missedCalls.length" class="nc-missed-calls">
        <div v-for="m in missedCalls" :key="m.sid" class="nc-missed-call" role="button" tabindex="0" @click="redial(m)">
          <NcIcon class="nc-missed-call__ico" :name="m.video ? 'video-missed' : 'phone-missed'" :size="20" />
          <span class="nc-missed-call__body">
            <span class="nc-missed-call__title">{{ missedName(m) }} · {{ m.direction === 'in' ? '未接来电' : '对方未接听' }}</span>
            <span class="nc-missed-call__time">{{ missedTime(m.ts) }}</span>
          </span>
        </div>
      </div>

      <ul class="nc-list">
            <li v-for="c in matchedContacts" :key="c.pubkey" class="nc-list-item" :class="{ 'is-pinned': isPinned(c.pubkey), 'is-muted': isMuted(c.pubkey) }" @click="goChat(c.pubkey)" @contextmenu.prevent="onConvContextMenu(c.pubkey, $event)" @touchstart.passive="onConvTouchStart(c.pubkey, $event)" @touchmove.passive="onConvTouchMove" @touchend.passive="onConvTouchEnd" @touchcancel.passive="onConvTouchEnd" role="button" tabindex="0">
              <span class="nc-avatar">
                <img v-if="avatarOf(c)" :src="avatarOf(c)" :alt="nameOf(c)" />
                <template v-else><NcIcon name="user" :size="22" /></template>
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
              <NcIcon class="nc-row-chev" name="chevron-right" :size="16" />
            </li>
          </ul>
        </template>

        <template v-if="matchedGroups.length">
          <div class="nc-section-title">{{ t('contacts.groups') }}</div>
          <ul class="nc-list">
            <li v-for="g in matchedGroups" :key="g.id" class="nc-list-item" :class="{ 'is-pinned': isPinned(g.id), 'is-muted': isMuted(g.id) }" @click="goGroup(g.id)" @contextmenu.prevent="onConvContextMenu(g.id, $event)" @touchstart.passive="onConvTouchStart(g.id, $event)" @touchmove.passive="onConvTouchMove" @touchend.passive="onConvTouchEnd" @touchcancel.passive="onConvTouchEnd" role="button" tabindex="0">
              <span class="nc-avatar"><NcIcon name="users-round" :size="22" /></span>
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
              <NcIcon class="nc-row-chev" name="chevron-right" :size="16" />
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
          <button @click="createGroup">
            <NcIcon name="users-round" :size="22" />
            {{ t('msg.createGroupCta') }}
          </button>
          <button @click="showMenu = false; router.push('/add-friend/no')">
            <NcIcon name="user-plus" :size="22" />
            {{ t('msg.addFriendCta') }}
          </button>
          <button v-if="isPhone" @click="showMenu = false; router.push('/add-friend/scan')">
            <NcIcon name="scan-line" :size="22" />
            {{ t('aria.scan') }}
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

    <Teleport to="body">
      <div v-if="convMenu" class="nc-conv-menu-overlay" @click="closeConvMenu" @contextmenu.prevent="closeConvMenu">
        <div ref="convMenuEl" class="nc-conv-menu" role="menu" :style="{ left: convMenu.x + 'px', top: convMenu.y + 'px' }" @click.stop>
          <button type="button" role="menuitem" @click="markUnread(convMenu.id)">标为未读</button>
          <button type="button" role="menuitem" @click="togglePin(convMenu.id)">{{ isPinned(convMenu.id) ? t('chatDetail.pinOff') : t('chatDetail.pin') }}</button>
          <button type="button" role="menuitem" class="nc-conv-menu__danger" @click="askDeleteConv(convMenu.id)">{{ t('common.delete') }}</button>
        </div>
      </div>

      <div v-if="confirmDeleteId" class="nc-overlay nc-overlay--center" role="dialog" aria-modal="true" @click.self="confirmDeleteId = ''">
        <div class="nc-sheet nc-conv-delete">
          <div class="nc-conv-delete__title">{{ t('chatDetail.deleteTitle') }}</div>
          <div class="nc-conv-delete__desc">{{ t('chatDetail.localRecords') }}</div>
          <div class="nc-conv-delete__btns">
            <button type="button" @click="confirmDeleteId = ''">{{ t('common.cancel') }}</button>
            <button type="button" class="nc-conv-menu__danger" @click="confirmDeleteConv">{{ t('common.delete') }}</button>
          </div>
        </div>
      </div>
    </Teleport>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
</section>
</template>

<style scoped>
/* 批次2视觉接线 */

.nc-page--messages .nc-cellgrp--flush > .nc-cell { min-height: 72px; }
.nc-page--messages .nc-badge--alert { background: var(--accent); color: var(--on-primary); border-radius: 999px; }
.nc-page--messages .nc-avatar { width: 40px; height: 40px; border-radius: 8px; font-size: calc(17px * var(--font-scale)); }
.nc-page--messages .nc-list-item { min-height: 60px; }
.nc-row-chev { flex: none; color: var(--text-tertiary, #b0b5bd); }
.nc-quick-row__badge { flex: none; }
.nc-page--messages .nc-list-item.is-pinned { background: var(--surface-tint); }
.nc-page--messages .nc-list-item.is-muted .nc-list-item__name { color: var(--text-tertiary); }

.nc-missed-calls { margin: 8px 12px 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
.nc-missed-call { display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--surface); border-bottom: 1px solid var(--row-line); cursor: pointer; }
.nc-missed-call:last-child { border-bottom: 0; }
.nc-missed-call__ico { color: var(--danger, #e5484d); }
.nc-missed-call__body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.nc-missed-call__title { font-size: calc(14px * var(--font-scale)); color: var(--text); }
.nc-missed-call__time { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.nc-msg-page { position: relative; }
.nc-header__actions { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); display: flex; align-items: center; gap: 2px; }
.nc-header__actions .nc-icon-btn { position: static; width: 44px; height: 44px; min-width: 44px; padding: 0; }
/* 会话长按菜单：Teleport 到 body，按真实视口翻转/钳制，确保手机上不越界 */
.nc-conv-menu-overlay { position: fixed; inset: 0; z-index: 130; }
.nc-conv-menu {
  position: fixed; min-width: 150px; padding: 4px;
  border: 1px solid var(--border); border-radius: 12px;
  background: var(--surface); box-shadow: 0 10px 32px rgba(0, 0, 0, .18);
}
.nc-conv-menu button {
  display: block; width: 100%; min-height: 44px; padding: 0 14px;
  border: 0; border-radius: 8px; background: transparent; color: var(--text);
  font-family: inherit; font-size: calc(15px * var(--font-scale)); text-align: left; cursor: pointer;
}
.nc-conv-menu button:hover { background: var(--surface-tint); }
.nc-conv-menu__danger { color: var(--danger) !important; }
.nc-conv-delete { width: min(310px, calc(100vw - 48px)); padding: 20px; border-radius: 14px; }
.nc-conv-delete__title { font-size: calc(17px * var(--font-scale)); font-weight: 700; color: var(--text); }
.nc-conv-delete__desc { margin-top: 8px; font-size: calc(13px * var(--font-scale)); color: var(--text-secondary); }
.nc-conv-delete__btns { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 20px; }
.nc-conv-delete__btns button {
  min-height: 44px; border: 0; border-radius: 10px; background: var(--bg-subtle);
  color: var(--text); font-family: inherit; font-size: calc(15px * var(--font-scale)); font-weight: 600; cursor: pointer;
}
</style>

