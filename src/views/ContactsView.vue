<script setup lang="ts">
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

watch(selected, c => { remarkEdit.value = c?.remark || '' }, { immediate: true })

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
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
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

        <button class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg" @click="router.push('/chat/' + selected.pubkey)">{{ t('contacts.message') }}</button>

        <button class="nc-btn nc-btn--danger nc-btn--block nc-u-mt-4" @click="remove">{{ t('contacts.remove') }}</button>
      </div>
      <div v-else class="nc-empty">{{ t('contacts.gone') }}</div>
    </template>

    <!-- 列表 -->
    <template v-else>
      <header class="nc-header nc-header--top">
        <span class="nc-header__title">{{ t('home.tab.contacts') }}</span>
        <button class="nc-icon-btn" :aria-label="t('aria.addFriend')" @click="router.push('/add-friend')">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
        </button>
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
            <span v-if="store.requests.length" class="nc-badge nc-badge--alert">{{ store.requests.length }}</span>
          </div>
          <div class="nc-cell" @click="router.push('/contacts/groups')" role="button" tabindex="0">
            <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="9" r="3"/><circle cx="16" cy="10" r="2.4"/><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/></svg>
            </span>
            <span class="nc-cell__label">{{ t('contacts.groups') }}</span>
            <span class="nc-cell__chev">›</span>
          </div>
        </div>

        <div v-if="!store.contactList.length" class="nc-empty nc-empty--guide">
          <div class="nc-empty__icon">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
          </div>
          <div class="nc-empty__title">{{ t('contacts.empty.title') }}</div>
          <p class="nc-empty__desc" v-html="t('contacts.empty.desc')"></p>
          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="router.push('/add-friend')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="8" r="3.2"/><path d="M4 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M19 8v6M16 11h6"/></svg>
            {{ t('contacts.addFirst') }}
          </button>
        </div>

        <template v-else>
          <div v-if="!filtered.length" class="nc-empty">{{ t('contacts.notFound') }}</div>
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
  </section>
</template>
