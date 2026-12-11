<script setup lang="ts">
// 聊天 · 聊天详情（画布 #chat-detail，01 篇 S59）
//
// 画布口径：顶栏「聊天详情」左返回→会话；四组格子：
//   ① 头像 40 + 名字 + ›（进对方资料）
//   ② 消息免打扰（关）/ 置顶聊天（开）/ 查找聊天记录 ›
//   ③ 清空聊天记录 ›
//   ④ 删除并退出（红字居中）
// 两个开关点一下立刻生效并记住（localStorage `nochat-chat-prefs`，不与群设置那张表混用）。
//
// 真实动作：
//   清空聊天记录 → core/db 的 delMessagesByConv 真删本机消息，再回读会话；
//   删除并退出 → 同样只清本机消息然后退回消息列表（画布原文就写「本机聊天记录将被删除，对方不会被通知」，
//   所以这里不动通讯录——删好友是另一个动作，不在这屏偷偷做）。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { delMessagesByConv } from '../core/db'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const PREFS_KEY = 'nochat-chat-prefs'

interface ChatPrefs { mute: boolean; pinned: boolean }
type PrefsTable = Record<string, ChatPrefs>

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

const prefs = ref<ChatPrefs>({ mute: false, pinned: false })
const msgCount = ref(0)
const sheet = ref<'' | 'clear' | 'delete'>('')
const busy = ref(false)
const toast = ref('')

function readTable(): PrefsTable {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    return raw ? JSON.parse(raw) as PrefsTable : {}
  } catch { return {} }
}
function savePrefs(next: ChatPrefs) {
  prefs.value = next
  try {
    const table = readTable()
    table[convId.value] = next
    localStorage.setItem(PREFS_KEY, JSON.stringify(table))
  } catch { /* 存不下也不影响本次会话 */ }
}

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2600)
}

function toggleMute() {
  savePrefs({ ...prefs.value, mute: !prefs.value.mute })
  flash(prefs.value.mute ? t('chatDetail.muteOn') : t('chatDetail.muteOff'))
}
function togglePinned() {
  savePrefs({ ...prefs.value, pinned: !prefs.value.pinned })
  flash(prefs.value.pinned ? t('chatDetail.pinOn') : t('chatDetail.pinOff'))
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

async function clearMessages() {
  if (busy.value) return
  busy.value = true
  try {
    await delMessagesByConv(convId.value)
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
  prefs.value = readTable()[convId.value] || { mute: false, pinned: false }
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
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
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
            <svg v-else viewBox="0 0 48 48" aria-hidden="true">
              <rect width="48" height="48" fill="#d8e6f5" />
              <circle cx="24" cy="19" r="10" fill="#f3c9a2" />
              <path d="M13 18Q13 7 24 7Q35 7 35 18Q31 12 24 12Q17 12 13 18Z" fill="#33312f" />
              <ellipse cx="24" cy="48" rx="15" ry="13" fill="#4f6f96" />
            </svg>
          </span>
          <span class="nc-cell__label">{{ peerName }}</span>
          <span class="nc-cell__chev">›</span>
        </button>
      </div>

      <!-- ② 通知与置顶 -->
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('group.mute') }}</span>
          <label class="nc-switch" :aria-label="t('chatDetail.mute')">
            <input type="checkbox" :checked="prefs.mute" @change="toggleMute" />
            <span class="nc-switch__track" />
          </label>
        </div>
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('group.pinned') }}</span>
          <label class="nc-switch" :aria-label="t('chatDetail.pin')">
            <input type="checkbox" :checked="prefs.pinned" @change="togglePinned" />
            <span class="nc-switch__track" />
          </label>
        </div>
        <button class="nc-cell" @click="openSearch">
          <span class="nc-cell__label">{{ t('chatDetail.findHistory') }}</span>
          <span class="nc-cell__chev">›</span>
        </button>
      </div>

      <!-- ③ 清空 -->
      <div class="nc-cellgrp">
        <button class="nc-cell" @click="sheet = 'clear'">
          <span class="nc-cell__label">{{ t('chatDetail.clear') }}</span>
          <span class="nc-cell__chev">›</span>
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
          {{ t('chatDetail.clearConfirm') }}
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
          {{ t('chatDetail.deleteConfirm') }}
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

/* 开关：直接用 theme.css 的 .nc-switch（46×28 胶囊 + 圆钮），这里不重复定义 */

/* 确认弹层（画布 chat-clear-confirm / chat-delete-confirm） */
.d-confirm {
  width: calc(100% - 48px); max-width: 320px;
  background: var(--surface); border-radius: var(--radius-md);
  box-shadow: var(--shadow-raised); overflow: hidden;
}
.d-confirm__info { padding: 4px 20px; border-bottom: 1px solid var(--row-line); }
.d-confirm__row {
  display: flex; justify-content: space-between; gap: 12px;
  padding: 11px 0; font-size: 15px; color: var(--text);
  border-bottom: 1px solid var(--row-line);
}
.d-confirm__row:last-child { border-bottom: 0; }
.d-confirm__row > span:first-child { color: var(--text-secondary); }

.d-confirm__body { padding: 24px 20px; text-align: center; font-size: 15px; line-height: 1.7; color: var(--text-secondary); }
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
