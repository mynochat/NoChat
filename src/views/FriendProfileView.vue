<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 好友资料（画布 #friend-profile / #friend-pending-self / #friend-applied，01 篇 S21）
// 四种状态共用一个页面：
//   friend   已加好友 —— 头像 + 名字 + NC号、备注名、圈子入口、「发消息」
//   pending  已发出申请 —— 「申请状态」显示「等待对方验证 · 已发 2 小时」，按钮置灰不可重复点
//   applied  刚刚通过 —— 「已添加为好友」+「去通讯录」
//   stranger 没加过也没发过 —— 引导去加好友
// 备注名只存在本机，页面上写明「只你自己看得见」。
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import type { Contact } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

// 本机小仓库：NC号 ↔ 公钥、已发出的申请、发申请时填的备注。
// 键名与 AddFriendNoView / FriendScanResultView 一致。
const NC_MAP_KEY = 'nochat-nc-map'
const SENT_KEY = 'nochat-sent-requests'
const REMARK_KEY = 'nochat-pending-remarks'
const TAGS_KEY = 'nochat-contact-tags'
const EXTRA_KEY = 'nochat-contact-extra'

const toast = ref('')
const remarkEdit = ref('')
const detailMutuals = ref<Contact[]>([])
const removeOpen = ref(false)
const tags = ref<string[]>([])
const tagInput = ref('')

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

function readJSON<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) as Record<string, T> : {}
  } catch { return {} }
}

const pubkey = computed(() => String(route.params.pub || route.query.c || ''))
const contact = computed<Contact | null>(() => store.contactList.find(c => c.pubkey === pubkey.value) || null)

interface SentRecord { ts: number; name?: string; nc?: string }
const sent = computed<SentRecord | null>(() => {
  const raw = readJSON<SentRecord | number>(SENT_KEY)[pubkey.value]
  if (!raw) return null
  if (typeof raw === 'number') return { ts: raw }
  return raw
})

interface ContactExtra { area?: string; momentsCount?: number; videoCount?: number }

const extra = computed<ContactExtra>(() => readJSON<ContactExtra>(EXTRA_KEY)[pubkey.value] || {})
const area = computed(() => String(extra.value.area || (contact.value?.profile as any)?.area || (contact.value?.profile as any)?.region || ''))
const momentsCount = computed(() => Number(extra.value.momentsCount ?? (contact.value?.profile as any)?.momentsCount ?? 0))
const videoCount = computed(() => Number(extra.value.videoCount ?? (contact.value?.profile as any)?.videoCount ?? 0))
const bio = computed(() => String(contact.value?.profile?.bio || ''))
const ncNumber = computed(() => String(readJSON<string>(NC_MAP_KEY)[pubkey.value] || sent.value?.nc || ''))
const justAdded = computed(() => route.query.added === '1')

const state = computed<'friend' | 'pending' | 'applied' | 'stranger'>(() => {
  if (justAdded.value && contact.value) return 'applied'
  if (contact.value) return 'friend'
  if (sent.value) return 'pending'
  return 'stranger'
})

const name = computed(() =>
  contact.value?.remark
  || contact.value?.profile?.displayName
  || sent.value?.name
  || t('friendProfile.fallback')
)

