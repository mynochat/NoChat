<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
// PC · 主界面（画布 #pc-main + #pc-window，01 篇 S37 / §4.1 / §4.5）
//
// 画布口径（980×684 → 完整三栏）：
//   窗口条 38：logo 19 + 「NoChat · 主界面」13-600 + 右上「— □ ×」（× 红）
//   图标栏 62：logo 30 + 消息 / 通讯录 / 圈子 / 设置，选中 = --brand on --brand-soft
//   会话栏 250：搜索 30 + 「+」、分组标题「置顶会话」、行 = 头像 40 + 名字 14-600
//              + 摘要 12 --text-3 + 时间 11 --text-3 + 未读红点
//   聊天区 flex：.chat-top 50（标题 16-600 + 小字副标）、消息区 --chat-bg、工具栏 50
//   资料栏 238/286：头像 62 + 名字 17-600 + NC号 12、三个等宽按钮、备注/地区/共同群聊、聊天文件
//
// 真实数据：会话与消息走 store.contactList / groupList / messages，摘要在挂载时回读 db.listMessages；
// 资料栏的备注、共同群聊、聊天文件都是真值，没有就整行不渲染——画布里的「阿舟 / 杭州」是示例，不照抄。
//
// 窗口按钮只在桌面外壳（Tauri / Electron）里出现；Web 上整条窗口条不渲染，不留空带（§4.5 第 6 条）。
import { computed, onMounted, ref, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import * as db from '../core/db'
import type { Message, Contact } from '../core/types'

/** logo 与 App / 欢迎页同一约定：外壳可覆盖，否则用内置圆标 */
const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || import.meta.env.BASE_URL + 'nc-logo-vector.svg'

const store = useAppStore()
const router = useRouter()

const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

/* ---------- 桌面外壳判定：Web 上没有窗口按钮 ---------- */
const isDesktopShell = (() => {
  const w = window as unknown as Record<string, unknown>
  return !!(w.__TAURI__ || w.__TAURI_INTERNALS__ || w.__ELECTRON__)
})()

function winAction(kind: 'min' | 'max' | 'close') {
  const w = window as unknown as Record<string, any>
  try {
    const cur = w.__TAURI__?.window?.getCurrentWindow?.()
    if (cur) {
      if (kind === 'min') cur.minimize()
      else if (kind === 'max') cur.toggleMaximize()
      else cur.close()
      return
    }
    const e = w.__ELECTRON__
    if (e) (kind === 'min' ? e.minimize : kind === 'max' ? e.maximize : e.close)?.()
  } catch { /* 外壳没给这个能力就什么也不做 */ }
}

/* ---------- 数据 ---------- */
const convId = ref('')
const search = ref('')
const draft = ref('')
const showEmoji = ref(false)
const toast = ref('')
const listEl = ref<HTMLElement | null>(null)
const lastById = ref<Record<string, Message>>({})
const myAvatar = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null

function flash(msg: string) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2600)
}

function nameOf(c: Contact): string {
  return c.remark || c.profile?.displayName || '未命名好友'
}
function avatarOf(c: Contact): string { return c.profile?.avatar || '' }
function unreadOf(id: string): number { return store.unread[id] || 0 }

const isSelf = computed(() => convId.value === store.SELF_CONV)
const isGroup = computed(() => store.groupList.some(g => g.id === convId.value))
const peer = computed(() => store.contactList.find(c => c.pubkey === convId.value) || null)
const group = computed(() => store.groupList.find(g => g.id === convId.value) || null)

const title = computed(() => {
  if (isSelf.value) return '多端传输助手'
  if (isGroup.value) return group.value?.name || '群聊'
  return peer.value ? nameOf(peer.value) : '未命名好友'
})

/** 副标题：加密口径永远说真话；NC号只有自己的会话才拿得到（对端没有反查接口）。 */
const subtitle = computed(() => {
  if (isSelf.value) return store.myNC ? `端到端加密 · NC号 ${store.myNC}` : '端到端加密 · 只你能看到'
  return '端到端加密 · 密钥只在这两台设备上'
})

