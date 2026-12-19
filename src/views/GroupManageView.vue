<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 群管理（画布 #group-manage / #dt-pc-group-manage，01 篇 S25 / S89）
// 画布口径：navbar「群管理」+ 右侧三点；第一组四格：群公告 编辑 › / 群名称 › /
// 邀请朋友进群（需群主确认）› / 群成员管理 ›；第二组：转让群主 › / 解散群聊（红）。
// 只有群主能进来；非群主不显示入口（不是置灰）。
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { decideGroupJoin, getGroupRoles, listPendingGroupJoins, type GroupRoles, type PendingGroupJoin } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)
const groupName = computed(() => group.value?.name || t('group.defaultName'))

// 群主 / 管理员判定统一从 core 读（IndexedDB 的群角色字段 + GROUP_META 同步）。
// 老群由 core 按规格迁移：群主 = 首位成员，管理员 = 空。
const roles = ref<GroupRoles | null>(null)
const rolesLoaded = ref(false)
async function loadRoles() {
  try { roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null }
  catch { roles.value = null }
  finally { rolesLoaded.value = true }
}
const isOwner = computed(() => !!roles.value?.isOwner)

// 扫码入群待审批：1040 落到 core 的 kv，这里只做展示与批准/拒绝（1041）。
const pending = ref<PendingGroupJoin[]>([])
const deciding = ref('')
async function loadPending() {
  if (!isOwner.value) { pending.value = []; return }
  try { pending.value = await listPendingGroupJoins(gid.value) } catch { pending.value = [] }
}
function pendingName(p: PendingGroupJoin): string {
  const c = store.contactList.find(x => x.pubkey === p.from)
  return c?.remark || c?.profile?.displayName || p.name || p.from.slice(0, 8)
}
async function decide(p: PendingGroupJoin, approve: boolean) {
  if (deciding.value) return
  deciding.value = p.from
  try {
    await decideGroupJoin(gid.value, p.from, approve)
    await store.refresh()
    await loadRoles()
    await loadPending()
  } catch { /* 失败保留在列表里，允许重试 */ }
  finally { deciding.value = '' }
}

watch(gid, () => { void loadRoles().then(loadPending) })

function back() { router.push(`/group/${gid.value}/info`) }
function go(path: string) { router.push(`/group/${gid.value}/${path}`) }

onMounted(async () => {
  await store.refresh()
  await loadRoles()
  await loadPending()
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.manage.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <template v-if="isOwner">
        <div class="nc-cellgrp">
          <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('notice/edit')">
            <span class="nc-cell__label">{{ t('group.notice') }}</span>
            <span class="nc-cell__value">{{ t('common.edit') }}<NcIcon name="chevron-right" :size="14" /></span>
          </div>
          <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('name')">
            <span class="nc-cell__label">{{ t('group.name.short') }}</span>
            <span class="nc-cell__value">{{ groupName }}<NcIcon name="chevron-right" :size="14" /></span>
          </div>
          <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('invite')">
            <span class="nc-cell__label">{{ t('group.invite') }}</span>
            <span class="nc-cell__value">{{ t('group.manage.ownerOnlyApproval') }}<NcIcon name="chevron-right" :size="14" /></span>
          </div>
          <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('members')">
            <span class="nc-cell__label">{{ t('group.members.manage') }}</span>
            <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
          </div>
        </div>

        <div class="nc-section-label">入群申请</div>
        <div v-if="pending.length" class="nc-cellgrp">
          <div v-for="p in pending" :key="p.from" class="nc-cell g-apply">
            <span class="nc-cell__label g-apply__name">{{ pendingName(p) }}</span>
            <span class="nc-cell__value">申请加入</span>
            <button class="g-apply__btn" :disabled="!!deciding" @click="decide(p, true)">批准</button>
            <button class="g-apply__btn g-apply__btn--no" :disabled="!!deciding" @click="decide(p, false)">拒绝</button>
          </div>
        </div>
        <p v-else class="nc-hint g-pending-empty">暂无待审批的入群申请</p>

        <div class="nc-section-label">危险操作</div>
        <div class="nc-cellgrp">
          <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('transfer')">
            <span class="nc-cell__label">{{ t('group.transferOwner') }}</span>
            <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
          </div>
          <div class="nc-cell nc-cell--danger nc-u-cursor" role="button" tabindex="0" @click="go('dismiss')">
            <span class="nc-cell__label">{{ t('group.dissolve') }}</span>
          </div>
        </div>
      </template>

      <NcEmptyState
        v-else-if="rolesLoaded"
        :title="t('group.manage.ownerOnlyTitle')"
        :description="t('group.manage.ownerOnlyDesc')"
        :action-label="t('group.manage.backToChat')"
        icon="shield"
        @action="router.push(`/group/${gid}`)"
      />
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }
.g-apply { gap: 8px; }
.g-apply__name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.g-apply__btn { border: 0; background: transparent; color: var(--primary); font-size: calc(14px * var(--font-scale)); font-weight: 600; cursor: pointer; font-family: inherit; min-height: 32px; }
.g-apply__btn--no { color: var(--danger); }
.g-apply__btn:disabled { opacity: .5; }
.g-pending-empty { margin: 0 2px 16px; }
.g-more { margin-left: auto; }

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
</style>
