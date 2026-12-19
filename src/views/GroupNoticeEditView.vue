<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
// 编辑群公告（画布 #group-notice-edit，01 篇 S28）
// 画布口径：navbar「编辑群公告」+ 右侧「保存」；白底 textarea（min-height 180、radius 11、
// 描边 --border、padding 14、14 号、行高 1.8、不可拉伸）；底部一行提示。
// 空公告保存要二次确认；core 侧 setGroupAnnouncement 截断 300 字，这里按 300 提示而不是 500。
// W5 权限守卫：core updateGroupMeta 仅群主/管理员可改；进页先读 getGroupRoles 真实角色，
// 无权者不渲染可提交表单，直接显示无权限空态并返回；保存失败区分无权限与网络失败。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getGroupRoles, type GroupRoles } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)

const LIMIT = 300
const text = ref('')
const busy = ref(false)
const error = ref('')
const confirmEmpty = ref(false)

// 真实角色（core 唯一读入口）；无权访问时 denied=true 直接走无权限空态。
const roles = ref<GroupRoles | null>(null)
const rolesLoaded = ref(false)
const denied = ref(false)
const canEdit = computed(() => !denied.value && !!roles.value && (roles.value.isOwner || roles.value.isAdmin))
function isPermissionError(e: unknown) {
  const m = e instanceof Error ? e.message : String(e ?? '')
  return /群主或管理员|权限|你不在这个群里|群不存在/.test(m)
}

async function guardRole() {
  try {
    roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null
    if (!canEdit.value) denied.value = true
  } catch {
    // 群不存在/读角色失败：按无权限拦截，绝不放出可提交表单
    roles.value = null
    denied.value = true
  } finally {
    rolesLoaded.value = true
  }
}

const left = computed(() => LIMIT - text.value.length)
const canSave = computed(() => !busy.value && canEdit.value && text.value.length <= LIMIT)

function back() { router.push(`/group/${gid.value}/notice`) }

async function save() {
  if (busy.value) return
  if (!canEdit.value) { denied.value = true; return }
  if (!text.value.trim()) { confirmEmpty.value = true; return }
  await commit()
}

async function commit() {
  if (!canEdit.value) { denied.value = true; return }
  confirmEmpty.value = false
  error.value = ''
  busy.value = true
  try {
    await store.setGroupAnnouncement(gid.value, text.value.slice(0, LIMIT))
    back()
  } catch (e) {
    // 无权限（core 抛「只有群主或管理员可以修改群信息」等）走拦截态；其余才是网络/未知失败
    if (isPermissionError(e)) {
      denied.value = true
    } else {
      error.value = t('group.noticeEdit.fail')
    }
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await store.refresh()
  await guardRole()
  text.value = group.value?.announcement || ''
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.noticeEdit.title') }}</span>
      <button v-if="canEdit" class="g-save" :disabled="!canSave" @click="save">{{ busy ? t('common.saving') : t('common.save') }}</button>
      <span v-else class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <template v-if="canEdit">
        <textarea
          v-model="text"
          class="g-textarea"
          :maxlength="LIMIT"
          :placeholder="t('group.noticeEdit.placeholder')"
        />

        <div class="g-meta">
          <span class="nc-hint g-hint">{{ t('group.noticeEdit.hint', { n: LIMIT }) }}</span>
          <span class="g-count" :class="{ 'g-count--warn': left <= 20 }">{{ t('group.noticeEdit.left', { n: left }) }}</span>
        </div>

        <p v-if="error" class="nc-hint g-error">{{ error }}</p>
      </template>

      <NcEmptyState
        v-else-if="rolesLoaded && denied"
        :title="t('group.manage.ownerOnlyTitle')"
        :description="t('group.manage.ownerOnlyDesc')"
        :action-label="t('group.manage.backToChat')"
        icon="shield"
        @action="router.push(`/group/${gid}`)"
      />
    </div>

    <div v-if="confirmEmpty && canEdit" class="nc-overlay nc-overlay--center" @click.self="confirmEmpty = false">
      <div class="g-confirm">
        <div class="g-confirm__body">
          <b>{{ t('group.noticeEdit.clearConfirmTitle') }}</b>
          {{ t('group.noticeEdit.clearConfirmDesc') }}
        </div>
        <div class="g-confirm__btns">
          <button @click="confirmEmpty = false">{{ t('common.cancel') }}</button>
          <button class="g-confirm__danger" @click="commit">{{ t('group.noticeEdit.clear') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布 navbar .act：右侧文字、--brand-deep、15 号 */
.g-save {
  margin-left: auto; border: 0; background: transparent; padding: 0;
  font-size: calc(15px * var(--font-scale)); color: var(--primary-strong); cursor: pointer; font-family: inherit;
}
.g-save:disabled { color: var(--text-tertiary); cursor: default; }

/* 画布 textarea：宽 100%、min-height 180、白底、1px --border、radius 11、
   padding 14、14 号、行高 1.8、resize none */
.g-textarea {
  display: block; width: 100%; min-height: 180px; padding: 14px;
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
  font-size: calc(14px * var(--font-scale)); line-height: 1.8; color: var(--text);
  font-family: inherit; resize: none; outline: none;
}
.g-textarea::placeholder { color: var(--text-tertiary); }
.g-textarea:focus { border-color: var(--primary); }

.g-meta { display: flex; align-items: flex-start; gap: 10px; margin-top: 10px; }
.g-hint { flex: 1; min-width: 0; margin: 0; }
.g-count { flex: 0 0 auto; font-size: var(--font-xs); color: var(--text-tertiary); }
.g-count--warn { color: var(--danger); }
.g-error { margin: 10px 0 0; color: var(--danger); }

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

.g-body { padding: 16px; }
.nc-textarea { min-height: 140px; border-radius: 8px; }
</style>