const peerNC = computed(() => (isSelf.value ? store.myNC : ''))

/** 共同群聊：真数，不在同一个群里就不显示这一行。 */
const commonGroups = computed(() => {
  if (!peer.value) return 0
  const pub = peer.value.pubkey
  return store.groupList.filter(g => g.members.some(m => m.pubkey === pub)).length
})

/** 聊天文件：只取真消息里的图片/文件，最多三张。 */
const chatFiles = computed(() => store.messages
  .filter(m => (m.type === 'image' || m.type === 'file') && m.media?.dataUrl)
  .slice(-3)
  .reverse()
  .map(m => ({
    id: m.id,
    name: m.type === 'image' ? '图片' : (m.media?.fileName || '文件'),
    src: m.media?.dataUrl as string
  })))

function summary(id: string): string {
  const m = lastById.value[id]
  if (!m) return '暂无消息'
  if (m.type === 'text') return m.plaintext || '[消息]'
  if (m.type === 'emoji') return m.plaintext || '[表情]'
  if (m.type === 'image') return '[图片]'
  if (m.type === 'voice') return '[语音]'
  if (m.type === 'file') return m.media?.fileName || '[文件]'
  return '[消息]'
}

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
  if (isYest) return '昨天'
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  const day = sameDay ? '今天' : isYest ? '昨天' : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

async function loadLast() {
  const ids = [...store.contactList.map(c => c.pubkey), ...store.groupList.map(g => g.id)]
  const map: Record<string, Message> = {}
  await Promise.all(ids.map(async id => {
    try {
      const ms = await db.listMessages(id)
      if (ms.length) map[id] = ms[ms.length - 1]
    } catch { /* 单个会话读不到不影响整列 */ }
  }))
  lastById.value = map
}

const q = computed(() => search.value.trim().toLowerCase())
const contacts = computed(() => q.value
  ? store.contactList.filter(c => nameOf(c).toLowerCase().includes(q.value))
  : store.contactList)
const groups = computed(() => q.value
  ? store.groupList.filter(g => (g.name || '群聊').toLowerCase().includes(q.value))
  : store.groupList)

async function scrollBottom() {
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
}

async function select(id: string) {
  convId.value = id
  showEmoji.value = false
  try { await store.loadMessages(id) } catch { flash('这段会话暂时读不出来') }
  scrollBottom()
}

async function sendText() {
  const text = draft.value.trim()
  if (!text || !convId.value) return
  draft.value = ''
  showEmoji.value = false
  try { await store.send(convId.value, { type: 'text', text }) } catch { draft.value = text; flash('发送失败，请重试') }
  await loadLast()
  scrollBottom()
}

async function sendEmoji(e: string) {
  showEmoji.value = false
  try { await store.send(convId.value, { type: 'emoji', text: e }) } catch { flash('发送失败，请重试') }
  await loadLast()
  scrollBottom()
}

function playVoice(m: Message) {
  if (!m.media?.dataUrl) return
  const a = new Audio(m.media.dataUrl)
  a.play().catch(() => flash('播放失败'))
}
function voiceLabel(m: Message): string {
  return `${Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000))} 秒`
}

function openProfile() {
  if (isSelf.value) { flash('这是多端传输助手，没有对方资料'); return }
  if (isGroup.value) { router.push(`/group/${convId.value}`); return }
  if (peer.value) { router.push({ path: '/contacts', query: { c: peer.value.pubkey } }); return }
  flash('对方还没在通讯录里')
}

function call(kind: 'voice' | 'video') {
  if (isSelf.value) { flash('自己跟自己通话就免了吧'); return }
  flash(kind === 'voice' ? '语音通话还在路上' : '视频通话还在路上')
}

watch(() => store.messages.map(m => m.id).join(','), scrollBottom)

