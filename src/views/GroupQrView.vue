<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 群二维码（画布 #dt-pc-group-qr，01 篇 S90）
// 画布口径：标题「群二维码」+ 纯白码卡 + 说明「扫二维码入群，需群主或管理员确认」。
// 码区永远深色前景 + 白色底（core/qr.ts 的口径），暗色模式也不跟着变浅。
// 群码有有效期，屏内写明 7 天，并给「换一张码」。
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { makeQr } from '../core/qr'
import { createGroupInvite } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)
const groupName = computed(() => group.value?.name || t('group.defaultName'))

const qr = ref('')
const busy = ref(false)
const error = ref('')

// 群码 7 天有效：码里只有群 id / 邀请 token / 过期时间 / 审批人公钥，
// 不塞部署域名，也不含群钥。扫码端解析后走 1040 申请。
async function refresh() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const invite = await createGroupInvite(gid.value)
    qr.value = await makeQr(invite.code, { width: 340, margin: 4 })
  } catch (e) {
    qr.value = ''
    error.value = e instanceof Error && e.message ? e.message : '生成群二维码失败'
  } finally {
    busy.value = false
  }
}

function back() { router.push(`/group/${gid.value}/info`) }

onMounted(async () => {
  await store.refresh()
  await refresh()
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.qrCode') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <div class="g-card">
        <div class="g-card__title">{{ groupName }}</div>
        <!-- 画布 .qr-card：纯白底、radius 12、padding 18，码区 170 起 -->
        <div class="g-qr">
          <img v-if="qr" :src="qr" :alt="t('group.qr.alt', { name: groupName })" />
          <div v-else class="g-qr__ph" aria-hidden="true">
            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/>
              <rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM19 14h2M14 19h3M19 17v4"/>
            </svg>
          </div>
        </div>
        <p class="g-card__lead">{{ t('group.qr.joinHint') }}</p>
        <p class="g-card__note">{{ t('group.qr.validity') }}</p>
        <p v-if="error" class="g-card__note g-error">{{ error }}</p>
      </div>

      <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" :disabled="busy" @click="refresh">
        {{ busy ? t('group.qr.generating') : t('group.qr.refresh') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }

/* 画布：白卡、居中、gap 14、padding 26 20 */
.g-card {
  display: flex; flex-direction: column; align-items: center; gap: 14px;
  padding: 26px 20px; background: var(--surface); border-radius: var(--radius-lg);
}
.g-card__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }

/* 画布 .qr-card：纯白底 + radius 12 + padding 18；二维码永远白底，不跟主题变 */
.g-qr {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 18px; background: var(--qr-bg); border-radius: 12px;
}
.g-qr img { display: block; width: 170px; height: 170px; }
.g-qr__ph { width: 170px; height: 170px; display: flex; align-items: center; justify-content: center; color: var(--qr-fg); }

.g-card__lead { margin: 0; font-size: calc(14px * var(--font-scale)); color: var(--text-secondary); text-align: center; }
.g-error { color: var(--danger); }
.g-card__note { margin: 0; font-size: var(--font-xs); color: var(--text-tertiary); text-align: center; }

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

.g-qr { padding: 24px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); }
</style>
