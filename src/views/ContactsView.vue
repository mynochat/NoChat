<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import type { Contact } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'

const props = defineProps<{ pane?: string }>()
const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()
const route = useRoute()
const query = ref('')
const searchOpen = ref(false)
const searchInput = ref<HTMLInputElement | null>(null)
const tagsOpen = ref(false)
const tagMap = ref<Record<string, string[]>>({})
const TAGS_KEY = 'nochat-contact-tags'
const toast = ref('')
const remarkEdit = ref('')
const removeOpen = ref(false)

const ALPHABET = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#']
const PINYIN_BOUNDARIES: Array<[string, string]> = [
  ['A', '阿'], ['B', '八'], ['C', '擦'], ['D', '搭'], ['E', '蛾'], ['F', '发'], ['G', '嘎'], ['H', '哈'],
  ['J', '击'], ['K', '喀'], ['L', '垃'], ['M', '妈'], ['N', '拿'], ['O', '哦'], ['P', '啪'], ['Q', '期'],
  ['R', '然'], ['S', '撒'], ['T', '塌'], ['W', '挖'], ['X', '昔'], ['Y', '压'], ['Z', '匝'],
]
const collator = new Intl.Collator('zh-Hans-CN')

function groupLetter(c: Contact): string {
  const first = (c.remark || c.profile?.displayName || c.pubkey || '').trim().charAt(0).toUpperCase()
  if (/[A-Z]/.test(first)) return first
  if (!/[\u4e00-\u9fff]/.test(first)) return '#'
  let hit = '#'
  for (const [letter, boundary] of PINYIN_BOUNDARIES) {
    if (collator.compare(first, boundary) >= 0) hit = letter
    else break
  }
  return hit
}

const grouped = computed(() => {
  const map = new Map<string, Contact[]>()
  for (const c of filtered.value) {
    const key = groupLetter(c)
    const list = map.get(key) || []
    list.push(c)
    map.set(key, list)
  }
  return ALPHABET.map(letter => ({
    letter,
    items: (map.get(letter) || []).sort((a, b) => collator.compare(nameOf(a), nameOf(b))),
  })).filter(g => g.items.length)
})
const indexLetters = computed(() => ALPHABET)
function scrollToGroup(letter: string) {
  document.getElementById('contact-group-' + letter)?.scrollIntoView({ block: 'start' })
}

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

function nameOf(c: Contact): string {
  return c.remark || c.profile?.displayName || t('common.unnamedFriend')
}

const selectedPub = computed(() => String(route.query.c || ''))
const selected = computed(() => store.contactList.find(c => c.pubkey === selectedPub.value) || null)
const detailMutuals = ref<Contact[]>([])
const newFriendsBadge = computed(() => (store.unreadRequests || 0) + (store.unreadIntros || 0))

watch(selected, async c => {
  remarkEdit.value = c?.remark || ''
  detailMutuals.value = []
  if (!c) return
  try { detailMutuals.value = await store.mutualOf(c.pubkey) } catch { /* 读不到就按空态展示 */ }
}, { immediate: true })

function displayName(c: Contact): string {
  return c.profile?.displayName || c.remark || c.pubkey
}

function openMutual(pub: string) {
  router.push({ path: `/mutual/${pub}`, query: { from: 'contacts' } })
}

async function saveRemark() {
  if (!selected.value) return
  try {
    await store.setRemark(selected.value.pubkey, remarkEdit.value.trim())
    flash(t('contacts.remarkSaved'))
  } catch { flash(t('contacts.remarkFail')) }
}

function askRemove() {
  if (selected.value) removeOpen.value = true
}

async function confirmRemove() {
  const target = selected.value
  if (!target) return
  try {
    await store.removeFriend(target.pubkey)
    removeOpen.value = false
    flash(t('contacts.removed'))
    router.push('/contacts')
  } catch {
    removeOpen.value = false
    flash(t('contacts.removeFail'))
  }
}

function readTags(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(TAGS_KEY)
    return raw ? JSON.parse(raw) as Record<string, string[]> : {}
  } catch { return {} }
}

function tagsOf(c: Contact): string[] {
  return tagMap.value[c.pubkey] || []
}

