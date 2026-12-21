<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 消息 · 搜索（画布 #msg-search，01 篇 S57）
// 画布口径：navbar「搜索」→ 表单页 padding 16 → 已填充搜索框（放大镜 + 占位「搜索联系人、群聊、聊天记录」）
// → 分组「联系人」「群聊」「聊天记录」三块 cellgrp。
// 全部本机检索，不经服务器；输入即搜（防抖 250ms）；关键词用品牌色加粗高亮。
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import * as db from '../core/db'
import type { Contact, Message } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import { readPrivacyPrefs, PRIVACY_PREFS_EVENT } from '../core/privacy-prefs'
import { formatMessageSummary, formatConversationTime } from '../core/attachment'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const keyword = ref('')
const debounced = ref('')
const allMessages = ref<Message[]>([])
const loading = ref(true)
const previewEnabled = ref(true)
function refreshPreview() { previewEnabled.value = readPrivacyPrefs().preview }
const inputEl = ref<HTMLInputElement | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null

watch(keyword, v => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { debounced.value = v.trim() }, 250)
})

const q = computed(() => debounced.value.toLowerCase())
const hasQuery = computed(() => q.value.length > 0)

function nameOf(c: Contact): string {
  return c.remark || c.profile?.displayName || t('common.unnamedFriend')
}

// 画布口径：联系人行右侧写「NC号 lizhou.nchat」；号码存在本机小仓库里（加好友时记的）
function ncOf(pub: string): string {
  try {
    const raw = localStorage.getItem('nochat-nc-map')
    const map = raw ? JSON.parse(raw) as Record<string, string> : {}
    return map[pub] || ''
  } catch { return '' }
}

// 本机把所有会话的消息读一遍，只在有搜索词时才做匹配
async function loadAll() {
  const ids = [...store.contactList.map(c => c.pubkey), ...store.groupList.map(g => g.id), store.SELF_CONV]
  const out: Message[] = []
  await Promise.all(ids.map(async id => {
    try { out.push(...await db.listMessages(id)) } catch { /* 单个会话读失败不影响其它 */ }
  }))
  allMessages.value = out
  loading.value = false
}

const matchedContacts = computed(() => {
  if (!hasQuery.value) return []
  return store.contactList.filter(c => nameOf(c).toLowerCase().includes(q.value))
})

const matchedGroups = computed(() => {
  if (!hasQuery.value) return []
  return store.groupList.filter(g => (g.name || t('contacts.groups')).toLowerCase().includes(q.value))
})

const matchedMessages = computed(() => {
  if (!hasQuery.value || !previewEnabled.value) return []
  return allMessages.value
    .filter(m => (m.plaintext || '').toLowerCase().includes(q.value))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 30)
})

// 文件单独成组：按文件名/正文匹配，不受「显示消息内容预览」影响（文件名不是聊天正文）。
const matchedFiles = computed(() => {
  if (!hasQuery.value) return []
  return allMessages.value
    .filter(m => m.type === 'file')
    .filter(m => ((m.media?.fileName || m.plaintext || '') + ' ' + (m.plaintext || '')).toLowerCase().includes(q.value))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 30)
})

const nothing = computed(() =>
  hasQuery.value && !matchedContacts.value.length && !matchedGroups.value.length &&
  !matchedMessages.value.length && !matchedFiles.value.length
)

// 高亮：把命中片段切成 [{ text, hit }]，交给模板逐段渲染（不用 v-html）
interface Seg { text: string; hit: boolean }
function segments(text: string): Seg[] {
  const src = text || ''
  const needle = debounced.value
  if (!needle) return [{ text: src, hit: false }]
  const out: Seg[] = []
  const lower = src.toLowerCase()
  const key = needle.toLowerCase()
  let i = 0
  while (i < src.length) {
    const at = lower.indexOf(key, i)
    if (at < 0) { out.push({ text: src.slice(i), hit: false }); break }
    if (at > i) out.push({ text: src.slice(i, at), hit: false })
    out.push({ text: src.slice(at, at + key.length), hit: true })
    i = at + key.length
  }
  return out
}

// 「李舟 · 09:18」：谁发的 + 时间
function convLabel(id: string): string {
  if (id === store.SELF_CONV) return t('home.self')
  const c = store.contactList.find(x => x.pubkey === id)
  if (c) return nameOf(c)
  const g = store.groupList.find(x => x.id === id)
  return g ? (g.name || t('contacts.groups')) : t('search.chatFallback')
}

function timeOf(ts: number): string {
  return formatConversationTime(ts, Date.now(), t('time.yesterday'))
}

function summaryOf(m: Message): string {
  return formatMessageSummary(m, { translator: (key: string) => (t as (k: string) => string)(key) })
}

function openContact(c: Contact) { router.push('/contacts/' + c.pubkey) }
function openGroup(id: string) { router.push('/group/' + id) }
function openMessage(m: Message) {
  if (m.convId === store.SELF_CONV) router.push('/chat/' + store.SELF_CONV)
  else if (store.groupList.some(g => g.id === m.convId)) router.push('/group/' + m.convId)
  else router.push('/chat/' + m.convId)
}

