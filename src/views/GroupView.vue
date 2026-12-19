<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { compressImage } from '../core/image'
import { getGroupRoles, requestGroupJoin, type GroupRoles, type GroupInviteInfo } from '../core/group'
import type { Message, Contact } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const gid = computed(() => String(route.params.gid || ''))

const draft = ref('')
const showEmoji = ref(false)
const showManage = ref(false)
const showEntries = ref(false) // W3：群聊页四入口菜单（资料/公告/成员/管理）
const showInvite = ref(false)
const toast = ref('')
const recording = ref(false)
const recordingSeconds = ref(0)
const listEl = ref<HTMLElement | null>(null)
let recorder: MediaRecorder | null = null
let recChunks: Blob[] = []
let recStart = 0
let timer: number | undefined

const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👎','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

const group = computed(() => store.groupList.find(g => g.id === gid.value))
const memberCount = computed(() => group.value?.members.length || 0)
const groupName = computed(() => group.value?.name || t('group.defaultName'))
const announcement = computed(() => group.value?.announcement || '')
const editingName = ref(false)
const nameDraft = ref('')
const editingAnn = ref(false)
const annDraft = ref('')

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }
// W2 群昵称真源：IndexedDB group.members[].groupNick（core/group.ts setGroupNick 写入）。
// Member 类型未声明该字段，用局部类型转换读取；群昵称优先于通讯录名。
function groupNickOf(pub: string): string {
  const ms = (group.value?.members || []) as Array<{ pubkey: string; groupNick?: string }>
  const m = ms.find(x => x.pubkey === pub)
  return (m?.groupNick || '').trim()
}
function nameOf(c: Contact) { return c.remark || c.profile?.displayName || t('common.unnamedFriend') }
function memberName(pub: string) {
  if (pub === store.myPub) return '我'
  const gn = groupNickOf(pub)
  if (gn) return gn
  const c = store.contactList.find(c => c.pubkey === pub)
  return c ? nameOf(c) : t('common.unnamedFriend')
}
const roles = ref<GroupRoles | null>(null)

// W3：群资料/群公告/群成员/群管理统一走 /group/:gid/* 路由
function go(path: string) { router.push(`/group/${gid.value}/${path}`) }

// W3/GRP-18：i18n 的 group.manage.hint 含"只能移出自己邀请的成员"，对群主不成立。
// 群主可移出任何其他成员；普通成员仅可移出自己邀请的非管理员——此处按角色覆盖提示，不越界改 i18n。
const manageHint = computed(() => {
  if (roles.value?.isOwner) return '作为群主，你可以移出群内任何其他成员；移出后群钥匙将更换。'
  return t('group.manage.hint')
})
async function loadRoles() {
  try { roles.value = await getGroupRoles(gid.value, store.myPub) } catch { roles.value = null }
}
function canKick(pub: string): boolean {
  if (pub === store.myPub || !roles.value) return false
  if (roles.value.isOwner) return pub !== roles.value.owner // 群主可踢其他任何成员
  // GRP-18：普通成员不能踢群主/管理员，即使 invitedBy 是自己
  if (pub === roles.value.owner || roles.value.admins.includes(pub)) return false
  const m = group.value?.members.find(x => x.pubkey === pub)
  return !!m && m.invitedBy === store.myPub
}

// 扫码入群：GroupView 作为「申请页」承接；未入群时不进入聊天室，只显示申请状态。
const joinPhase = ref<'sending' | 'sent' | 'error' | ''>('')
const joinText = ref('')
async function handleJoinFromScan(): Promise<boolean> {
  if (String(route.query.join || '') !== '1' || !gid.value) return false
  joinPhase.value = 'sending'
  joinText.value = '正在提交入群申请…'
  const info: GroupInviteInfo = {
    gid: gid.value,
    token: String(route.query.t || ''),
    expiresAtSec: Number(route.query.x || 0),
    owner: String(route.query.o || ''),
    ownerXpub: route.query.ox ? String(route.query.ox) : undefined
  }
  try {
    const r = await requestGroupJoin(info)
    if (r.status === 'already-member') {
      joinPhase.value = ''
      await router.replace({ path: `/group/${gid.value}` })
      return false
    }
    joinPhase.value = 'sent'
    joinText.value = r.published
      ? '入群申请已发送，等待群主或管理员确认'
      : '网络暂时不可用，申请已保存在本机；联网后请重新扫码提交'
    await router.replace({ path: `/group/${gid.value}` })
    return true
  } catch (e) {
    joinPhase.value = 'error'
    joinText.value = e instanceof Error && e.message ? e.message : '入群申请发送失败'
    await router.replace({ path: `/group/${gid.value}` })
    return true
  }
}

