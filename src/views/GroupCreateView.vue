<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 发起群聊（画布 #group-create，01 篇 S70）
// 画布口径：navbar「发起群聊」+ 右侧「完成(N)」（--brand 蓝字）；搜索框；多选好友列表
// （勾选点 + 40px 头像 + 名字）；完成 → 群聊。少于 2 人不能建群，建完提示「已创建群聊」。
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

const { t, locale } = useI18n()

const picked = ref<string[]>([])
const keyword = ref('')
const busy = ref(false)
const error = ref('')

function nameOf(pub: string): string {
  const c = store.contactList.find(x => x.pubkey === pub)
  return c?.remark || storeProfile(pub)?.displayName || c?.profile?.displayName || t('common.unnamedFriend')
}
function avatarOf(pub: string): string {
  return storeProfile(pub)?.avatar || store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}

const list = computed(() => {
  const k = keyword.value.trim().toLowerCase()
  if (!k) return store.contactList
  return store.contactList.filter(c => nameOf(c.pubkey).toLowerCase().includes(k))
})

const count = computed(() => picked.value.length)
const canCreate = computed(() => !busy.value && count.value >= 2)

function toggle(pub: string) {
  const i = picked.value.indexOf(pub)
  if (i >= 0) picked.value.splice(i, 1)
  else picked.value.push(pub)
}

function back() { router.back() }

async function done() {
  if (busy.value) return
  if (count.value < 2) { error.value = t('group.create.minFriends'); return }
  error.value = ''
  busy.value = true
  try {
    const gid = await store.createGroup()
    for (const pub of picked.value) await store.invite(gid, pub)
    const names = picked.value.map(pub => storeProfile(pub)?.displayName || nameOf(pub)).filter(Boolean).slice(0, 3)
    if (names.length) await store.renameGroup(gid, names.join('、').slice(0, 30))
    router.replace(`/group/${gid}`)
  } catch {
    error.value = t('group.create.fail')
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await store.refresh()
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.create.title') }}</span>
      <button class="g-done" :disabled="!canCreate" @click="done">{{ t('group.create.done', { n: count }) }}</button>
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <!-- 画布 .search：高 44、radius 9、--search-bg、15 号、图标 18 -->
      <label class="g-search">
        <NcIcon name="search" :size="18" />
        <input v-model="keyword" type="search" :placeholder="t('common.search')" />
      </label>

      <div v-if="list.length" class="nc-cellgrp">
        <div
          v-for="c in list"
          :key="c.pubkey"
          class="nc-cell g-row"
          role="checkbox"
          :aria-checked="picked.includes(c.pubkey)"
          tabindex="0"
          @click="toggle(c.pubkey)"
          @keyup.enter="toggle(c.pubkey)"
        >
          <span class="g-dot" :class="{ 'g-dot--on': picked.includes(c.pubkey) }" />
          <span class="nc-avatar nc-avatar--cell g-row__av">
            <img v-if="avatarOf(c.pubkey)" :src="avatarOf(c.pubkey)" :alt="nameOf(c.pubkey)" />
            <template v-else>{{ nameOf(c.pubkey).slice(0, 1) }}</template>
          </span>
          <span class="nc-cell__label">{{ nameOf(c.pubkey) }}</span>
        </div>
      </div>

      <NcEmptyState
        v-else
        :title="keyword.trim() ? t('group.create.notFound') : t('home.empty.title')"
        :action-label="t('common.goContacts')"
        icon="search"
        @action="router.push('/contacts')"
      />

      <p v-if="error" class="nc-hint g-error">{{ error }}</p>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布 navbar .act：右侧「完成(N)」--brand 蓝字、14 号 */
.g-done {
  margin-left: auto; border: 0; background: transparent; padding: 0;
  font-size: calc(14px * var(--font-scale)); color: var(--primary); cursor: pointer; font-family: inherit;
}
.g-done:disabled { color: var(--text-tertiary); cursor: default; }

/* 画布 .search：高 44、radius 9、--search-bg、图标 18、15 号 */
.g-search {
  display: flex; align-items: center; gap: 8px; height: 44px;
  padding: 0 12px; margin-bottom: 12px;
  background: var(--search-bg); border-radius: 12px; color: var(--text-tertiary);
}
.g-search input {
  flex: 1; min-width: 0; border: 0; background: transparent;
  font-size: calc(15px * var(--font-scale)); color: var(--text); font-family: inherit; outline: none;
}
.g-search input::placeholder { color: var(--text-tertiary); }

/* 画布 .cell：padding 12 15、gap 12、min-height 50、15 号 */
.g-row { cursor: pointer; }
.g-row__av { border-radius: 8px; }

/* 画布 .radiodot：20 圆、1.6px 描边 --chip-border；.on 填 --brand + 白点 7 */
.g-dot {
  width: 20px; height: 20px; flex: 0 0 20px; border-radius: 50%;
  border: 1.6px solid var(--border-strong);
  display: flex; align-items: center; justify-content: center;
}
.g-dot--on { border-color: var(--primary); background: var(--primary); }
.g-dot--on::after { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--on-primary); }

.g-error { margin: 0 2px; color: var(--danger); }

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
.g-btn { min-height: 46px; border-radius: 8px; }
</style>
