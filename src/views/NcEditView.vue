<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 我的NC号（原"设置NC号"页。老板 2026-12-12 定案：号码由密码学自算，不让用户填，
// 独一无二不能重号。core/nc-number.ts v2：号码 = 身份公钥指纹，10 位 Crockford base32。）
//
// 页面职责：展示自动生成的号 + 一键「公布」（把签名声明发到转话站，别人才能按号查到我）。
// 首次联网 store 也会自动公布一次（announceNCWhenConnected），这里给手动入口兜底。
// 结果态沿用画布 #nc-saved 的样式（勾 + 标题 + 说明 + 完成）。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const published = ref(false)
const busy = ref(false)
const error = ref('')
const toast = ref('')

const nc = computed(() => store.myNC || '')
// 译文含 <br />：按标记切段插值，禁 v-html
const resultParts = computed(() => t('nc.result.sub', { nc: nc.value }).split(/<br \/>/))

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

async function publish() {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await store.setNCNumber()
    published.value = true
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    error.value = msg.includes('转话站') || msg.includes('网络')
      ? t('nc.saveOffline')
      : (msg || t('nc.saveFail'))
  } finally { busy.value = false }
}

async function copy() {
  if (!nc.value) return
  try { await navigator.clipboard.writeText(nc.value); flash(t('me.nc.copied')) }
  catch { flash(t('common.copyFail')) }
}

function done() {
  // 画布指向 #my-profile；真实路由 /me/profile 已有组件，回资料页
  router.push('/me/profile')
}

onMounted(() => { published.value = false })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ published ? t('nc.result.title') : t('nc.v2.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll n-body">
      <!-- 结果态（画布 #nc-saved） -->
      <template v-if="published">
        <div class="n-result">
          <span class="n-result__ico"><NcIcon name="check" :size="36" /></span>
          <div class="n-result__title">{{ t('nc.v2.published') }}</div>
          <div class="n-result__sub">
            {{ resultParts[0] }}<br />{{ resultParts[1] }}
          </div>
        </div>
        <button class="nc-btn nc-btn--primary nc-btn--block" @click="done">{{ t('common.done') }}</button>
      </template>

      <!-- 展示态：号码自动生成，只读展示 + 公布按钮 -->
      <template v-else>
        <div class="n-ncshow" @click="copy" role="button" :aria-label="t('me.nc.copied')">
          <div class="n-ncshow__num">{{ nc || '—' }}</div>
          <div class="n-ncshow__hint">{{ t('nc.v2.tapCopy') }}</div>
        </div>
        <p class="n-desc">{{ t('nc.v2.auto') }}</p>
        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block n-save" :disabled="busy || !nc" @click="publish">
          {{ busy ? t('nc.v2.busy') : t('nc.v2.publish') }}
        </button>
      </template>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.n-body { padding: 16px; }

/* 号码展示卡：大号等宽字体 + 点击复制 */
.n-ncshow {
  text-align: center; padding: 28px 16px; margin-bottom: 12px;
  background: var(--surface); border: 1px solid var(--row-line); border-radius: 12px;
  cursor: pointer; user-select: all;
}
.n-ncshow__num {
  font-size: calc(30px * var(--font-scale)); font-weight: 700; letter-spacing: 3px;
  color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-all;
}
.n-ncshow__hint { margin-top: 10px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }

.n-desc { margin: 0 0 16px; font-size: calc(14px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }

.n-save { min-height: 48px; }

/* 结果态沿用画布 .result-big 口径 */
.n-result { text-align: center; padding: 46px 20px; }
.n-result__ico { width: 64px; height: 64px; margin: 0 auto 16px; display: block; color: var(--success); }
.n-result__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }
.n-result__sub { margin-top: 8px; font-size: calc(14px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }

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

.n-body { padding: 16px; }
.n-ncshow { text-align: left; padding: 18px 14px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
.n-ncshow__num { font-size: calc(28px * var(--font-scale)); font-weight: 600; letter-spacing: 0; color: var(--primary); }
.n-ncshow__hint { margin-top: 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.n-desc { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.n-result { padding: 48px 20px; }
.n-result__ico { display: flex; align-items: center; justify-content: center; width: 64px; height: 64px; margin: 0 auto 16px; border-radius: 999px; background: var(--primary); color: var(--on-primary); }
.n-result__title { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.n-result__sub { font-size: calc(14px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
</style>
