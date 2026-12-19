<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 群公告（画布 #group-notice，01 篇 S27）
// 画布口径：navbar「群公告」+ 右侧「编辑」（--brand-deep、15 号）；白卡正文 padding 14、
// 14 号、行高 1.8；底部整宽实心「修改群公告」→ 编辑页。
// 普通成员只读：不显示「编辑」和「修改群公告」，只看到公告正文。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getGroupRoles } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)
const announcement = computed(() => (group.value?.announcement || '').trim())

const roles = ref<{ isOwner: boolean } | null>(null)
const isOwner = computed(() => !!roles.value?.isOwner)
async function loadRoles() {
  try { roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null } catch { roles.value = null }
}

function back() { router.push(`/group/${gid.value}/info`) }
function edit() { router.push(`/group/${gid.value}/notice/edit`) }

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
      <span class="nc-header__title">{{ t('group.notice') }}</span>
      <button v-if="isOwner" class="g-edit" @click="edit">{{ t('common.edit') }}</button>
      <span v-else class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <div class="nc-section-label">群公告</div>
      <!-- 画布 cellgrp padding:14px;font-size: calc(14px * var(--font-scale));line-height:1.8 -->
      <div v-if="announcement" class="nc-cellgrp g-notice">
        <p class="g-notice__text">{{ announcement }}</p>
      </div>
      <NcEmptyState
        v-else
        :title="t('group.notice.empty')"
        :description="t('group.notice.emptyDesc')"
        :action-label="isOwner ? t('group.notice.writeFirst') : ''"
        icon="inbox"
        @action="edit"
      />

      <button v-if="isOwner" class="nc-btn nc-btn--primary nc-btn--block g-btn" @click="edit">{{ t('group.notice.modify') }}</button>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布 navbar .act：右侧文字、--brand-deep、15 号 */
.g-edit {
  margin-left: auto; border: 0; background: transparent; padding: 0;
  font-size: calc(15px * var(--font-scale)); color: var(--primary-strong); cursor: pointer; font-family: inherit;
}

/* 画布 cellgrp 正文：padding 14、14 号、行高 1.8 */
.g-notice { padding: 14px; }
.g-notice__text {
  margin: 0; font-size: calc(14px * var(--font-scale)); line-height: 1.8;
  color: var(--text); white-space: pre-wrap; word-break: break-word;
}

/* 画布 .btn-solid：整宽、radius 10、padding 14、16-600 */
.g-btn { margin-top: 16px; }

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
.g-notice { padding: 16px; }
.g-notice__text { font-size: calc(15px * var(--font-scale)); line-height: 1.7; color: var(--text); }
</style>

