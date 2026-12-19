<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
// 平板消息页 · 画布 #tablet-portrait / #tablet-landscape / #tablet-resize
//
// 复用规则（01 篇 §4 断点 + 画布 #dt-tablet-portrait-as-phone / #dt-tablet-landscape-as-pc）：
//   <760px       单栏：平板竖屏 = 手机竖屏消息页（顶栏 + 搜索 + 会话列表）
//   760–899px    两栏：会话列表 + 聊天，右资料栏自动收起（画布 #tablet-resize 800×560 口径）
//   ≥900px       三栏：会话列表 262 + 聊天 flex + 右资料栏 230（画布 #tablet-landscape）
// 全部颜色取自 theme.css 变量，不写死任何旧色值。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import * as db from '../core/db'
import type { Message, Contact, Group } from '../core/types'

const store = useAppStore()
const router = useRouter()

const activeId = ref('')
const lastById = ref<Record<string, Message>>({})
const draft = ref('')
const toast = ref('')
const listEl = ref<HTMLElement | null>(null)

function flash(msg: string, ms = 2600) {
  toast.value = msg
  window.setTimeout(() => { if (toast.value === msg) toast.value = '' }, ms)
}

/** 会话列表：置顶会话（发给自己 + 群）在前，联系人按最近消息排序 */
interface Row {
  id: string
  name: string
  summary: string
  time: string
  unread: number
  avatar: string
  pinned: boolean
  isGroup: boolean
}

function nameOf(c: Contact): string { return c.remark || c.profile?.displayName || '未命名好友' }

function summaryOf(m?: Message): string {
  if (!m) return '暂无消息'
  if (m.type === 'text' || m.type === 'emoji') return m.plaintext || '[消息]'
  if (m.type === 'image') return '[图片]'
  if (m.type === 'voice') return '[语音]'
  if (m.type === 'file') return m.media?.fileName ? `[文件] ${m.media.fileName}` : '[文件]'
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

const rows = computed<Row[]>(() => {
  const list: Row[] = [{
    id: store.SELF_CONV,
    name: '多端传输助手',
    summary: summaryOf(lastById.value[store.SELF_CONV]) === '暂无消息'
      ? '多端传输助手 · 消息 · 文件 · 图片'
      : summaryOf(lastById.value[store.SELF_CONV]),
    time: timeOf(store.SELF_CONV),
    unread: 0,
    avatar: '',
    pinned: true,
    isGroup: false
  }]
  for (const g of store.groupList as Group[]) {
    list.push({
      id: g.id,
      name: g.name || '群聊',
      summary: summaryOf(lastById.value[g.id]),
      time: timeOf(g.id),
      unread: store.unread[g.id] || 0,
      avatar: '',
      pinned: !!g.announcement,
      isGroup: true
    })
  }
  for (const c of store.contactList as Contact[]) {
    list.push({
      id: c.pubkey,
      name: nameOf(c),
      summary: summaryOf(lastById.value[c.pubkey]),
      time: timeOf(c.pubkey),
      unread: store.unread[c.pubkey] || 0,
      avatar: c.profile?.avatar || '',
      pinned: false,
      isGroup: false
    })
  }
  const stamp = (id: string) => lastById.value[id]?.ts || 0
  return list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return stamp(b.id) - stamp(a.id)
  })
})

const active = computed<Row | null>(() => rows.value.find(r => r.id === activeId.value) || null)
const activeContact = computed<Contact | null>(() => {
  const a = active.value
  if (!a || a.isGroup || a.id === store.SELF_CONV) return null
  return (store.contactList as Contact[]).find(c => c.pubkey === a.id) || null
})
const activeGroup = computed<Group | null>(() => {
  const a = active.value
  if (!a || !a.isGroup) return null
  return (store.groupList as Group[]).find(g => g.id === a.id) || null
})

/** 右栏「NC号」：联系人资料里没有 NC 字段时如实显示未设置，不编造 */
const peerNC = computed(() => (activeContact.value ? '未设置' : '—'))
const peerRemark = computed(() => activeContact.value?.remark || '未设置')
const commonGroups = computed(() => {
  const c = activeContact.value
  if (!c) return 0
  return (store.groupList as Group[]).filter(g => g.members.some(m => m.pubkey === c.pubkey)).length
})
const groupMemberCount = computed(() => activeGroup.value?.members.length || 0)