onMounted(async () => {
  await store.refresh()
  await loadLast()
  if (store.myPub) {
    try { myAvatar.value = (await db.getProfile(store.myPub))?.avatar || '' } catch { /* 没头像就用首字 */ }
  }
  const first = store.contactList[0]?.pubkey
    || store.groupList[0]?.id
    || store.SELF_CONV
  await select(first)
})
</script>

<template>
  <section class="pc">
    <!-- 窗口条：只在桌面外壳里出现（Web 上整条不渲染，不留空带） -->
    <div v-if="isDesktopShell" class="pc-win">
      <img class="pc-win__logo" :src="logoSrc" alt="" />
      <span class="pc-win__title">NoChat · 主界面</span>
      <span class="pc-win__btns">
        <button class="pc-win__btn" aria-label="最小化" @click="winAction('min')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14" /></svg>
        </button>
        <button class="pc-win__btn" aria-label="最大化" @click="winAction('max')">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 5V4" /></svg>
        </button>
        <button class="pc-win__btn pc-win__btn--close" aria-label="关闭" @click="winAction('close')">
          <NcIcon name="x" :size="14" />
        </button>
      </span>
    </div>

    <div class="pc__body">
      <!-- 图标栏 62 -->
      <nav class="pc-rail" aria-label="主导航">
        <img class="pc-rail__logo" :src="logoSrc" alt="NoChat" />
        <button class="pc-rail__item pc-rail__item--on" title="消息" aria-current="page">
          <NcIcon name="message-square" :size="19" />
        </button>
        <button class="pc-rail__item" title="通讯录" @click="router.push('/pc/contacts')">
          <NcIcon name="users" :size="19" />
        </button>
        <button class="pc-rail__item" title="圈子" @click="router.push('/pc/circle')">
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /></svg>
        </button>
        <button class="pc-rail__item" title="设置" @click="router.push('/pc/settings')">
          <NcIcon name="settings" :size="19" />
        </button>
      </nav>

      <!-- 会话栏 -->
      <aside class="pc-list">
        <div class="pc-list__title">消息</div>
        <div class="pc-list__search">
          <label class="pc-list__field">
            <NcIcon name="search" :size="14" />
            <input v-model="search" type="search" placeholder="搜索" aria-label="搜索会话" />
          </label>
          <button class="pc-list__add" aria-label="发起会话" @click="router.push('/add-friend/no')">
            <NcIcon name="plus" :size="15" />
          </button>
        </div>

        <div class="pc-list__scroll">
          <div class="pc-list__sec">置顶会话</div>
          <button class="pc-row pc-row--pinned" :class="{ 'pc-row--on': isSelf }" @click="select(store.SELF_CONV)">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <img v-if="myAvatar" :src="myAvatar" alt="" />
              <template v-else>我</template>
            </span>
            <span class="pc-row__body">
              <span class="pc-row__name">多端传输助手</span>
              <span class="pc-row__desc">{{ summary(store.SELF_CONV) }}</span>
            </span>
            <span class="pc-row__aside">
              <span class="pc-row__time">{{ timeOf(store.SELF_CONV) }}</span>
            </span>
          </button>

          <template v-if="contacts.length || groups.length">
            <div class="pc-list__sec">全部会话</div>
            <button v-for="c in contacts" :key="c.pubkey" class="pc-row" :class="{ 'pc-row--on': convId === c.pubkey }" @click="select(c.pubkey)">
              <span class="nc-avatar nc-avatar--cell">
                <img v-if="avatarOf(c)" :src="avatarOf(c)" :alt="nameOf(c)" />
                <template v-else>{{ nameOf(c).slice(0, 1) }}</template>
              </span>
              <span class="pc-row__body">
                <span class="pc-row__name">{{ nameOf(c) }}</span>
                <span class="pc-row__desc">{{ summary(c.pubkey) }}</span>
              </span>
              <span class="pc-row__aside">
                <span class="pc-row__time">{{ timeOf(c.pubkey) }}</span>
                <span v-if="unreadOf(c.pubkey)" class="nc-badge">{{ unreadOf(c.pubkey) }}</span>
              </span>
            </button>
            <button v-for="g in groups" :key="g.id" class="pc-row" :class="{ 'pc-row--on': convId === g.id }" @click="select(g.id)">
              <span class="nc-avatar nc-avatar--cell nc-avatar--tint">群</span>
              <span class="pc-row__body">
                <span class="pc-row__name">{{ g.name || '群聊' }}（{{ g.members.length }} 人）</span>
                <span class="pc-row__desc">{{ summary(g.id) }}</span>
              </span>
              <span class="pc-row__aside">
                <span class="pc-row__time">{{ timeOf(g.id) }}</span>
                <span v-if="unreadOf(g.id)" class="nc-badge">{{ unreadOf(g.id) }}</span>
              </span>
            </button>
          </template>

          <NcEmptyState
            v-else
            class="pc-list__empty"
            icon="inbox"
            title="还没有会话。"
            action-label="去加好友"
            size="compact"
            @action="router.push('/add-friend/no')"
          />
        </div>
      </aside>

      <!-- 聊天区 -->
      <main class="pc-chat">
        <header class="pc-chat__top">
          <span class="pc-chat__title">
            {{ title }}
            <small>{{ subtitle }}</small>
          </span>
          <button class="pc-icon" aria-label="会话资料" @click="openProfile">
            <NcIcon name="bell" :size="20" />
          </button>
          <button class="pc-icon" aria-label="语音通话" @click="call('voice')">
            <NcIcon name="video" :size="20" />
          </button>
          <button class="pc-icon" aria-label="更多" @click="openProfile">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="12" cy="19" r="1.6" /></svg>
          </button>
        </header>

        <div ref="listEl" class="pc-chat__msgs">
          <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>

          <NcEmptyState
            v-if="!store.messages.length"
            class="pc-chat__empty"
            icon="message-square"
            title="还没有消息"
            description="一句你好，就是聊天的开始。"
          />

          <div v-for="m in store.messages" :key="m.id" class="nc-msg" :class="{ 'nc-msg--self': m.from === store.myPub }">
            <span class="nc-avatar nc-avatar--sm">
              <img v-if="m.from === store.myPub && myAvatar" :src="myAvatar" alt="" />
              <img v-else-if="m.from !== store.myPub && peer?.profile?.avatar" :src="peer.profile.avatar" alt="" />
              <template v-else>{{ (m.from === store.myPub ? '我' : title).slice(0, 1) }}</template>
            </span>
            <div class="nc-msg__body">
              <div v-if="m.from !== store.myPub" class="nc-msg__sender">{{ title }}</div>
              <div v-if="m.type === 'text'" class="nc-bubble">{{ m.plaintext }}</div>
              <div v-else-if="m.type === 'emoji'" class="nc-bubble nc-bubble--emoji">{{ m.plaintext }}</div>
              <div v-else-if="m.type === 'image'" class="nc-bubble nc-bubble--image">
                <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" alt="图片消息" />
                <span v-else>[图片]</span>
              </div>
              <a v-else-if="m.type === 'file' && m.media?.dataUrl" class="nc-bubble nc-file"
                :href="m.media.dataUrl" :download="m.media.fileName || '文件'">
                <span class="nc-file__icon">
                  <NcIcon name="file" :size="20" />
                </span>
                <span class="nc-file__body">
                  <span class="nc-file__name">{{ m.media.fileName || '文件' }}</span>
                  <span class="nc-file__size">点一下保存</span>
                </span>
              </a>
              <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click="playVoice(m)">
                <span class="nc-voice__play">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                </span>
                <span>{{ voiceLabel(m) }}</span>
              </button>
              <div v-else class="nc-bubble">{{ m.plaintext || '[消息]' }}</div>
            </div>
          </div>
        </div>

        <div class="pc-chat__tools">
          <div class="pc-chat__row">
            <button class="pc-icon pc-icon--lg" aria-label="表情" @click="showEmoji = !showEmoji">
              <svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9" /><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" /></svg>
            </button>
            <button class="pc-icon pc-icon--lg" aria-label="文件" @click="router.push('/chat/' + convId)">
              <NcIcon name="paperclip" :size="25" />
            </button>
            <textarea v-model="draft" class="pc-chat__input" rows="1" placeholder="发消息…" @keydown.enter.exact.prevent="sendText"></textarea>
            <button class="pc-chat__send" :disabled="!draft.trim()" @click="sendText">发送</button>
          </div>
          <div v-if="showEmoji" class="pc-chat__emoji">
            <button v-for="e in EMOJIS" :key="e" @click="sendEmoji(e)">{{ e }}</button>
          </div>
        </div>
      </main>

      <!-- 资料栏：< 900 隐藏 -->
      <aside class="pc-info">
        <span class="nc-avatar pc-info__av">
          <img v-if="peer?.profile?.avatar" :src="peer.profile.avatar" :alt="title" />
          <template v-else>{{ title.slice(0, 1) }}</template>
        </span>
        <div class="pc-info__name">{{ title }}</div>
        <div v-if="peerNC" class="pc-info__id">NC号：{{ peerNC }}</div>
        <div v-else-if="peer?.profile?.bio" class="pc-info__id">{{ peer.profile.bio }}</div>

        <!-- S37：资料栏三个按钮等分不换行 -->
        <div class="pc-info__btns">
          <button class="pc-line" @click="select(convId)">发消息</button>
          <button class="pc-line" @click="call('voice')">语音通话</button>
          <button class="pc-line" @click="call('video')">视频通话</button>
        </div>

        <div class="pc-info__rows">
          <div v-if="peer?.remark" class="pc-info__row">
            <span class="pc-info__k">备注</span>
            <span class="pc-info__v">{{ peer.remark }}</span>
          </div>
          <div v-if="peer?.profile?.bio" class="pc-info__row">
            <span class="pc-info__k">签名</span>
            <span class="pc-info__v">{{ peer.profile.bio }}</span>
          </div>
          <div v-if="commonGroups" class="pc-info__row">
            <span class="pc-info__k">共同群聊</span>
            <span class="pc-info__v">{{ commonGroups }} 个</span>
          </div>
        </div>

        <div v-if="chatFiles.length" class="pc-info__files">
          <div class="pc-info__k">聊天文件</div>
          <div class="pc-info__thumbs">
            <span v-for="f in chatFiles" :key="f.id" class="pc-thumb">
              <img :src="f.src" :alt="f.name" />
              <span class="pc-thumb__name">{{ f.name }}</span>
            </span>
          </div>
        </div>
      </aside>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 窗口条 38（画布 #pc-main / #pc-window 顶条） */
