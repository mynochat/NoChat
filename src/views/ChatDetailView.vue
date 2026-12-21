<script setup lang="ts">
// 聊天 · 聊天详情（画布 #chat-detail，01 篇 S59）
//
// 画布口径：顶栏「聊天详情」左返回→会话；四组格子：
//   ① 头像 40 + 名字 + ›（进对方资料）
//   ② 查找聊天记录 ›
//   ③ 清空聊天记录 ›
//   ④ 删除并退出（红字居中）
//
// 真实动作：
//   清空聊天记录 → core/db 的 delMessagesByConv 真删本机消息，再回读会话；
//   删除并退出 → 同样只清本机消息然后退回消息列表（画布原文就写「本机聊天记录将被删除，对方不会被通知」，
//   所以这里不动通讯录——删好友是另一个动作，不在这屏偷偷做）。
import { computed, onMounted, ref } from 'vue'
import { getConversationPref, setConversationPref, type ConversationPrefs } from '../core/conversation-prefs'
import NcIcon from '../components/NcIcon.vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { delMessagesByConv } from '../core/db'
import { clearChatDraft } from '../core/attachment'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const convId = computed(() => String(route.params.convId || ''))
const isSelf = computed(() => convId.value === store.SELF_CONV)
const isGroup = computed(() => store.groupList.some(g => g.id === convId.value))

const peer = computed(() => store.contactList.find(c => c.pubkey === convId.value))
const peerName = computed(() => {
  if (isSelf.value) return t('home.self')
  if (isGroup.value) return store.groupList.find(g => g.id === convId.value)?.name || t('contacts.groups')
  return peer.value ? (peer.value.remark || peer.value.profile?.displayName || t('common.unnamedFriend')) : t('common.unnamedFriend')
})
const peerAvatar = computed(() => peer.value?.profile?.avatar || '')
const avatarIcon = computed(() => isGroup.value ? 'users-round' : 'user')

const msgCount = ref(0)
const prefs = ref<ConversationPrefs>({})
const sheet = ref<'' | 'clear' | 'delete'>('')
const busy = ref(false)
const toast = ref('')

async function togglePin() {
  const next = !prefs.value.pinned
  prefs.value = { ...prefs.value, pinned: next }
  await setConversationPref(convId.value, { pinned: next })
  flash(next ? t('chatDetail.pinOn') : t('chatDetail.pinOff'))
}

async function toggleMute() {
  const next = !prefs.value.muted
  prefs.value = { ...prefs.value, muted: next }
  await setConversationPref(convId.value, { muted: next })
  flash(next ? t('chatDetail.muteOn') : t('chatDetail.muteOff'))
}

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2600)
}



function back() { router.push(`/chat/${convId.value}`) }
function openPeer() {
  if (isSelf.value) { flash(t('chatDetail.selfNoPeer')); return }
  if (isGroup.value) { router.push(`/group/${convId.value}`); return }
  // 好友资料真实路由是 /contacts/:pub（friend-profile）；旧的 /friend/:pub 不存在会掉通配重定向回首页。
  if (peer.value) { router.push(`/contacts/${peer.value.pubkey}`); return }
  flash(t('chatDetail.notInContacts'))
}
function openSearch() { router.push('/search') }

/** 发起通话：真实 WebRTC（语音/视频），路由到 /call/:convId。仅单聊好友可拨。 */
function startCall(video: boolean) {
  if (isSelf.value) { flash(t('chatDetail.selfNoCall')); return }
  if (isGroup.value) { router.push(`/call/${convId.value}`); return }
  if (!peer.value) { flash(t('chatDetail.notInContacts')); return }
  router.push(`/call/${convId.value}${video ? '?video=1' : ''}`)
}

