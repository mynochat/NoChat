<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
// 我在本群的昵称（画布 #group-nickname-edit，01 篇 S96）
// 画布口径：navbar「我在本群的昵称」；两行 nc-input——「当前：阿肯」+ 占位「输入群昵称」；
// 底部整宽实心「保存」→ 群聊信息。
// 只改本群显示名，不动好友备注和全局昵称；core 还没有这个字段，先存本机。
// W5 权限守卫：core setGroupNick 口径为「本人且必须是本群成员」（不限群主/管理员）；进页读
// getGroupRoles 真实角色 + 本群成员名单，非成员不渲染可提交表单，显示无权限空态；失败区分无权限与其它。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getGroupNick, getGroupRoles, setGroupNick, type GroupRoles } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)

// 群昵称真源：core/group.ts 的 Member.groupNick（IndexedDB），不再写 localStorage。

const LIMIT = 20
const current = ref('')
const nick = ref('')
const busy = ref(false)
const error = ref('')

// 真实角色 + 本群成员名单：core setGroupNick 仅要求「是群成员本人」，普通成员也可改自己的群昵称。
const roles = ref<GroupRoles | null>(null)
const rolesLoaded = ref(false)
const denied = ref(false)
const isMember = computed(() => {
  const g = group.value
  const me = store.myPub
  if (!g || !me) return false
  const members = (g.members || []) as Array<{ pubkey?: string }>
  return members.some(m => m.pubkey === me) || (!!roles.value && (roles.value.isOwner || roles.value.isAdmin))
})
const canEdit = computed(() => !denied.value && isMember.value)
function isPermissionError(e: unknown) {
  const m = e instanceof Error ? e.message : String(e ?? '')
  return /你不在这个群里|群主或管理员|权限|群不存在|没有身份/.test(m)
}

async function guardRole() {
  try {
    roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null
    if (!isMember.value) denied.value = true
  } catch {
    roles.value = null
    denied.value = true
  } finally {
    rolesLoaded.value = true
  }
}

const trimmed = computed(() => nick.value.trim())
const canSave = computed(() => !busy.value && canEdit.value && trimmed.value.length > 0 && trimmed.value.length <= LIMIT)
const display = computed(() => current.value || t('common.unset'))

function back() { router.push(`/group/${gid.value}/info`) }

async function save() {
  if (busy.value) return
  if (!canEdit.value) { denied.value = true; return }
  if (!trimmed.value) { error.value = t('group.nicknameEdit.empty'); return }
  if (trimmed.value.length > LIMIT) { error.value = t('group.nicknameEdit.max', { n: LIMIT }); return }
  error.value = ''
  busy.value = true
  try {
    await setGroupNick(gid.value, trimmed.value)
    back()
  } catch (e) {
    // core「你不在这个群里」等无权限走拦截态；其余（广播/写库失败）按普通失败提示
    if (isPermissionError(e)) {
      denied.value = true
      error.value = ''
    } else {
      error.value = t('group.nicknameEdit.fail')
    }
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await store.refresh()
  await guardRole()
  try { current.value = await getGroupNick(gid.value, store.myPub) } catch { current.value = '' }
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.myNickname') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <template v-if="canEdit">
        <div class="g-input g-input--filled">{{ t('group.nameEdit.current', { name: display }) }}</div>
        <input
          v-model="nick"
          class="g-input"
          :maxlength="LIMIT"
          :placeholder="t('group.nicknameEdit.placeholder')"
          @keyup.enter="save"
        />

        <p v-if="error" class="nc-hint g-error">{{ error }}</p>
        <p v-else class="nc-hint g-hint">{{ t('group.nicknameEdit.hint') }}</p>

        <button class="nc-btn nc-btn--primary nc-btn--block g-btn" :disabled="!canSave" @click="save">
          {{ busy ? t('common.saving') : t('common.save') }}
        </button>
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
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布 .nc-input：高 46、radius 9、描边 --row-line、padding 0 14、15 号、下间距 12 */
.g-input {
  display: flex; align-items: center; width: 100%; height: 46px;
  padding: 0 14px; margin-bottom: 12px;
  background: var(--surface); border: 1px solid var(--row-line);
  border-radius: 12px; font-size: calc(15px * var(--font-scale)); color: var(--text-tertiary);
  font-family: inherit; outline: none;
}
.g-input::placeholder { color: var(--text-tertiary); }
.g-input:focus { border-color: var(--primary); }
/* 画布 .nc-input.filled { color:var(--text) } */
.g-input--filled { color: var(--text); }

.g-hint { margin: 0 2px 16px; }
.g-error { margin: 0 2px 16px; color: var(--danger); }

/* 画布 .btn-solid：整宽、radius 10、padding 14、16-600 */
.g-btn { min-height: 50px; }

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
.g-btn { min-height: 46px; }
</style>