function startEditName() { nameDraft.value = groupName.value; editingName.value = true }
async function saveName() { await store.renameGroup(gid.value, nameDraft.value); editingName.value = false; flash(t('group.chat.nameUpdated')) }
function startEditAnn() { annDraft.value = announcement.value; editingAnn.value = true }
async function saveAnn() { await store.setGroupAnnouncement(gid.value, annDraft.value); editingAnn.value = false; flash(t('group.chat.noticeUpdated')) }
async function rotateKey() {
  if (!confirm(t('group.chat.rotateKeyConfirm'))) return
  const ok = await store.rotateGroupKey(gid.value)
  flash(ok ? t('group.chat.keyRotated') : t('group.chat.keyRotateFail'))
}
async function leave() {
  if (!confirm(t('group.chat.leaveConfirm'))) return
  await store.leaveGroup(gid.value)
  router.push('/messages')
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(blob)
  })
}
async function scrollBottom() { await nextTick(); if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight }

async function sendText() {
  const text = draft.value.trim()
  if (!text) return
  draft.value = ''; showEmoji.value = false
  try { await store.send(gid.value, { type: 'text', text }) } catch { flash(t('group.chat.sendFail')); draft.value = text }
  scrollBottom()
}
async function sendEmoji(e: string) {
  showEmoji.value = false
  try { await store.send(gid.value, { type: 'emoji', text: e }) } catch { flash(t('group.chat.sendFail')) }
  scrollBottom()
}
async function onImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const { dataUrl, mime } = await compressImage(file)
    await store.send(gid.value, { type: 'image', media: { mime, dataUrl } })
  } catch { flash(t('group.chat.imageFail')) }
  scrollBottom()
}
async function toggleRecord() {
  if (recording.value) { recorder?.stop(); return }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { flash(t('group.chat.record.unsupported')); return }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    recChunks = []
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = ev => { if (ev.data.size > 0) recChunks.push(ev.data) }
    recorder.onstop = async () => {
      if (timer) window.clearInterval(timer)
      stream.getTracks().forEach(t => t.stop())
      recording.value = false
      const durationMs = Math.max(1000, Date.now() - recStart)
      const blob = new Blob(recChunks, { type: recorder?.mimeType || 'audio/webm' })
      if (!blob.size) return
      try {
        const dataUrl = await blobToDataUrl(blob)
        await store.send(gid.value, { type: 'voice', media: { mime: blob.type || 'audio/webm', dataUrl, durationMs } })
      } catch { flash(t('group.chat.record.sendFail')) }
      scrollBottom()
    }
    recStart = Date.now(); recordingSeconds.value = 0
    recorder.start(); recording.value = true
    timer = window.setInterval(() => (recordingSeconds.value = Math.floor((Date.now() - recStart) / 1000)), 500)
  } catch { flash(t('group.chat.record.micDenied')) }
}
function playVoice(m: Message) {
  if (!m.media?.dataUrl) return
  new Audio(m.media.dataUrl).play().catch(() => flash(t('group.chat.record.playFail')))
}
function voiceLabel(m: Message) { return t('group.chat.voiceSeconds', { n: Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000)) }) }
/** 画布 .chat-time：消息区顶部居中一条「今天 09:18」 */
const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = sameDay ? t('time.today') : isYest ? t('time.yesterday') : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

async function kick(pub: string) {
  if (!confirm(t('group.chat.kickConfirm'))) return
  const ok = await store.kick(gid.value, pub)
  flash(ok ? t('group.chat.kicked') : t('group.chat.kickFail'))
}
async function invite(pub: string) {
  try { await store.invite(gid.value, pub); showInvite.value = false; flash(t('group.chat.invited')) }
  catch { flash(t('group.chat.inviteFail')) }
}

const invitable = computed(() => store.contactList.filter(c => !group.value?.members.some(m => m.pubkey === c.pubkey)))

watch(() => store.messages.map(m => m.id).join(','), scrollBottom)
onMounted(async () => {
  await store.refresh()
  const applying = await handleJoinFromScan()
  if (applying) return
  await loadRoles()
  await store.loadMessages(gid.value)
  scrollBottom()
  // group-leave 兜底路由以 ?sub=leave 跳到本页，自动触发既有退群确认（走系统 confirm，与画布一致）
  if (route.query.sub === 'leave' && gid.value) void leave()
})
onUnmounted(() => { if (timer) window.clearInterval(timer); if (recorder?.state === 'recording') recorder.stop() })
</script>