async function clearMessages() {
  if (busy.value) return
  busy.value = true
  try {
    await delMessagesByConv(convId.value)
    clearChatDraft(convId.value)
    await store.loadMessages(convId.value)
    msgCount.value = 0
    sheet.value = ''
    flash(t('chatDetail.cleared'))
  } catch {
    flash(t('chatDetail.clearFailed'))
  } finally {
    busy.value = false
  }
}

async function deleteAndExit() {
  if (busy.value) return
  busy.value = true
  try {
    await delMessagesByConv(convId.value)
    clearChatDraft(convId.value)
    delete store.unread[convId.value]
    await setConversationPref(convId.value, { hidden: true } as ConversationPrefs)
    await store.loadMessages(convId.value)
    msgCount.value = 0
    sheet.value = ''
    router.replace('/messages')
  } catch {
    flash(t('chatDetail.deleteFailed'))
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  prefs.value = await getConversationPref(convId.value)
  try {
    await store.loadMessages(convId.value)
    msgCount.value = store.messages.length
  } catch { msgCount.value = 0 }
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="back">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="nc-header__title">{{ t('chat.detail.title') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll d-body">
      <!-- ① 对方 -->
      <div class="nc-cellgrp">
        <button class="nc-cell d-peer" @click="openPeer">
          <span class="nc-avatar nc-avatar--cell d-peer__av">
            <img v-if="peerAvatar" :src="peerAvatar" alt="" />
            <NcIcon v-else :name="avatarIcon" :size="40" />
          </span>
          <span class="nc-cell__label">{{ peerName }}</span>
          <span class="nc-cell__chev"><NcIcon name="chevron-right" :size="18" /></span>
        </button>
      </div>

      <!-- ①b 置顶/免打扰 -->
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('chatDetail.pin') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="!!prefs.pinned" @change="togglePin" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('chatDetail.mute') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="!!prefs.muted" @change="toggleMute" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
      </div>

      <!-- ①b 通话入口（单聊 1:1 / 群聊 mesh 多人） -->
      <div class="nc-cellgrp">
        <button class="nc-cell d-call" @click="startCall(false)">
          <span class="d-call__icon" aria-hidden="true">
            <NcIcon name="phone" :size="22" />
          </span>
          <span class="nc-cell__label">{{ t('chatDetail.voiceCall') }}</span>
          <span class="nc-cell__chev"><NcIcon name="chevron-right" :size="18" /></span>
        </button>
        <button class="nc-cell d-call" @click="startCall(true)">
          <span class="d-call__icon" aria-hidden="true">
            <NcIcon name="video" :size="22" />
          </span>
          <span class="nc-cell__label">{{ t('chatDetail.videoCall') }}</span>
          <span class="nc-cell__chev"><NcIcon name="chevron-right" :size="18" /></span>
        </button>
      </div>

      <!-- ② 查找聊天记录 -->
      <div class="nc-cellgrp">
        <button class="nc-cell" @click="openSearch">
          <span class="nc-cell__label">{{ t('chatDetail.findHistory') }}</span>
          <span class="nc-cell__chev"><NcIcon name="chevron-right" :size="18" /></span>
        </button>
      </div>

      <!-- ③ 清空 -->
      <div class="nc-cellgrp">
        <button class="nc-cell" @click="sheet = 'clear'">
          <span class="nc-cell__label">{{ t('chatDetail.clear') }}</span>
          <span class="nc-cell__chev"><NcIcon name="chevron-right" :size="18" /></span>
        </button>
      </div>

      <!-- ④ 删除并退出（红字居中） -->
      <div class="nc-cellgrp">
        <button class="nc-cell nc-cell--danger" @click="sheet = 'delete'">{{ t('chatDetail.deleteExit') }}</button>
      </div>
    </div>

    <!-- 画布 #chat-clear-confirm -->
    <div v-if="sheet === 'clear'" class="nc-overlay nc-overlay--center" @click.self="sheet = ''">
      <div class="d-confirm">
        <div class="d-confirm__body">
          <b>{{ t('chat.clear.title') }}</b>
        </div>
        <div class="d-confirm__btns">
          <button class="d-confirm__btn" @click="sheet = ''">{{ t('common.cancel') }}</button>
          <button class="d-confirm__btn d-confirm__danger" :disabled="busy" @click="clearMessages">{{ t('group.noticeEdit.clear') }}</button>
        </div>
      </div>
    </div>

    <!-- 画布 #chat-delete-confirm -->
    <div v-if="sheet === 'delete'" class="nc-overlay nc-overlay--center" @click.self="sheet = ''">
      <div class="d-confirm">
        <div class="d-confirm__info">
          <div class="d-confirm__row"><span>{{ t('chatDetail.peer') }}</span><span>{{ peerName }}</span></div>
          <div class="d-confirm__row"><span>{{ t('chatDetail.localRecords') }}</span><span>{{ t('chatDetail.recordCount', { n: msgCount }) }}</span></div>
        </div>
        <div class="d-confirm__body">
          <b>{{ t('chatDetail.deleteTitle') }}</b>
        </div>
        <div class="d-confirm__btns">
          <button class="d-confirm__btn" @click="sheet = ''">{{ t('common.cancel') }}</button>
          <button class="d-confirm__btn d-confirm__danger" :disabled="busy" @click="deleteAndExit">{{ t('common.delete') }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.d-body { padding: 16px; }

/* .nc-cell 是给 div/a 写的，用 <button> 时要把浏览器默认底/边去掉（保留行分隔线） */
button.nc-cell {
  width: 100%; text-align: left; font-family: inherit;
  border: 0; border-bottom: 1px solid var(--row-line); background: transparent;
}
button.nc-cell:last-child { border-bottom: 0; }

/* 头像格子：画布 .cavatar 40×40 radius 5 + 名字 + › */
.d-peer { width: 100%; text-align: left; border: 0; background: transparent; font-family: inherit; cursor: pointer; }
.d-peer__av { width: 40px; height: 40px; border-radius: 5px; overflow: hidden; flex: 0 0 40px; }
.d-peer__av img, .d-peer__av svg { width: 40px; height: 40px; display: block; object-fit: cover; }

/* 通话入口：左侧圆形图标 */
.d-call { width: 100%; text-align: left; border: 0; background: transparent; font-family: inherit; cursor: pointer; }
.d-call__icon {
  width: 30px; height: 30px; flex: 0 0 30px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--primary);
}

/* 确认弹层（画布 chat-clear-confirm / chat-delete-confirm） */
.d-confirm {
  width: calc(100% - 48px); max-width: 320px;
  background: var(--surface); border-radius: var(--radius-md);
  border: 1px solid var(--border); overflow: hidden;
}
.d-confirm__info { padding: 4px 20px; border-bottom: 1px solid var(--row-line); }
.d-confirm__row {
  display: flex; justify-content: space-between; gap: 12px;
  padding: 11px 0; font-size: calc(15px * var(--font-scale)); color: var(--text);
  border-bottom: 1px solid var(--row-line);
}
.d-confirm__row:last-child { border-bottom: 0; }
.d-confirm__row > span:first-child { color: var(--text-secondary); }

.d-confirm__body { padding: 24px 20px; text-align: center; font-size: calc(15px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.d-confirm__body b { display: block; font-size: var(--font-md); color: var(--text); margin-bottom: 6px; }

.d-confirm__btns { display: flex; border-top: 1px solid var(--row-line); }
.d-confirm__btn {
  flex: 1; padding: 14px; border: 0; background: transparent;
  font-family: inherit; font-size: var(--font-md); color: var(--text); cursor: pointer;
}
.d-confirm__btn + .d-confirm__btn { border-left: 1px solid var(--row-line); }
.d-confirm__btn:disabled { opacity: .5; cursor: default; }
.d-confirm__danger { color: var(--danger); font-weight: 600; }
</style>