.pc-win {
  flex: 0 0 38px; height: 38px; display: flex; align-items: center; gap: 8px;
  padding: 0 10px; background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.pc-win__logo { width: 19px; height: 19px; border-radius: 8px; display: block; }
.pc-win__title { font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-win__btns { margin-left: auto; display: flex; align-items: center; color: var(--text-secondary); }
.pc-win__btn {
  width: 36px; height: 28px; display: flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: inherit; border-radius: 8px; cursor: pointer;
  transition: background .14s ease, color .14s ease;
}
.pc-win__btn:hover { background: var(--search-bg); color: var(--text); }
.pc-win__btn--close { color: var(--danger); }
.pc-win__btn--close:hover { background: var(--danger-soft); color: var(--danger); }

.pc { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface); overflow: hidden; }
.pc__body { flex: 1; min-height: 0; display: flex; }

/* 图标栏 62 */
.pc-rail {
  flex: 0 0 62px; display: flex; flex-direction: column; align-items: center;
  gap: 8px; padding: 12px 0;
  background: var(--topbar-bg); border-right: 1px solid var(--border);
}
.pc-rail__logo { width: 30px; height: 30px; border-radius: 8px; margin-bottom: 4px; display: block; }
.pc-rail__item {
  width: 42px; height: 38px; border: 0; border-radius: 12px; background: transparent;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-secondary); cursor: pointer; transition: background .14s ease, color .14s ease;
}
.pc-rail__item:hover { background: var(--search-bg); color: var(--text); }
.pc-rail__item--on { color: var(--primary); background: var(--primary-soft); }
.pc-rail__item--on:hover { color: var(--primary); background: var(--primary-soft); }