// 「已发 2 小时」：按分钟/小时/天分档，别把 43 分钟写成 0 小时
const sentAgo = computed(() => {
  const ts = sent.value?.ts || 0
  const ms = Date.now() - ts
  if (!ts || ms < 0) return ''
  const min = Math.floor(ms / 60000)
  if (min < 1) return t('time.justNow')
  if (min < 60) return `${min} 分钟`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时`
  return `${Math.floor(hour / 24)} 天`
})

watch(contact, async c => {
  detailMutuals.value = []
  tags.value = c ? (readJSON<string[]>(TAGS_KEY)[c.pubkey] || []) : []
  if (!c) return
  // 优先用已有备注；刚成为好友时，把发申请时填的备注带过来
  const pending = String(readJSON<string>(REMARK_KEY)[c.pubkey] || '')
  remarkEdit.value = c.remark || pending
  try { detailMutuals.value = await store.mutualOf(c.pubkey) } catch { /* 读不到就按空态展示 */ }
}, { immediate: true })

function displayName(c: Contact): string {
  return c.profile?.displayName || c.remark || c.pubkey
}

function openMutual(pub: string) {
  router.push({ path: `/mutual/${pub}`, query: { from: 'profile' } })
}

function introduce() {
  if (!pubkey.value) return
  router.push(`/introduce/${pubkey.value}`)
}

async function saveRemark() {
  if (!contact.value) return
  try {
    await store.setRemark(contact.value.pubkey, remarkEdit.value.trim())
    flash(t('contacts.remarkSaved'))
  } catch { flash(t('contacts.remarkFail')) }
}

function persistTags() {
  if (!contact.value) return
  try {
    const map = readJSON<string[]>(TAGS_KEY)
    map[contact.value.pubkey] = tags.value
    localStorage.setItem(TAGS_KEY, JSON.stringify(map))
  } catch { /* 标签只存本机，存不下不影响主流程 */ }
}

function addTag() {
  const tag = tagInput.value.trim().slice(0, 12)
  if (!tag || tags.value.includes(tag) || tags.value.length >= 5) return
  tags.value = [...tags.value, tag]
  tagInput.value = ''
  persistTags()
}

function removeTag(tag: string) {
  tags.value = tags.value.filter(t => t !== tag)
  persistTags()
}

function startCall(video: boolean) {
  if (!pubkey.value) return
  router.push(`/call/${pubkey.value}${video ? '?video=1' : ''}`)
}
function askRemove() {
  if (contact.value) removeOpen.value = true
}

function forgetLocal(key: string, pub: string) {
  try {
    const map = readJSON<unknown>(key)
    if (Object.prototype.hasOwnProperty.call(map, pub)) {
      delete map[pub]
      localStorage.setItem(key, JSON.stringify(map))
    }
  } catch { /* 本机记录清理失败不影响删除 */ }
}

async function confirmRemove() {
  const target = contact.value
  if (!target) return
  try {
    await store.removeFriend(target.pubkey)
    // 删除后清掉旧的「已发出申请」/待生效备注，避免再次扫码时还误显示等待验证。
    forgetLocal(SENT_KEY, target.pubkey)
    forgetLocal(REMARK_KEY, target.pubkey)
    removeOpen.value = false
    flash(t('contacts.removed'))
    router.push('/contacts')
  } catch {
    removeOpen.value = false
    flash(t('contacts.removeFail'))
  }
}

onMounted(() => store.refresh())
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ state === 'applied' ? t('friend.add.pendingTitle') : t('contacts.profile.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div v-if="state === 'applied'" class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-result">
        <NcIcon name="check" :size="54" class="nc-result__ico nc-result__ico--ok" />
        <div class="nc-result__title">{{ t('friendProfile.applied') }}</div>
        <div class="nc-result__sub">对方现在在你的{{ t('home.tab.contacts') }}里了。<br />可以直接{{ t('contacts.message') }}。</div>
      </div>
      <button class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg" @click="router.push('/contacts')">{{ t('friendProfile.goContacts') }}</button>
    </div>

    <div v-else-if="state === 'friend'" class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-profile-hero">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="contact?.profile?.avatar" :src="contact.profile.avatar" :alt="name" />
          <template v-else>{{ name.slice(0, 1) }}</template>
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ name }}</div>
          <div class="nc-profile-hero__id">{{ t('friendProfile.ncLabel') }}{{ ncNumber || '未设置' }}</div>
        </div>
      </div>

      <div class="nc-cellgrp">
        <div class="nc-cell">
          <span class="nc-cell__label">备注和标签</span>
          <input
            v-model="remarkEdit"
            class="nc-cell__input"
            :placeholder="t('contacts.remarkPlaceholder')"
            maxlength="20"
            @keyup.enter="saveRemark"
          />
          <button class="nc-cell__act" @click="saveRemark">{{ t('common.save') }}</button>
          <div class="nc-fp__tags">
            <span v-for="tag in tags" :key="tag" class="nc-fp__tag">{{ tag }}<button type="button" :aria-label="'移除标签 ' + tag" @click="removeTag(tag)">×</button></span>
            <input v-model="tagInput" class="nc-fp__tag-input" placeholder="添加标签" maxlength="12" @keyup.enter="addTag" />
            <button type="button" class="nc-fp__tag-add" @click="addTag">添加标签</button>
          </div>
        </div>
        <div v-if="contact?.profile?.bio" class="nc-cell">
          <span class="nc-cell__label">{{ t('contacts.bioLabel') }}</span>
          <span class="nc-cell__value">{{ contact.profile.bio }}</span>
        </div>
        <div v-if="area" class="nc-cell">
          <span class="nc-cell__label">地区</span>
          <span class="nc-cell__value">{{ area }}</span>
        </div>
        <div v-if="momentsCount > 0" class="nc-cell nc-u-cursor" @click="router.push('/circle/feed')" role="button" tabindex="0">
          <span class="nc-cell__label">朋友圈</span>
          <span class="nc-cell__value">{{ momentsCount }} 条</span>
          <NcIcon name="chevron-right" :size="18" class="nc-cell__chev" />
        </div>
        <div v-if="videoCount > 0" class="nc-cell nc-u-cursor" @click="router.push('/v/' + pubkey)" role="button" tabindex="0">
          <span class="nc-cell__label">视频号</span>
          <span class="nc-cell__value">{{ videoCount }} 个</span>
          <NcIcon name="chevron-right" :size="18" class="nc-cell__chev" />
        </div>
        <div class="nc-cell nc-u-cursor" @click="introduce" role="button" tabindex="0">
          <span class="nc-cell__label" @click="introduce">{{ t('mutual.introduce') }}</span>
          <NcIcon name="chevron-right" :size="18" class="nc-cell__chev" />
        </div>
      </div>
      <div class="nc-mutual-block">
        <div class="nc-mutual-block__head">
          <span>{{ t('mutual.section') }}</span>
          <button type="button" class="nc-mutual-block__all" @click="openMutual(pubkey)">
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
        <p v-else class="nc-mutual-block__empty">{{ t('mutual.empty') }}</p>
      </div>

      <div class="nc-fp__actions">
        <button type="button" class="nc-fp__action nc-fp__action--primary" @click="router.push('/chat/' + pubkey)">
          <NcIcon name="message-square" :size="22" /><span>{{ t('contacts.message') }}</span>
        </button>
        <button type="button" class="nc-fp__action" @click="startCall(false)">
          <NcIcon name="phone" :size="22" /><span>{{ t('call.voice') }}</span>
        </button>
        <button type="button" class="nc-fp__action" @click="startCall(true)">
          <NcIcon name="video" :size="22" /><span>{{ t('call.video') }}</span>
        </button>
      </div>

      <button class="nc-fp__remove" type="button" @click="askRemove">{{ t('contacts.remove') }}</button>
    </div>

    <div v-else-if="state === 'pending'" class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-profile-hero">
        <span class="nc-avatar nc-avatar--lg">{{ name.slice(0, 1) }}</span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ name }}</div>
          <div class="nc-profile-hero__id">{{ ncNumber ? t('friendProfile.ncLabel') + ncNumber : t('friendProfile.requestApplied') }}</div>
        </div>
      </div>

      <div class="nc-cellgrp">
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('friendProfile.status') }}</span>
          <span class="nc-cell__value nc-fp__waiting">
            {{ t('friendProfile.waiting') }}<template v-if="sentAgo"> · 已发 {{ sentAgo }}</template>
          </span>
        </div>
      </div>

      <button class="nc-btn nc-btn--secondary nc-btn--block nc-btn--lg nc-fp__sent" disabled>{{ t('friend.result.sentCta') }}</button>
    </div>

    <div v-else class="nc-page__body nc-page__scroll nc-u-p-4">
      <NcEmptyState icon="user-plus" :title="t('friendProfile.notInContacts')" :action-label="t('friendProfile.addByNC')" @action="router.push('/add-friend/no')" />
    </div>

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
/* 画布 .result-big：居中、padding 46 20、图标 64、标题 18-600、说明 14-1.7 */
.nc-result { text-align: center; padding: 46px 20px; }
.nc-result__ico { width: 64px; height: 64px; margin: 0 auto 16px; display: block; color: var(--primary); }
.nc-result__ico--ok { color: var(--success); }
.nc-result__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-result__sub { margin-top: 8px; font-size: calc(14px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }

/* 画布 #friend-pending-self：申请状态用暖色墨（canvas --amber-text） */
.nc-fp__waiting { color: var(--ember-ink); }

/* 已发申请：画布 color:--text-3、cursor:default，不可再点 */
.nc-fp__sent:disabled { color: var(--text-tertiary); cursor: default; }

.nc-overlay { position: fixed; inset: 0; z-index: 50; display: flex; align-items: flex-end; justify-content: center; background: rgba(0, 0, 0, .38); }
.nc-sheet { width: min(100%, 420px); padding: 18px 16px calc(18px + var(--safe-bottom, 0px)); border-radius: 14px 14px 0 0; background: var(--surface); }
.nc-sheet__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; text-align: center; color: var(--text); }
.nc-sheet__body { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 12px; font-size: calc(14px * var(--font-scale)); color: var(--text-secondary); }
.nc-fp__remove {
  display: block; width: 100%; margin-top: var(--space-4); padding: 12px;
  border: 1px solid var(--border); border-radius: var(--radius-md);
  background: var(--surface); color: var(--danger); font-size: var(--font-md); font-family: inherit; cursor: pointer;
}

.nc-profile-hero { border: 1px solid var(--border); border-radius: 12px; }
.nc-mutual-block { margin-top: var(--space-4); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
.nc-mutual-block__head { display: flex; align-items: center; justify-content: space-between; font-size: var(--font-sm); color: var(--text-secondary); }
.nc-mutual-block__all { display: inline-flex; align-items: center; gap: 2px; border: 0; background: transparent; color: var(--primary); font-size: var(--font-xs); cursor: pointer; }
.nc-mutual-block__avatars { display: flex; gap: var(--space-2); margin-top: var(--space-3); }
.nc-mutual-block__avatar { width: 40px; height: 40px; padding: 0; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-sm); cursor: pointer; }
.nc-mutual-block__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-mutual-block__empty { margin: var(--space-3) 0 0; font-size: var(--font-xs); color: var(--text-tertiary); }
.nc-cell { min-height: 52px; }

/* 批次2视觉接线 */.nc-fp__tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
.nc-fp__tag { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 999px; background: var(--primary-soft); color: var(--primary-deep); font-size: calc(12px * var(--font-scale)); }
.nc-fp__tag button { border: 0; background: transparent; color: inherit; font-size: 14px; line-height: 1; cursor: pointer; }
.nc-fp__tag-input { width: 96px; min-height: 30px; padding: 0 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font-size: calc(12px * var(--font-scale)); }
.nc-fp__tag-add { min-height: 30px; padding: 0 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--primary); font-size: calc(12px * var(--font-scale)); cursor: pointer; }
.nc-fp__actions { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: var(--space-4); }
.nc-fp__action { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-height: 68px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); font-size: calc(12px * var(--font-scale)); cursor: pointer; }
.nc-fp__action--primary { border-color: var(--primary); background: var(--primary); color: var(--on-primary); }
</style>