onMounted(async () => {
  refreshPreview()
  window.addEventListener(PRIVACY_PREFS_EVENT, refreshPreview)
  await store.refresh()
  await loadAll()
  inputEl.value?.focus()
})
onUnmounted(() => {
  if (timer) clearTimeout(timer)
  window.removeEventListener(PRIVACY_PREFS_EVENT, refreshPreview)
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ t('common.search') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-searchfield">
        <NcIcon name="search" :size="16"  />
        <input
          ref="inputEl"
          v-model="keyword"
          type="search"
          :placeholder="t('search.placeholder')"
          autocomplete="off"
          spellcheck="false"
        />
      </div>

      <NcEmptyState v-if="!hasQuery" icon="search" :title="t('search.lead')" />

      <NcEmptyState v-else-if="nothing" icon="search" :title="t('search.noResult')" size="compact" />

      <template v-else>
        <template v-if="matchedContacts.length">
          <div class="nc-section-h">{{ t('search.contactsGroup', { n: matchedContacts.length }) }}</div>
          <div class="nc-cellgrp">
            <div v-for="c in matchedContacts" :key="c.pubkey" class="nc-cell nc-u-cursor" @click="openContact(c)" role="button" tabindex="0">
              <span class="nc-avatar nc-avatar--cell">
                <img v-if="c.profile?.avatar" :src="c.profile.avatar" :alt="nameOf(c)" />
                <template v-else>{{ nameOf(c).slice(0, 1) }}</template>
              </span>
              <span class="nc-cell__label">
                <template v-for="(s, i) in segments(nameOf(c))" :key="i"><b v-if="s.hit" class="nc-search__hit">{{ s.text }}</b><template v-else>{{ s.text }}</template></template>
              </span>
              <span class="nc-cell__value">{{ ncOf(c.pubkey) ? t('search.ncLabel', { nc: ncOf(c.pubkey) }) : t('contacts.myFriends') }}</span>
            </div>
          </div>
        </template>

        <template v-if="matchedGroups.length">
          <div class="nc-section-h">{{ t('search.groupsGroup', { n: matchedGroups.length }) }}</div>
          <div class="nc-cellgrp">
            <div v-for="g in matchedGroups" :key="g.id" class="nc-cell nc-u-cursor" @click="openGroup(g.id)" role="button" tabindex="0">
              <span class="nc-cell__label">
                <template v-for="(s, i) in segments(g.name || t('contacts.groups'))" :key="i"><b v-if="s.hit" class="nc-search__hit">{{ s.text }}</b><template v-else>{{ s.text }}</template></template>
                <span class="nc-search__count">({{ g.members.length }})</span>
              </span>
              <NcIcon name="chevron-right" :size="18" class="nc-cell__chev" />
            </div>
          </div>
        </template>

        <template v-if="matchedMessages.length">
          <div class="nc-section-h">{{ t('search.messagesGroup', { n: matchedMessages.length }) }}</div>
          <div class="nc-cellgrp">
            <div v-for="m in matchedMessages" :key="m.id" class="nc-cell nc-u-cursor" @click="openMessage(m)" role="button" tabindex="0">
              <span class="nc-cell__label nc-search__text">
                <template v-for="(s, i) in segments(summaryOf(m))" :key="i"><b v-if="s.hit" class="nc-search__hit">{{ s.text }}</b><template v-else>{{ s.text }}</template></template>
              </span>
              <span class="nc-cell__value nc-search__meta">{{ convLabel(m.convId) }} · {{ timeOf(m.ts) }}</span>
            </div>
          </div>
        </template>

        <template v-if="matchedFiles.length">
          <div class="nc-section-h">{{ t('msg.summary.file') }}（{{ matchedFiles.length }}）</div>
          <div class="nc-cellgrp">
            <div v-for="m in matchedFiles" :key="m.id" class="nc-cell nc-u-cursor" @click="openMessage(m)" role="button" tabindex="0">
              <span class="nc-cell__label nc-search__text">
                <template v-for="(s, i) in segments(m.media?.fileName || summaryOf(m))" :key="i"><b v-if="s.hit" class="nc-search__hit">{{ s.text }}</b><template v-else>{{ s.text }}</template></template>
              </span>
              <span class="nc-cell__value nc-search__meta">{{ convLabel(m.convId) }} · {{ timeOf(m.ts) }}</span>
            </div>
          </div>
        </template>
      </template>

      <div v-if="loading && hasQuery" class="nc-loading">{{ t('search.loading') }}</div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .nc-input.filled：高 46、radius 9、底色 --surface、描边 --row-line、15 号、gap 6 */
.nc-searchfield {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 46px;
  margin-bottom: 16px;
  padding: 0 14px;
  border: 1px solid var(--row-line);
  border-radius: 12px;
  background: var(--surface);
  color: var(--text-tertiary);
}
.nc-searchfield svg { flex: none; }
.nc-searchfield input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: calc(15px * var(--font-scale));
  color: var(--text);
}
.nc-searchfield input::placeholder { color: var(--text-tertiary); }

/* S57：命中关键词用品牌色加粗 */
.nc-search__hit { color: var(--primary); font-weight: 700; }
.nc-search__count { color: var(--text-tertiary); }
.nc-search__text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-search__meta { flex: none; max-width: 46%; }

.nc-section-h { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.nc-cell { min-height: 56px; }

/* 批次2视觉接线 */</style>