/* 会话栏 */
.pc-list {
  flex: 0 0 clamp(250px, 26vw, 320px); min-width: 0; display: flex; flex-direction: column;
  background: var(--tabbar-bg); border-right: 1px solid var(--border); overflow: hidden;
}
.pc-list__title { padding: 12px 14px 0; font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.pc-list__search { padding: 10px 12px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--border); }
.pc-list__field {
  flex: 1; min-width: 0; height: 30px; display: flex; align-items: center; gap: 6px;
  padding: 0 10px; background: var(--search-bg); border-radius: 8px;
  color: var(--text-tertiary); font-size: calc(12px * var(--font-scale));
}
.pc-list__field input {
  flex: 1; min-width: 0; border: 0; outline: none; background: transparent;
  font-size: calc(12px * var(--font-scale)); color: var(--text); font-family: inherit;
}
.pc-list__field input::placeholder { color: var(--text-tertiary); }
.pc-list__add {
  flex: 0 0 28px; width: 28px; height: 28px; border: 1px solid var(--border); border-radius: 8px;
  background: transparent; color: var(--text-secondary); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background .14s ease, color .14s ease;
}
.pc-list__add:hover { background: var(--primary-soft); color: var(--primary); border-color: var(--brand-line); }
.pc-list__scroll { flex: 1; min-height: 0; overflow-y: auto; }
.pc-list__sec { padding: 8px 12px 6px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); border-bottom: 1px solid var(--border); }
.pc-list__empty { padding: 8px 8px 18px; }
.pc-chat__empty { padding-top: 48px; }