/** 聊天文件：从本地消息里挑出图片/文件，取最近 3 个 */
const files = computed(() => {
  const id = activeId.value
  if (!id) return [] as { name: string; type: string }[]
  return store.messages
    .filter(m => m.type === 'image' || m.type === 'file')
    .slice(-3)
    .reverse()
    .map(m => ({ name: m.media?.fileName || (m.type === 'image' ? '图片' : '文件'), type: m.type }))
})

const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return `${sameDay ? '今天' : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

function scrollBottom() {
  const el = listEl.value
  if (el) el.scrollTop = el.scrollHeight
}

async function loadLast() {
  const ids = [
    store.SELF_CONV,
    ...(store.groupList as Group[]).map(g => g.id),
    ...(store.contactList as Contact[]).map(c => c.pubkey)
  ]
  const map: Record<string, Message> = {}
  await Promise.all(ids.map(async id => {
    try {
      const ms = await db.listMessages(id)
      if (ms.length) map[id] = ms[ms.length - 1]
    } catch { /* 单个会话读失败不影响列表 */ }
  }))
  lastById.value = map
}

async function select(id: string) {
  activeId.value = id
  draft.value = ''
  await store.loadMessages(id)
  scrollBottom()
}

async function sendText() {
  const text = draft.value.trim()
  const id = activeId.value
  if (!text || !id) return
  draft.value = ''
  try {
    await store.send(id, { type: 'text', text })
    await loadLast()
    scrollBottom()
  } catch {
    draft.value = text
    flash('没能发出去，检查网络后再试一次')
  }
}

function openConvFull() {
  const id = activeId.value
  if (!id) return
  router.push(id === store.SELF_CONV ? `/chat/${store.SELF_CONV}` : (activeGroup.value ? `/group/${id}` : `/chat/${id}`))
}

onMounted(async () => {
  await loadLast()
  const first = rows.value[0]
  if (first) await select(first.id)
})

onUnmounted(() => { toast.value = '' })
</script>

<template>
  <div class="tc">
    <!-- 顶栏：画布 #tablet-landscape 44px / --tabbar-bg；竖屏同款（平板竖屏 = 手机消息页） -->
    <header class="tc__top">
      <span class="tc__logo" aria-hidden="true">NC</span>
      <span class="tc__brand">NoChat</span>
      <div class="tc__search" role="search">
        <NcIcon name="search" :size="15" />
        <span>搜索会话、联系人、聊天记录</span>
      </div>
      <span class="tc__topacts">
        <button class="tc__topact" aria-label="加好友" @click="router.push('/add-friend/no')">
          <NcIcon name="plus" :size="18" />
        </button>
        <button class="tc__topact" aria-label="搜索" @click="router.push('/search')">
          <NcIcon name="search" :size="18" />
        </button>
        <button class="tc__topact" aria-label="更多" @click="router.push('/me')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>
        </button>
      </span>
    </header>

    <!-- 竖屏搜索行：画布 #tablet-portrait .search -->
    <div class="tc__searchrow">
      <NcIcon name="search" :size="16" />
      <span>搜索</span>
    </div>

    <div class="tc__body">
      <!-- 左栏：会话列表（三栏时 262px，两栏时 224px） -->
      <aside class="tc__list">
        <div class="tc__listhead">置顶会话</div>
        <button
          v-for="r in rows"
          :key="r.id"
          class="nc-list-item tc__row"
          :class="{ 'nc-list-item--pinned': r.pinned && r.id !== activeId, 'tc__row--active': r.id === activeId }"
          @click="select(r.id)"
        >
          <span class="nc-avatar">
            <img v-if="r.avatar" :src="r.avatar" alt="" />
            <template v-else>{{ r.name.slice(0, 1) }}</template>
          </span>
          <span class="nc-list-item__body">
            <span class="nc-list-item__l1">
              <span class="nc-list-item__title">{{ r.name }}</span>
              <span class="nc-list-item__ags">
                <span class="nc-list-item__time">{{ r.time }}</span>
                <span v-if="r.unread" class="nc-badge">{{ r.unread > 99 ? '99+' : r.unread }}</span>
              </span>
            </span>
            <span class="nc-list-item__desc">{{ r.summary }}</span>
          </span>
        </button>
        <NcEmptyState
          v-if="!rows.length"
          class="tc__listempty"
          icon="message-square"
          title="还没有会话"
          description="加个好友，或先往「多端传输助手」里放点东西。"
          size="compact"
        />
      </aside>

      <!-- 中栏：聊天 -->
      <section class="tc__chat">
        <header class="tc__chathead">
          <span class="tc__chattitle">
            {{ active?.name || '选择一个会话' }}
            <small v-if="activeGroup">端到端加密 · {{ groupMemberCount }} 人</small>
            <small v-else-if="activeContact">端到端加密 · NC号 {{ peerNC === '未设置' ? '未设置' : peerNC }}</small>
            <small v-else-if="active">端到端加密 · 只有你能看到</small>
          </span>
          <button class="tc__chatact" aria-label="会话详情" @click="openConvFull">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg>
          </button>
        </header>

        <div ref="listEl" class="tc__msgs">
          <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>
          <NcEmptyState
            v-if="!store.messages.length"
            class="tc__chatempty"
            icon="message-square"
            title="还没有消息"
            description="一句你好，就是聊天的开始。<br/>你们说的话只留在这两台设备上。"
            description-html
          />
          <div
            v-for="m in store.messages"
            :key="m.id"
            class="nc-msg"
            :class="{ 'nc-msg--self': m.from === store.myPub }"
          >
            <span class="nc-avatar nc-avatar--sm">
              <template v-if="m.from === store.myPub">我</template>
              <template v-else>{{ (active?.name || '对').slice(0, 1) }}</template>
            </span>
            <div class="nc-msg__body">
              <div v-if="m.from !== store.myPub && activeGroup" class="nc-msg__sender">{{ active?.name }}</div>
              <div class="nc-bubble">
                <template v-if="m.type === 'image' && m.media?.dataUrl">
                  <img class="tc__img" :src="m.media.dataUrl" alt="图片" />
                </template>
                <template v-else-if="m.type === 'voice'">语音 · {{ Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000)) }} 秒</template>
                <template v-else-if="m.type === 'file'">{{ m.media?.fileName || '文件' }}</template>
                <template v-else>{{ m.plaintext }}</template>
              </div>
            </div>
          </div>
        </div>

        <div class="tc__compose">
          <button class="tc__tool" aria-label="语音" @click="flash('长按录音在会话详情页里')">
            <NcIcon name="mic" :size="20" />
          </button>
          <input
            v-model="draft"
            class="tc__input"
            type="text"
            placeholder="发消息…"
            :disabled="!activeId"
            @keyup.enter="sendText"
          />
          <button class="tc__tool" aria-label="表情" @click="flash('表情面板在会话详情页里')">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/></svg>
          </button>
          <button class="tc__send" :disabled="!draft.trim() || !activeId" @click="sendText">发送</button>
        </div>
      </section>

      <!-- 右栏：资料（≥900px 才出现；窄到两栏时自动收起） -->
      <aside class="tc__info">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="activeContact?.profile?.avatar" :src="activeContact.profile.avatar" alt="" />
          <template v-else>{{ (active?.name || '·').slice(0, 1) }}</template>
        </span>
        <div class="tc__infoname">{{ active?.name || '—' }}</div>
        <div class="tc__infonc">
          <template v-if="activeGroup">群成员 {{ groupMemberCount }} 人</template>
          <template v-else-if="activeContact">NC号：{{ peerNC }}</template>
          <template v-else>只有你能看到</template>
        </div>

        <div class="tc__btnline">
          <button class="tc__linebtn" @click="openConvFull"><NcIcon name="send" :size="16" />发消息</button>
          <button class="tc__linebtn" @click="flash('语音通话在会话详情页里发起')"><NcIcon name="phone" :size="16" />语音</button>
        </div>
        <button class="tc__linebtn tc__linebtn--full" @click="flash('视频通话在会话详情页里发起')"><NcIcon name="video" :size="16" />视频通话</button>

        <div class="tc__infocells">
          <div class="tc__cell">
            <span class="tc__celllabel">备注</span>
            <span class="tc__cellvalue">{{ activeGroup ? '—' : peerRemark }}</span>
          </div>
          <div class="tc__cell">
            <span class="tc__celllabel">地区</span>
            <span class="tc__cellvalue">未设置</span>
          </div>
          <div class="tc__cell">
            <span class="tc__celllabel">共同群聊</span>
            <span class="tc__cellvalue">{{ activeGroup ? '—' : `${commonGroups} 个` }}</span>
          </div>
        </div>

        <div class="tc__infofiles">
          <div class="tc__fileslabel">聊天文件</div>
          <div v-if="!files.length" class="tc__filesempty">还没有图片或文件</div>
          <div v-else class="tc__files">
            <div v-for="(f, i) in files" :key="i" class="tc__file">
              <div class="tc__filethumb" :class="`tc__filethumb--${f.type}`">
                <NcIcon v-if="f.type === 'file'" class="tc__fileicon" name="file" :size="20" />
                <NcIcon v-else class="tc__fileicon" name="image" :size="20" />
              </div>
              <div class="tc__filename">{{ f.name }}</div>
            </div>
          </div>
        </div>
      </aside>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
/* 单栏（<760）：平板竖屏 = 手机竖屏消息页 */
.tc {
  display: flex; flex-direction: column;
  height: 100%; min-height: 0; overflow: hidden;
  background: var(--list-bg);
}

/* 顶栏 44px：画布 --tabbar-bg + 底部 1px --border */
.tc__top {
  flex: 0 0 44px; display: flex; align-items: center; gap: 10px;
  padding: 0 12px; background: var(--tabbar-bg);
  border-bottom: 1px solid var(--border);
}
.tc__logo {
  width: 24px; height: 24px; flex: none; border-radius: 8px;
  display: grid; place-items: center;
  background: var(--primary); color: var(--on-primary);
  font-size: calc(10px * var(--font-scale)); font-weight: 800; letter-spacing: -.5px;
}
.tc__brand { font-size: calc(15px * var(--font-scale)); font-weight: 700; color: var(--brand-deep); }
/* 搜索框：max 290 / 高 30 / --search-bg / radius 7 / 13 --text-3 */
.tc__search {
  margin-left: 10px; flex: 1; max-width: 290px; height: 30px;
  display: flex; align-items: center; gap: 6px; padding: 0 10px;
  background: var(--search-bg); border-radius: 8px;
  font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary);
  overflow: hidden; white-space: nowrap;
}
.tc__topacts { margin-left: auto; display: flex; align-items: center; gap: 4px; color: var(--text-secondary); }
.tc__topact {
  width: 34px; height: 34px; display: grid; place-items: center;
  border: 0; border-radius: 8px; background: transparent;
  color: inherit; cursor: pointer;
}
.tc__topact:hover { background: var(--surface-tint); }

/* 竖屏搜索行（<760 才显示，横屏顶栏已内嵌搜索框） */
.tc__searchrow {
  flex: none; display: flex; align-items: center; gap: 6px;
  height: 34px; padding: 0 12px;
  background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
  font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary);
}

.tc__body { flex: 1; display: flex; min-height: 0; }

/* 左栏 */
.tc__list {
  width: 100%; flex: none; display: flex; flex-direction: column;
  min-width: 0; overflow-y: auto; overflow-x: hidden;
  background: var(--tabbar-bg);
}
.tc__listhead {
  flex: none; padding: 10px 12px 8px;
  font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary);
  border-bottom: 1px solid var(--border);
}
.tc__row { border-radius: 0; }
.tc__row--active { background: var(--primary-wash); }
.tc__listempty { padding-top: 12px; }
.tc__chatempty { padding-top: 40px; }

/* 中栏：默认不出现（单栏时只有列表） */
.tc__chat { display: none; }

/* 右栏：默认不出现 */
.tc__info { display: none; }

/* ---------- 760–899：两栏（列表 224 + 聊天），右资料栏收起 ---------- */
@media (min-width: 760px) {
  .tc__searchrow { display: none; }
  .tc__list { width: 224px; flex: 0 0 224px; border-right: 1px solid var(--border); }
  .tc__chat {
    flex: 1; min-width: 0; display: flex; flex-direction: column;
    background: var(--chat-bg);
  }
  .tc__listhead { font-size: calc(12px * var(--font-scale)); }
  .tc__row .nc-list-item__title { font-size: calc(13px * var(--font-scale)); font-weight: 600; }
  .tc__row .nc-list-item__desc { font-size: calc(11px * var(--font-scale)); margin-top: 2px; }
  .tc__row { min-height: 62px; padding: 9px 11px; }
}

/* ---------- ≥900：三栏（列表 262 + 聊天 + 右栏 230） ---------- */
@media (min-width: 900px) {
  .tc__list { width: 262px; flex: 0 0 262px; }
  .tc__row { min-height: 74px; padding: 10px 12px; }
  .tc__row .nc-list-item__title { font-size: calc(14px * var(--font-scale)); font-weight: 600; }
  .tc__row .nc-list-item__desc { font-size: calc(12px * var(--font-scale)); margin-top: 3px; }
  .tc__info {
    width: 230px; flex: 0 0 230px;
    display: flex; flex-direction: column; align-items: center; gap: 8px;
    padding: 16px 14px; overflow-y: auto;
    background: var(--surface); border-left: 1px solid var(--border);
  }
}

/* ---------- ≥1200：加宽（01 篇 §4 宽屏） ---------- */
@media (min-width: 1200px) {
  .tc__list { width: 320px; flex: 0 0 320px; }
  .tc__info { width: 300px; flex: 0 0 300px; }
}

/* 聊天头部：标题 + 副标题，底部 1px --border */
.tc__chathead {
  flex: none; display: flex; align-items: center; gap: 8px;
  min-height: 46px; padding: 0 12px;
  background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.tc__chattitle {
  flex: 1; min-width: 0; font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tc__chattitle small {
  display: block; font-size: calc(11px * var(--font-scale)); font-weight: 400;
  color: var(--text-tertiary); margin-top: 1px;
}
.tc__chatact {
  width: 30px; height: 30px; flex: none; display: grid; place-items: center;
  border: 0; border-radius: 8px; background: transparent;
  color: var(--text-secondary); cursor: pointer;
}
.tc__chatact:hover { background: var(--surface-tint); }

/* 消息区：底 --chat-bg，气泡间距 14 */
.tc__msgs {
  flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 14px;
  padding: 14px 12px 6px;
  background: var(--chat-bg);
}
.tc__img { display: block; max-width: 200px; border-radius: 8px; }

/* 输入栏：画布 .chat-tools 三件套 + 发送 */
.tc__compose {
  flex: none; display: flex; align-items: center; gap: 8px;
  padding: 8px 12px calc(8px + var(--safe-bottom));
  background: var(--tabbar-bg); border-top: 1px solid var(--border);
}
.tc__tool {
  width: 34px; height: 34px; flex: none; display: grid; place-items: center;
  border: 0; border-radius: 50%; background: transparent;
  color: var(--text-secondary); cursor: pointer;
}
.tc__tool:hover { background: var(--surface-tint); }
.tc__input {
  flex: 1; min-width: 0; height: 36px;
  padding: 0 12px; font-family: inherit; font-size: calc(14px * var(--font-scale));
  color: var(--text); background: var(--surface);
  border: 1px solid var(--border); border-radius: 12px;
  outline: none;
}
.tc__input:focus { border-color: var(--primary); outline: 2px solid var(--primary); outline-offset: 2px; }
.tc__input::placeholder { color: var(--text-tertiary); }
.tc__send {
  flex: none; height: 34px; padding: 0 16px;
  font-family: inherit; font-size: calc(14px * var(--font-scale)); font-weight: 600;
  color: var(--on-primary); background: var(--primary);
  border: 0; border-radius: 12px; cursor: pointer;
}
.tc__send:disabled { opacity: .45; cursor: default; }

/* 右栏内部 */
.tc__infoname { font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); text-align: center; }
.tc__infonc {
  font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary);
  text-align: center; line-height: 1.6; word-break: break-all;
}
.tc__btnline { display: flex; gap: 6px; width: 100%; margin-top: 2px; }
.tc__linebtn {
  flex: 1; min-height: 32px; padding: 8px 0;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  font-family: inherit; font-size: calc(13px * var(--font-scale)); font-weight: 600;
  color: var(--primary-deep); background: var(--surface);
  border: 1px solid var(--brand-line); border-radius: 8px;
  cursor: pointer;
}
.tc__linebtn:hover { background: var(--primary-wash); }
.tc__linebtn--full { width: 100%; flex: none; }
.tc__infocells {
  width: 100%; margin-top: 8px; padding-top: 4px;
  border-top: 1px solid var(--row-line);
}
.tc__cell {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; padding: 8px 0; font-size: calc(12px * var(--font-scale));
}
.tc__celllabel { color: var(--text-tertiary); flex: none; }
.tc__cellvalue {
  color: var(--text); text-align: right;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tc__infofiles {
  width: 100%; margin-top: 6px; padding-top: 10px;
  border-top: 1px solid var(--row-line);
}
.tc__fileslabel { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); margin-bottom: 7px; }
.tc__filesempty { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.tc__files { display: flex; gap: 6px; }
.tc__file { width: 52px; flex: 0 0 52px; }
.tc__filethumb {
  width: 52px; height: 40px; border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); border: 1px solid var(--border);
  color: var(--text-secondary);
}
.tc__fileicon { width: 20px; height: 20px; }
.tc__filethumb--file { background: var(--bg-subtle); }
.tc__filename {
  margin-top: 3px; font-size: calc(9px * var(--font-scale)); line-height: 1.3;
  color: var(--text-tertiary); text-align: center;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>