const tagEntries = computed(() => {
  const map = new Map<string, string[]>()
  for (const c of store.contactList) {
    for (const tag of tagsOf(c)) {
      const pubs = map.get(tag) || []
      pubs.push(c.pubkey)
      map.set(tag, pubs)
    }
  }
  return Array.from(map, ([tag, pubs]) => ({ tag, count: pubs.length }))
    .sort((a, b) => collator.compare(a.tag, b.tag))
})

async function openSearch() {
  searchOpen.value = true
  await nextTick()
  searchInput.value?.focus()
}

function closeSearch() {
  query.value = ''
  searchOpen.value = false
  tagsOpen.value = false
}

function openTag(tag: string) {
  query.value = tag
  searchOpen.value = true
}
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = [...store.contactList]
  if (!q) return list
  return list.filter(c =>
    nameOf(c).toLowerCase().includes(q)
    || (c.profile?.displayName || '').toLowerCase().includes(q)
    || c.pubkey.toLowerCase().includes(q)
    || tagsOf(c).some(tag => tag.toLowerCase().includes(q))
  )
})

function openContact(c: Contact) { router.push({ path: '/contacts', query: { c: c.pubkey } }) }

onMounted(() => { tagMap.value = readTags(); void store.refresh() })
</script>

<template>
  <section class="nc-page" :class="props.pane === 'detail' ? 'nc-page--form nc-page--contact-detail' : 'nc-page--list'">
    <template v-if="props.pane === 'detail'">
      <header class="nc-header">
        <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.push('/contacts')">
          <NcIcon name="arrow-left" :size="24"  />
        </button>
        <span class="nc-header__title">{{ t('contacts.profile.title') }}</span>
      </header>

      <div v-if="selected" class="nc-page__body nc-page__scroll nc-contact-detail__body">
        <div class="nc-profile-hero">
          <span class="nc-avatar nc-avatar--lg">
            <img v-if="selected.profile?.avatar" :src="selected.profile.avatar" :alt="nameOf(selected)" />
            <template v-else>{{ nameOf(selected).slice(0, 1) }}</template>
          </span>
          <div class="nc-profile-hero__meta">
            <div class="nc-profile-hero__name">{{ nameOf(selected) }}</div>
            <div v-if="selected.profile?.bio" class="nc-profile-hero__id">{{ selected.profile.bio }}</div>
          </div>
        </div>

        <div class="nc-cellgrp">
          <div class="nc-cell">
            <span class="nc-cell__label">{{ t('contacts.remarkLabel') }}</span>
            <input v-model="remarkEdit" class="nc-cell__input" :placeholder="t('contacts.remarkPlaceholder')" @keyup.enter="saveRemark" />
            <button class="nc-cell__act" @click="saveRemark">{{ t('common.save') }}</button>
          </div>
          <div v-if="selected.profile?.bio" class="nc-cell">
            <span class="nc-cell__label">{{ t('contacts.bioLabel') }}</span>
            <span class="nc-cell__value">{{ selected.profile.bio }}</span>
          </div>
        </div>

        <div v-if="selected && detailMutuals.length" class="nc-mutual-block">
          <div class="nc-mutual-block__head">
            <span>{{ t('mutual.section') }}</span>
            <button type="button" class="nc-mutual-block__all" @click="openMutual(selected.pubkey)">
              {{ t('mutual.viewAll') }}
              <NcIcon name="chevron-right" :size="14" />
            </button>
          </div>
          <div v-if="detailMutuals.length" class="nc-mutual-block__avatars">
            <button
              v-for="c in detailMutuals.slice(0, 3)"
              :key="c.pubkey"
              type="button"
              class="nc-mutual-block__avatar"
              :aria-label="displayName(c)"
              @click="router.push('/contacts/' + c.pubkey)"
            >
              <img v-if="c.profile?.avatar" :src="c.profile?.avatar" :alt="displayName(c)" />
              <template v-else>{{ displayName(c).slice(0, 1) }}</template>
            </button>
          </div>
        </div>

        <button class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg" @click="router.push('/chat/' + selected.pubkey)">{{ t('contacts.message') }}</button>

        <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-4" @click="router.push('/introduce/' + selected.pubkey)">
          <NcIcon name="users" :size="16" />
          {{ t('mutual.introduce') }}
        </button>

        <button class="nc-btn nc-btn--danger nc-btn--block nc-u-mt-4" @click="askRemove">{{ t('contacts.remove') }}</button>
      </div>
      <NcEmptyState v-else icon="inbox" :title="t('contacts.gone')" size="compact" />
    </template>

    <template v-else>
      <header class="nc-header nc-header--top">
        <span class="nc-header__title">{{ t('home.tab.contacts') }}</span>
        <div class="nc-header__actions">
          <button class="nc-icon-btn nc-search-toggle" :aria-label="t('common.search')" @click="openSearch">
            <NcIcon name="search" :size="20" />
          </button>
          <button class="nc-icon-btn" :aria-label="t('contacts.addFirst')" @click="router.push('/add-friend/no')">
            <NcIcon name="plus" :size="22" />
          </button>
        </div>
      </header>

      <div v-if="searchOpen && store.contactList.length" class="nc-search">
        <NcIcon name="search" :size="16" />
        <input ref="searchInput" v-model="query" type="search" :placeholder="t('common.search')" />
        <button type="button" class="nc-search__cancel" @click="closeSearch">取消</button>
      </div>

      <div class="nc-page__body">
        <div class="nc-cellgrp nc-cellgrp--flush">
          <div class="nc-cell" @click="router.push('/requests')" role="button" tabindex="0">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <NcIcon name="user-plus" :size="22" />
            </span>
            <span class="nc-cell__label">{{ t('contacts.newFriends') }}</span>
            <span v-if="newFriendsBadge" class="nc-badge">{{ newFriendsBadge > 99 ? '99+' : newFriendsBadge }}</span>
          </div>
          <div class="nc-cell" @click="router.push('/contacts/groups')" role="button" tabindex="0">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <NcIcon name="users-round" :size="22" />
            </span>
            <span class="nc-cell__label">{{ t('contacts.groups') }}</span>
            <NcIcon name="chevron-right" :size="16" class="nc-cell__chev" />
          </div>
          <div class="nc-cell" role="button" tabindex="0" :aria-expanded="tagsOpen ? 'true' : 'false'" @click="tagsOpen = !tagsOpen">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <NcIcon name="users" :size="22" />
            </span>
            <span class="nc-cell__label">标签</span>
            <NcIcon name="chevron-right" :size="16" class="nc-cell__chev" :class="{ 'is-open': tagsOpen }" />
          </div>
        </div>
        <div v-if="tagsOpen" class="nc-tag-panel">
          <template v-if="tagEntries.length">
            <button v-for="entry in tagEntries" :key="entry.tag" type="button" class="nc-tag-panel__item" @click="openTag(entry.tag)">
              <span>{{ entry.tag }}</span><span class="nc-tag-panel__count">{{ entry.count }}</span>
            </button>
          </template>
          <p v-else class="nc-tag-panel__empty">暂无标签</p>
        </div>

        <NcEmptyState
          v-if="!store.contactList.length"
          icon="user-plus"
          :title="t('contacts.empty.title')"
          :action-label="t('contacts.addFirst')"
          @action="router.push('/add-friend/no')"
        />

        <template v-else>
          <NcEmptyState v-if="!filtered.length" icon="search" :title="t('contacts.notFound')" size="compact" />
          <template v-else>
            <div class="nc-contact-list">
              <div v-for="g in grouped" :key="g.letter" :id="`contact-group-${g.letter}`" class="nc-contact-group">
                <div class="nc-section-h">{{ g.letter }}</div>
                <div class="nc-cellgrp nc-cellgrp--flush">
                  <div v-for="c in g.items" :key="c.pubkey" class="nc-cell" @click="openContact(c)" role="button" tabindex="0">
                    <span class="nc-avatar nc-avatar--cell">
                      <img v-if="c.profile?.avatar" :src="c.profile.avatar" :alt="nameOf(c)" />
                      <template v-else>{{ nameOf(c).slice(0, 1) }}</template>
                    </span>
                    <span class="nc-cell__label">{{ nameOf(c) }}</span>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="indexLetters.length" class="nc-index" aria-label="A-Z">
              <button v-for="letter in indexLetters" :key="letter" type="button" :disabled="!grouped.some(g => g.letter === letter)" @click="scrollToGroup(letter)">{{ letter }}</button>
            </div>
          </template>
        </template>
      </div>
    </template>

    <div v-if="removeOpen" class="nc-overlay" @click.self="removeOpen = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('contacts.remove') }}</div>
        <div class="nc-sheet__body">
          <NcIcon name="trash" :size="24" />
          <span>{{ t('contacts.removeConfirm') }}</span>
        </div>
        <button class="nc-btn nc-btn--danger-solid nc-btn--block nc-u-mt-4" @click="confirmRemove">{{ t('contacts.remove') }}</button>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="removeOpen = false">{{ t('common.cancel') }}</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