.pc-row {
  width: 100%; display: flex; align-items: center; gap: 10px;
  padding: 10px 12px; border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); text-align: left; cursor: pointer;
  transition: background .14s ease;
}
.pc-row:hover { background: var(--surface-tint); }
.pc-row--pinned { background: var(--search-bg); }
.pc-row--on { background: var(--primary-soft); }
.pc-row--on:hover { background: var(--primary-soft); }
.pc-row__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.pc-row__name { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-row__desc { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-row__aside { flex: 0 0 auto; display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.pc-row__time { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); white-space: nowrap; }

/* 聊天区 */
.pc-chat { flex: 1 1 360px; min-width: 0; display: flex; flex-direction: column; background: var(--chat-bg); }
.pc-chat__top {
  flex: 0 0 50px; height: 50px; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; background: var(--topbar-bg); border-bottom: 1px solid var(--row-line);
}
.pc-chat__title { flex: 1; min-width: 0; font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-chat__title small { display: block; font-size: calc(11px * var(--font-scale)); font-weight: 400; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-icon {
  flex: 0 0 auto; width: 30px; height: 30px; border: 0; border-radius: 8px;
  background: transparent; color: var(--text-secondary); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background .14s ease, color .14s ease;
}
.pc-icon:hover { background: var(--search-bg); color: var(--text); }
.pc-icon--lg { width: 32px; height: 32px; }
.pc-chat__msgs {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 14px;
  padding: 14px 12px 6px; background: var(--chat-bg);
}
.pc-chat__tools { flex: 0 0 auto; border-top: 1px solid var(--row-line); background: var(--topbar-bg); }
.pc-chat__row { display: flex; align-items: center; gap: 10px; padding: 7px 10px; }
.pc-chat__input {
  flex: 1; min-width: 0; height: 36px; max-height: 96px; resize: none;
  padding: 8px 10px; border: 1px solid var(--row-line); border-radius: 8px;
  background: var(--surface); color: var(--text); font-size: calc(14px * var(--font-scale)); font-family: inherit;
  line-height: 1.4; outline: none;
}
.pc-chat__input::placeholder { color: var(--text-tertiary); }
.pc-chat__input:focus { border-color: var(--primary); outline: 2px solid var(--primary); outline-offset: 2px; }
.pc-chat__send {
  flex: 0 0 auto; border: 0; border-radius: 8px; padding: 8px 13px;
  background: var(--primary); color: var(--on-primary);
  font-size: calc(14px * var(--font-scale)); font-weight: 600; font-family: inherit; cursor: pointer;
  transition: background .14s ease;
}
.pc-chat__send:hover:not(:disabled) { background: var(--primary-strong); }
.pc-chat__send:disabled { opacity: .42; cursor: not-allowed; }
.pc-chat__emoji {
  display: grid; grid-template-columns: repeat(8, 1fr); gap: 4px;
  padding: 8px; background: var(--surface); border-top: 1px solid var(--row-line);
}
.pc-chat__emoji button {
  border: 0; background: transparent; border-radius: var(--radius-xs);
  min-height: 34px; font-size: calc(21px * var(--font-scale)); line-height: 1; cursor: pointer;
}
.pc-chat__emoji button:hover { background: var(--primary-soft); }

/* 资料栏 */
.pc-info {
  flex: 0 0 clamp(286px, 30vw, 300px); min-width: 0; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; gap: 9px;
  padding: 16px 14px; background: var(--surface); border-left: 1px solid var(--border);
}
.pc-info__av { width: 62px; height: 62px; flex: 0 0 62px; border-radius: 12px; font-size: calc(22px * var(--font-scale)); }
.pc-info__name { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-info__id { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-info__btns { display: flex; gap: 5px; width: 100%; margin-top: 2px; }
.pc-line {
  flex: 1 1 0; min-width: 0; padding: 9px 2px; border-radius: 12px;
  background: var(--surface); color: var(--primary-deep);
  border: 1px solid var(--brand-line); font-size: calc(12px * var(--font-scale)); font-weight: 600;
  font-family: inherit; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  transition: background .14s ease;
}
.pc-line:hover { background: var(--primary-wash); }
.pc-info__rows { width: 100%; border-top: 1px solid var(--row-line); margin-top: 6px; padding-top: 4px; }
.pc-info__row { display: flex; align-items: center; gap: 10px; padding: 8px 0; }
.pc-info__k { flex: 0 0 auto; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.pc-info__v { flex: 1; min-width: 0; font-size: calc(12px * var(--font-scale)); color: var(--text); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-info__files { width: 100%; border-top: 1px solid var(--row-line); margin-top: 4px; padding-top: 10px; }
.pc-info__thumbs { display: flex; gap: 6px; margin-top: 7px; }
.pc-thumb { flex: 0 0 56px; width: 56px; min-width: 0; }
.pc-thumb img { width: 56px; height: 42px; border-radius: 8px; object-fit: cover; display: block; background: var(--search-bg); }
.pc-thumb__name { display: block; margin-top: 3px; font-size: calc(9px * var(--font-scale)); line-height: 1.3; color: var(--text-tertiary); text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 响应式：≥900 三栏；760–899 两栏（资料栏隐藏）；<760 单栏（会话栏隐藏） */
@media (max-width: 899px) {
  .pc-info { display: none; }
}
@media (max-width: 759px) {
  .pc-list { display: none; }
}
@media (min-width: 1024px) {
  .pc-list { flex-basis: 250px; }
  .pc-info { flex-basis: 286px; }
}
@media (min-width: 1200px) {
  .pc-list { flex-basis: 320px; }
  .pc-info { flex-basis: 300px; }
}
</style>
