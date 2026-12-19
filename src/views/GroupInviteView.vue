<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
// 邀请朋友进群（画布 #group-invite，01 篇 S97）
// 画布口径：navbar「邀请朋友进群」；多选列表（勾选点在左，32px 圆角头像，名字在右）；
// 底部整宽实心「发送邀请」→ 群管理。已入群的人不出现在列表里。
// 入群要群主或管理员确认，所以按钮文案是「发送邀请」而不是「加入」。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)

const picked = ref<string[]>([])
const busy = ref(false)
const error = ref('')

// 已在群里的人不再出现（画布口径）
const candidates = computed(() => {
  const inGroup = new Set((group.value?.members || []).map(m => m.pubkey))
  return store.contactList.filter(c => !inGroup.has(c.pubkey))
})

const count = computed(() => picked.value.length)
const canSend = computed(() => !busy.value && count.value > 0)

function nameOf(pub: string): string {
  const c = store.contactList.find(x => x.pubkey === pub)
  return c?.remark || c?.profile?.displayName || t('common.unnamedFriend')
}
function avatarOf(pub: string): string {
  return store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}
function toggle(pub: string) {
  const i = picked.value.indexOf(pub)
  if (i >= 0) picked.value.splice(i, 1)
  else picked.value.push(pub)
}

function back() { router.push(`/group/${gid.value}/manage`) }

async function send() {
  if (!canSend.value) return
  error.value = ''
  busy.value = true
  try {
    for (const pub of picked.value) await store.invite(gid.value, pub)
    back()
  } catch {
    error.value = t('group.invite.fail')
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
      <span class="nc-header__title">{{ t('group.invite') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <div v-if="candidates.length" class="nc-cellgrp">
        <div
          v-for="c in candidates"
          :key="c.pubkey"
          class="nc-cell g-row"
          role="checkbox"
          :aria-checked="picked.includes(c.pubkey)"
          tabindex="0"
          @click="toggle(c.pubkey)"
          @keyup.enter="toggle(c.pubkey)"
        >
          <span class="g-dot" :class="{ 'g-dot--on': picked.includes(c.pubkey) }" />
          <span class="nc-avatar g-row__av">
            <img v-if="avatarOf(c.pubkey)" :src="avatarOf(c.pubkey)" :alt="nameOf(c.pubkey)" />
            <template v-else>{{ nameOf(c.pubkey).slice(0, 1) }}</template>
          </span>
          <span class="nc-cell__label">{{ nameOf(c.pubkey) }}</span>
        </div>
      </div>

      <NcEmptyState
        v-else
        :title="t('group.invite.empty')"
        :description="t('group.invite.emptyDesc')"
        :action-label="t('common.goContacts')"
        icon="user-plus"
        @action="router.push('/contacts')"
      />

      <p v-if="error" class="nc-hint g-error">{{ error }}</p>
      <p v-else class="nc-hint g-hint">{{ t('group.invite.hint') }}</p>

      <button class="nc-btn nc-btn--primary nc-btn--block g-btn" :disabled="!canSend" @click="send">
        {{ busy ? t('group.invite.sending') : count ? t('group.invite.sendCount', { count }) : t('group.invite.send') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布 .cell：padding 12 15、gap 12、min-height 50、15 号 */
.g-row { cursor: pointer; }
.g-row__av { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 8px; font-size: var(--font-sm); }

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
</style>
