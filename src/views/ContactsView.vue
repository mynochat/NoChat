<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import { ref, computed, watch, onMounted } from 'vue'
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
const toast = ref('')
const remarkEdit = ref('')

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

async function remove() {
  if (!selected.value) return
  if (!confirm(t('contacts.removeConfirm'))) return
  try {
    await store.removeFriend(selected.value.pubkey)
    flash(t('contacts.removed'))
    router.push('/contacts')
  } catch { flash(t('contacts.removeFail')) }
}

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = [...store.contactList]
  if (!q) return list
  return list.filter(c => nameOf(c).toLowerCase().includes(q))
})

function openContact(c: Contact) { router.push({ path: '/contacts', query: { c: c.pubkey } }) }

onMounted(() => store.refresh())
</script>

<template>
  <section class="nc-page" :class="props.pane === 'detail' ? 'nc-page--form nc-page--contact-detail' : 'nc-page--list'">
    <!-- 详情：PC 右栏 / 手机整页 -->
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

        <button class="nc-btn nc-btn--danger nc-btn--block nc-u-mt-4" @click="remove">{{ t('contacts.remove') }}</button>
      </div>
      <NcEmptyState v-else icon="inbox" :title="t('contacts.gone')" size="compact" />
    </template>

    <!-- 列表 -->
    <template v-else>
      <header class="nc-header nc-header--top">
        <span class="nc-header__title">{{ t('home.tab.contacts') }}</span>
      </header>

      <div v-if="store.contactList.length" class="nc-search">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input v-model="query" type="search" :placeholder="t('common.search')" />
      </div>

      <div class="nc-page__body">
        <div class="nc-cellgrp nc-cellgrp--flush">
          <div class="nc-cell" @click="router.push('/requests')" role="button" tabindex="0">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
            </span>
            <span class="nc-cell__label">{{ t('contacts.newFriends') }}</span>
            <span v-if="newFriendsBadge" class="nc-badge">{{ newFriendsBadge > 99 ? '99+' : newFriendsBadge }}</span>
          </div>
          <div class="nc-cell" @click="router.push('/contacts/groups')" role="button" tabindex="0">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="9" r="3"/><circle cx="16" cy="10" r="2.4"/><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/></svg>
            </span>
            <span class="nc-cell__label">{{ t('contacts.groups') }}</span>
            <NcIcon name="chevron-right" :size="16" class="nc-cell__chev" />
          </div>
        </div>

        <NcEmptyState
          v-if="!store.contactList.length"
          icon="user-plus"
          :title="t('contacts.empty.title')"
          :description="t('contacts.empty.desc')"
          description-html
          :action-label="t('contacts.addFirst')"
          @action="router.push('/add-friend/no')"
        />

        <template v-else>
          <NcEmptyState v-if="!filtered.length" icon="search" :title="t('contacts.notFound')" size="compact" />
          <template v-else>
            <!-- 画布口径：一条「我的好友」分组标题 + 好友行（头像 + 名字，行内不带箭头） -->
            <div class="nc-section-h">{{ t('contacts.myFriends') }}</div>
            <div class="nc-cellgrp nc-cellgrp--flush">
              <div v-for="c in filtered" :key="c.pubkey" class="nc-cell" @click="openContact(c)" role="button" tabindex="0">
                <span class="nc-avatar nc-avatar--cell">
                  <img v-if="c.profile?.avatar" :src="c.profile.avatar" :alt="nameOf(c)" />
                  <template v-else>{{ nameOf(c).slice(0, 1) }}</template>
                </span>
                <span class="nc-cell__label">{{ nameOf(c) }}</span>
              </div>
            </div>
          </template>
        </template>
      </div>
    </template>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
        <button type="button" class="nc-contacts-fab" @click="router.push('/add-friend/no')">添加朋友</button>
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

.nc-contacts-page { position: relative; }
.nc-contacts-fab { position: absolute; right: 14px; bottom: calc(64px + var(--safe-bottom, 0px)); z-index: 4; padding: 9px 16px; border: 0; border-radius: 999px; background: var(--primary, #2f6fed); color: #fff; font-size: calc(14px * var(--font-scale)); font-weight: 600; font-family: inherit; box-shadow: 0 6px 18px rgba(47,111,237,.32); cursor: pointer; }
</style>
