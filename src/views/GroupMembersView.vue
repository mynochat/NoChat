<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 群成员管理（画布 #group-members，01 篇 S26）
// 画布口径：navbar「群成员管理」（右侧留空）；单组 cellgrp，每行 34px 圆角头像 + 名字 +
// 右侧灰色说明：群主 / 管理员 / 移除。formpage padding 10，cell padding 6 14、min-height 46。
// GRP-18：群主可移除任何其他成员；普通成员只能移除自己邀请进来的人。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getGroupRoles, type GroupRoles } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)
const members = computed(() => group.value?.members || [])

// 角色真源：core/group.ts 的 IndexedDB 字段（owner / admins / metaRev），
// 不再用 localStorage 伪造「首位是群主、后两位是管理员」。
const roles = ref<GroupRoles | null>(null)
async function loadRoles() {
  try { roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null } catch { roles.value = null }
}

// W2 群昵称真源：IndexedDB group.members[].groupNick（core/group.ts setGroupNick 写入）。
// Member 类型未声明该字段，用局部类型转换读取；群昵称优先于通讯录名。
function groupNickOf(pub: string): string {
  const ms = (group.value?.members || []) as Array<{ pubkey: string; groupNick?: string }>
  const m = ms.find(x => x.pubkey === pub)
  return (m?.groupNick || '').trim()
}
function nameOf(pub: string): string {
  const gn = groupNickOf(pub)
  if (gn) return gn
  if (pub === store.myPub) return '我'
  const c = store.contactList.find(x => x.pubkey === pub)
  return c?.remark || storeProfile(pub)?.displayName || c?.profile?.displayName || t('common.unnamedFriend')
}
function avatarOf(pub: string): string {
  return storeProfile(pub)?.avatar || store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}
function roleOf(pub: string): string {
  if (!roles.value) return ''
  if (pub === roles.value.owner) return t('group.role.owner')
  if (roles.value.admins.includes(pub)) return t('group.role.admin')
  return ''
}
// GRP-18 裁决 8：群主可移出任何其他成员；普通成员仍只能移出自己邀请进来的人，
// 且不能移出群主/管理员（即使 invitedBy 是自己）。
function canKick(pub: string): boolean {
  if (pub === store.myPub) return false
  if (!roles.value) return false
  if (roles.value.isOwner) return pub !== roles.value.owner
  if (pub === roles.value.owner) return false
  if (roles.value.admins.includes(pub)) return false
  const m = members.value.find(x => x.pubkey === pub)
  return !!m && m.invitedBy === store.myPub
}

function back() { router.push(`/group/${gid.value}/manage`) }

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
      <span class="nc-header__title">{{ t('group.members.manage') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <div class="nc-section-label">群成员（{{ members.length }}）</div>
      <div v-if="members.length" class="nc-cellgrp">
        <div v-for="m in members" :key="m.pubkey" class="nc-cell g-row">
          <span class="nc-avatar g-row__av">
            <img v-if="avatarOf(m.pubkey)" :src="avatarOf(m.pubkey)" :alt="nameOf(m.pubkey)" />
            <template v-else>{{ nameOf(m.pubkey).slice(0, 1) }}</template>
          </span>
          <span class="nc-cell__label g-row__name">{{ nameOf(m.pubkey) }}</span>
          <button v-if="canKick(m.pubkey)" class="g-row__act" @click="store.kick(gid, m.pubkey)">{{ t('group.members.remove') }}</button>
          <span v-else-if="roleOf(m.pubkey)" class="g-row__role">{{ roleOf(m.pubkey) }}</span>
        </div>
      </div>

      <NcEmptyState
        v-else
        :title="t('group.members.empty')"
        :description="t('group.members.emptyDesc')"
        :action-label="t('group.invite')"
        icon="user-plus"
        @action="router.push(`/group/${gid}/invite`)"
      />

      <p class="nc-hint g-hint">{{ t('group.members.hint') }}</p>
    </div>
  </section>
</template>

<style scoped>
/* 画布 #group-members .formpage{padding:10px} */
.g-body { padding: 10px; }

/* 画布 .cell{padding:6px 14px;min-height:46px} + .cavatar34px} */
.g-row { padding: 6px 14px; min-height: 46px; }
.g-row__av { width: 34px; height: 34px; flex: 0 0 34px; border-radius: 8px; font-size: var(--font-xs); }
.g-row__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.g-row__role { font-size: calc(14px * var(--font-scale)); color: var(--text-tertiary); flex: 0 0 auto; }
.g-row__act {
  flex: 0 0 auto; border: 0; background: transparent; padding: 0;
  font-size: calc(14px * var(--font-scale)); color: var(--danger); cursor: pointer; font-family: inherit;
}
.g-hint { margin: 14px 4px 0; }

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
.g-row { min-height: 52px; }
.g-row__av { border-radius: 8px; }
</style>
