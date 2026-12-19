<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 转让群主（画布 #group-transfer，01 篇 S98）
// 画布口径：navbar「转让群主」；单选列表（头像 32 + 名字 + 右侧「管理员」灰字）；
// 底部整宽红色「确认转让」。必须二次确认，写明「转让后你变为普通成员，操作不可撤销」。
// 候选人里不含自己（不可转让给自己）。
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getGroupRoles, transferOwner, type GroupRoles } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)

// 群主 / 管理员判定从 core 读（IndexedDB 群角色 + GROUP_META）；不再读本机角色表。
const roles = ref<GroupRoles | null>(null)
async function loadRoles() {
  roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null
}
watch(gid, () => { void loadRoles() })

// 不可转让给自己：候选里剔掉当前群主（老群群主由 core 兜底为首位成员）。
const candidates = computed(() => {
  const owner = roles.value?.owner || (group.value?.members || [])[0]?.pubkey || ''
  return (group.value?.members || []).filter(m => m.pubkey !== owner)
})

const picked = ref('')
const confirmOpen = ref(false)
const busy = ref(false)
const error = ref('')

function nameOf(pub: string): string {
  if (pub === store.myPub) return '我'
  const c = store.contactList.find(x => x.pubkey === pub)
  return c?.remark || c?.profile?.displayName || t('common.unnamedFriend')
}
function avatarOf(pub: string): string {
  return store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}
function roleOf(pub: string): string {
  return roles.value?.admins.includes(pub) ? t('group.role.admin') : ''
}

const pickedName = computed(() => (picked.value ? nameOf(picked.value) : ''))

function back() { router.push(`/group/${gid.value}/manage`) }

function ask() {
  if (!picked.value || busy.value) return
  error.value = ''
  confirmOpen.value = true
}

async function commit() {
  if (!picked.value) return
  busy.value = true
  try {
    // core 写 IndexedDB 群角色 + 发布 GROUP_META(1043)；退群/转让绝不删聊天记录
    const result = await transferOwner(gid.value, picked.value)
    await store.refresh()
    await loadRoles()
    if (!result.published) error.value = t('group.transfer.offline')
    confirmOpen.value = false
    if (result.published) back()
  } catch {
    error.value = t('group.transfer.fail')
    confirmOpen.value = false
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await store.refresh()
  await loadRoles()
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.transferOwner') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <div class="nc-section-label">选择新群主</div>
      <div v-if="candidates.length" class="nc-cellgrp">
        <div
          v-for="m in candidates"
          :key="m.pubkey"
          class="nc-cell g-row"
          role="radio"
          :aria-checked="picked === m.pubkey"
          tabindex="0"
          @click="picked = m.pubkey"
          @keyup.enter="picked = m.pubkey"
        >
          <span class="g-dot" :class="{ 'g-dot--on': picked === m.pubkey }" />
          <span class="nc-avatar g-row__av">
            <img v-if="avatarOf(m.pubkey)" :src="avatarOf(m.pubkey)" :alt="nameOf(m.pubkey)" />
            <template v-else>{{ nameOf(m.pubkey).slice(0, 1) }}</template>
          </span>
          <span class="nc-cell__label">{{ nameOf(m.pubkey) }}</span>
          <span v-if="roleOf(m.pubkey)" class="g-row__role">{{ roleOf(m.pubkey) }}</span>
        </div>
      </div>

      <NcEmptyState
        v-else
        :title="t('group.transfer.empty')"
        :description="t('group.transfer.emptyDesc')"
        :action-label="t('group.invite')"
        icon="user-plus"
        @action="router.push(`/group/${gid}/invite`)"
      />

      <p v-if="error" class="nc-hint g-error">{{ error }}</p>
      <p v-else class="nc-hint g-hint">{{ t('group.transfer.hint') }}</p>

      <button class="g-btn-danger" :disabled="!picked || busy" @click="ask">{{ t('group.transfer.confirm') }}</button>
    </div>

    <div v-if="confirmOpen" class="nc-overlay nc-overlay--center" @click.self="confirmOpen = false">
      <div class="g-confirm">
        <div class="g-confirm__body">
          <b>{{ t('group.transfer.confirmTitle', { name: pickedName }) }}</b>
          {{ t('group.transfer.hint') }}
        </div>
        <div class="g-confirm__btns">
          <button @click="confirmOpen = false">{{ t('common.cancel') }}</button>
          <button class="g-confirm__danger" :disabled="busy" @click="commit">{{ t('group.transfer.confirm') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布 .cell：padding 12 15、gap 12、min-height 50、15 号 */
.g-row { cursor: pointer; }
.g-row__av { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 8px; font-size: var(--font-sm); }
.g-row__role { font-size: calc(14px * var(--font-scale)); color: var(--text-tertiary); flex: 0 0 auto; }

/* 画布 .radiodot：20 圆、1.6px 描边 --chip-border；.on 填 --brand + 白点 7 */
.g-dot {
  width: 20px; height: 20px; flex: 0 0 20px; border-radius: 50%;
  border: 1.6px solid var(--border-strong);
  display: flex; align-items: center; justify-content: center;
}
.g-dot--on { border-color: var(--primary); background: var(--primary); }
.g-dot--on::after { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--on-primary); }

.g-hint { margin: 0 2px 16px; }
.g-error { margin: 0 2px 16px; color: var(--danger); }

/* 画布 .btn-solid（红）：整宽、radius 10、padding 14、16-600 */
.g-btn-danger {
  display: block; width: 100%; padding: 14px; border: 0; border-radius: 12px;
  background: var(--danger); color: var(--on-danger);
  font-size: calc(16px * var(--font-scale)); font-weight: 600; text-align: center; cursor: pointer; font-family: inherit;
}
.g-btn-danger:disabled { opacity: .45; cursor: default; }

/* 画布 .confirm-sheet：左右 24、radius 14、正文 padding 24 20 居中、按钮等分 */
.g-confirm {
  width: calc(100% - 48px); background: var(--surface); border-radius: 12px;
  overflow: hidden; border: 1px solid var(--border);
}
.g-confirm__body {
  padding: 24px 20px; text-align: center; font-size: calc(15px * var(--font-scale));
  color: var(--text); line-height: 1.7;
}
.g-confirm__body b { display: block; font-size: calc(16px * var(--font-scale)); margin-bottom: 6px; }
.g-confirm__btns { display: flex; border-top: 1px solid var(--row-line); }
.g-confirm__btns button {
  flex: 1; padding: 14px; border: 0; background: transparent;
  font-size: calc(15px * var(--font-scale)); color: var(--text-secondary); cursor: pointer; font-family: inherit;
}
.g-confirm__btns button + button { border-left: 1px solid var(--row-line); }
.g-confirm__danger { color: var(--danger); font-weight: 600; }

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

.g-btn-danger { min-height: 46px; border-radius: 8px; }

.g-body { padding: 16px; }
.g-btn-danger { background: var(--danger); color: var(--on-primary); border-radius: 8px; }
</style>