</section>
</template>

<style scoped>
/* 批次2视觉接线 */

.nc-page--list .nc-cellgrp--flush > .nc-cell { min-height: 56px; }
.nc-page--list .nc-section-h { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.nc-page--list .nc-cell__chev { color: var(--text-tertiary); }

.nc-mutual-block { margin: var(--space-4) 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
.nc-mutual-block__head { display: flex; align-items: center; justify-content: space-between; font-size: var(--font-sm); color: var(--text-secondary); }
.nc-mutual-block__all { display: inline-flex; align-items: center; gap: 2px; border: 0; background: transparent; color: var(--primary); font-size: var(--font-xs); cursor: pointer; }
.nc-mutual-block__avatars { display: flex; gap: var(--space-2); margin-top: var(--space-3); }
.nc-mutual-block__avatar { width: 40px; height: 40px; padding: 0; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-sm); cursor: pointer; }
.nc-mutual-block__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-mutual-block__empty { margin: var(--space-3) 0 0; font-size: var(--font-xs); color: var(--text-tertiary); }

.nc-header__actions { display: flex; align-items: center; gap: 2px; margin-left: auto; }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-contact-list { position: relative; padding-right: 26px; }
.nc-contact-group { scroll-margin-top: 8px; }
.nc-index { position: absolute; right: 2px; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; gap: 1px; z-index: 2; }
.nc-index button { width: 22px; min-height: 18px; padding: 0; border: 0; background: transparent; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); line-height: 18px; cursor: pointer; }
.nc-index button:hover { color: var(--primary); }
.nc-index button:disabled { opacity: .3; cursor: default; }
.nc-overlay { position: fixed; inset: 0; z-index: 50; display: flex; align-items: flex-end; justify-content: center; background: rgba(0, 0, 0, .38); }
.nc-sheet { width: min(100%, 420px); padding: 18px 16px calc(18px + var(--safe-bottom, 0px)); border-radius: 14px 14px 0 0; background: var(--surface); }
.nc-sheet__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; text-align: center; color: var(--text); }
.nc-sheet__body { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 12px; font-size: calc(14px * var(--font-scale)); color: var(--text-secondary); }
.nc-search {
  display: flex; align-items: center; gap: 8px; margin: 0 12px 8px; padding: 0 10px; min-height: 40px;
  border: 1px solid var(--row-line); border-radius: 10px; background: var(--surface-tint); color: var(--text-tertiary);
}
.nc-search input { flex: 1; min-width: 0; border: 0; background: transparent; outline: none; color: var(--text); font-size: calc(14px * var(--font-scale)); }
.nc-search__cancel { border: 0; background: transparent; color: var(--primary); font-size: calc(14px * var(--font-scale)); cursor: pointer; }
.nc-search-toggle { color: var(--primary); }
.nc-tag-panel { margin: 8px 0 12px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
.nc-tag-panel__item { display: flex; align-items: center; justify-content: space-between; width: 100%; min-height: 38px; padding: 0 4px; border: 0; background: transparent; color: var(--text); font-size: calc(14px * var(--font-scale)); cursor: pointer; }
.nc-tag-panel__count { color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); }
.nc-tag-panel__empty { margin: 0; padding: 8px 4px; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale)); }
.nc-cell__chev.is-open { transform: rotate(90deg); }
</style>
