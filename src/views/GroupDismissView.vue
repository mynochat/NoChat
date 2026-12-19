<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 解散群聊（画布 #group-dismiss-confirm，01 篇 S99）
// 画布口径：背景是群管理页的两行（群名称 / 群成员 N 人），上面压遮罩 + 确认框：
// 正文「解散群聊？」+「解散后 N 位成员都会被移出，聊天记录与群文件不可恢复」；
// 「取消」→ 群管理，「解散」红字 → 消息列表。人数取实时值。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { dismissGroup } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)
const groupName = computed(() => group.value?.name || t('group.defaultName'))
const memberCount = computed(() => group.value?.members.length || 0)

const busy = ref(false)
const error = ref('')

function cancel() { router.push(`/group/${gid.value}/manage`) }

async function dismiss() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    // 只有群主能解散：1042 广播 + 本机删群/消息；普通成员退群仍走 leaveGroup。
    await dismissGroup(gid.value)
    await store.refresh()
    router.replace('/messages')
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : t('group.dismiss.fail')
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
      <button class="nc-icon-btn" aria-label="返回" @click="cancel">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.manage.title') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <!-- 背景按画布保留群管理的两行，让用户看清自己要解散的是哪个群 -->
    <div class="nc-page__body nc-page__scroll g-body">
      <div class="nc-cellgrp">
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('group.name.short') }}</span>
          <span class="nc-cell__value">{{ groupName }}</span>
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('group.members') }}</span>
          <span class="nc-cell__value">{{ t('group.dismiss.memberCount', { count: memberCount }) }}</span>
        </div>
      </div>
      <p v-if="error" class="nc-hint g-error">{{ error }}</p>
    </div>

    <div class="nc-overlay nc-overlay--center" @click.self="cancel">
      <div class="g-confirm">
        <div class="g-confirm__body">
          <b>{{ t('group.dismiss.confirmTitle') }}</b>
          {{ t('group.dismiss.confirmDesc', { count: memberCount }) }}
        </div>
        <div class="g-confirm__btns">
          <button @click="cancel">{{ t('common.cancel') }}</button>
          <button class="g-confirm__danger" :disabled="busy" @click="dismiss">{{ t('group.dismiss.confirm') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }
.g-error { margin: 0 2px; color: var(--danger); }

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

.nc-sheet__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-btn--danger-solid { border-radius: 8px; min-height: 46px; }
</style>