<template>
  <section v-if="joinPhase" class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.replace('/messages')">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">入群申请</span>
      <span class="nc-header__spacer" />
    </header>
    <div class="nc-page__body nc-page__scroll g-body">
      <div class="nc-profile-hero">
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ joinPhase === 'sending' ? '正在申请加入群聊' : joinPhase === 'sent' ? '申请已提交' : '申请未发出' }}</div>
          <div class="nc-profile-hero__id">{{ joinText }}</div>
        </div>
      </div>
      <button class="nc-btn nc-btn--primary nc-btn--block" @click="router.replace('/messages')">返回消息</button>
    </div>
  </section>
  <section v-else class="nc-page nc-page--chat">
    <header class="nc-header">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <div class="nc-u-clickable-title" @click="showManage = true">
        <div class="nc-header__title">{{ groupName }} <span class="nc-header__sub">{{ t('group.memberCount', { count: memberCount }) }}</span></div>
      </div>
    </header>

    <div ref="listEl" class="nc-chat__messages">
      <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>
      <NcEmptyState
        v-if="!store.messages.length"
        :title="t('group.chat.emptyTitle')"
        :description="t('group.chat.emptyDesc')"
        :action-label="t('group.chat.inviteButton')"
        icon="message-square"
        @action="showInvite = true"
      />
      <div v-for="m in store.messages" :key="m.id" class="nc-msg" :class="{ 'nc-msg--self': m.from === store.myPub }">
        <span class="nc-avatar nc-avatar--sm">{{ memberName(m.from).slice(0,1) }}</span>
        <div class="nc-msg__body">
          <div v-if="m.from !== store.myPub" class="nc-msg__sender">{{ memberName(m.from) }}</div>
          <div v-if="m.type === 'text'" class="nc-bubble">{{ m.plaintext }}</div>
          <div v-else-if="m.type === 'emoji'" class="nc-bubble nc-bubble--emoji">{{ m.plaintext }}</div>
          <div v-else-if="m.type === 'image'" class="nc-bubble nc-bubble--image">
            <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" :alt="t('group.chat.imageAlt')" /><span v-else>{{ t('group.chat.imagePlaceholder') }}</span>
          </div>
          <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click="playVoice(m)">
            <span class="nc-voice__play"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>
            <span>{{ voiceLabel(m) }}</span>
          </button>
          <div v-else class="nc-bubble">{{ m.plaintext || t('group.chat.messagePlaceholder') }}</div>
        </div>
      </div>
    </div>

    <div class="nc-compose">
      <div v-if="recording" class="nc-compose__recording">{{ t('group.chat.recording', { n: recordingSeconds }) }}</div>
      <div class="nc-compose__row">
        <button class="nc-icon-btn" aria-label="表情" @click="showEmoji = !showEmoji">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.9 1.1 2.1 1.7 3.5 1.7s2.6-.6 3.5-1.7"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>
        </button>
        <label class="nc-icon-btn nc-u-cursor" aria-label="图片">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg>
          <input type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
        </label>
        <button class="nc-icon-btn" :class="{ 'nc-u-danger': recording }" aria-label="语音" @click="toggleRecord">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>
        </button>
        <textarea v-model="draft" class="nc-compose__input" rows="1" :placeholder="t('group.chat.placeholder')" @keydown.enter.exact.prevent="sendText" />
        <button class="nc-btn nc-btn--primary nc-btn--sm" :disabled="!draft.trim()" @click="sendText">{{ t('chat.send') }}</button>
      </div>
      <div v-if="showEmoji" class="nc-emoji-panel">
        <button v-for="e in EMOJIS" :key="e" @click="sendEmoji(e)">{{ e }}</button>
      </div>
    </div>

    <!-- #1093：页眉不放图标；群聊功能入口改为页内右下角悬浮按钮 -->
    <button type="button" class="g-entries-fab" aria-label="群聊功能" @click="showEntries = true">群聊功能</button>

    <!-- 群管理抽屉 -->
    <div v-if="showManage" class="nc-overlay" @click.self="showManage = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('group.manage.title') }}</div>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">{{ manageHint }}</p>
        <div class="nc-group-settings">
          <div v-if="!editingName" class="nc-list-item nc-list-item--compact" @click="startEditName">
            <div class="nc-list-item__body"><div class="nc-list-item__title">{{ t('group.chat.nameLabel') }}</div><div class="nc-list-item__desc">{{ groupName }}</div></div>
            <span class="nc-u-clickable-text">{{ t('common.modify') }}</span>
          </div>
          <div v-else class="nc-group-edit">
            <input v-model="nameDraft" class="nc-input" maxlength="40" :placeholder="t('group.chat.nameLabel')" />
            <button class="nc-btn nc-btn--primary nc-btn--sm" @click="saveName">{{ t('common.save') }}</button>
          </div>
          <div v-if="!editingAnn" class="nc-list-item nc-list-item--compact" @click="startEditAnn">
            <div class="nc-list-item__body"><div class="nc-list-item__title">{{ t('group.notice') }}</div><div class="nc-list-item__desc">{{ announcement || t('group.chat.noticeUnset') }}</div></div>
            <span class="nc-u-clickable-text">{{ t('common.modify') }}</span>
          </div>
          <div v-else class="nc-group-edit">
            <textarea v-model="annDraft" class="nc-input" rows="2" maxlength="300" :placeholder="t('group.chat.noticePlaceholder')" />
            <button class="nc-btn nc-btn--primary nc-btn--sm" @click="saveAnn">{{ t('common.save') }}</button>
          </div>
        </div>
        <div class="nc-sheet__title nc-u-mt-3">{{ t('group.chat.memberSection', { count: memberCount }) }}</div>
        <ul class="nc-list nc-list--bordered">
          <li v-for="m in group?.members || []" :key="m.pubkey" class="nc-list-item nc-list-item--compact">
            <span class="nc-avatar nc-avatar--sm">{{ memberName(m.pubkey).slice(0,1) }}</span>
            <div class="nc-list-item__body"><div class="nc-list-item__title">{{ memberName(m.pubkey) }}</div></div>
            <button v-if="canKick(m.pubkey)" class="nc-btn nc-btn--danger nc-btn--sm" @click="kick(m.pubkey)">{{ t('group.chat.kickButton') }}</button>
          </li>
        </ul>
        <div class="nc-btn-stack">
          <button class="nc-btn nc-btn--primary nc-btn--block" @click="showManage=false;showInvite=true">{{ t('group.chat.inviteShort') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block" @click="rotateKey">{{ t('group.chat.rotateKey') }}</button>
          <button class="nc-btn nc-btn--danger nc-btn--block" @click="leave">{{ t('group.chat.leave') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block" @click="showManage=false">{{ t('common.close') }}</button>
        </div>
      </div>
    </div>

    <!-- W3：群聊页四入口（群资料/群公告/群成员/群管理），统一跳 /group/:gid/* -->
    <div v-if="showEntries" class="nc-overlay" @click.self="showEntries = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('group.info.title') }}</div>
        <div class="nc-menu">
          <button @click="go('info')">{{ t('group.info.title') }}</button>
          <button @click="go('notice')">{{ t('group.notice') }}</button>
          <button @click="go('members')">{{ t('group.members') }}</button>
          <button v-if="roles?.isOwner" @click="go('manage')">{{ t('group.manage.title') }}</button>
        </div>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="showEntries=false">{{ t('common.cancel') }}</button>
      </div>
    </div>

    <!-- 邀请好友 -->
    <div v-if="showInvite" class="nc-overlay" @click.self="showInvite = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('group.chat.inviteButton') }}</div>
        <div v-if="!invitable.length" class="nc-empty">{{ t('group.chat.inviteEmpty') }}</div>
        <div class="nc-menu">
          <button v-for="c in invitable" :key="c.pubkey" @click="invite(c.pubkey)">
            <span class="nc-avatar nc-avatar--sm">{{ nameOf(c).slice(0,1) }}</span>
            {{ nameOf(c) }}
          </button>
        </div>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="showInvite=false">{{ t('common.cancel') }}</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* UI 接线批次3：顶栏 / 列表 / 按钮统一走设计 Token */
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-choice { display: block; width: 100%; min-height: 46px; margin-top: 8px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); color: var(--text); font-size: calc(16px * var(--font-scale)); font-weight: 600; text-align: center; cursor: pointer; font-family: inherit; }
.nc-choice--on { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-dev-lead { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-input, .nc-textarea { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
.nc-sheet { border-radius: 12px; border: 1px solid var(--border); }

.g-body { padding: 16px; }
.nc-page--chat { position: relative; }
.g-entries-fab { position: absolute; right: 12px; bottom: calc(118px + var(--safe-bottom, 0px)); z-index: 5; padding: 6px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text-secondary); font-size: var(--font-xs); font-family: inherit; box-shadow: 0 4px 14px rgba(0, 0, 0, .12); cursor: pointer; }
.nc-bubble--image img { border-radius: 8px; }
</style>

