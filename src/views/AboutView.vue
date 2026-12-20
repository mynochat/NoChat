<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 关于 NoChat（画布 #about-nc，01 篇 S92）
//
// 画布三行：版本 / 端到端加密（密钥只在本机）/ 开源许可（MIT）。
// 01 篇 S92 要求这一屏再补两件真事：**检查更新** 与 **开源地址**（地址可点复制）。
// 所以下面在画布三行之后多一组「检查更新 + 开源地址」，不放任何宣传语。
//
// 版本号单一来源：import { VERSION } from '../core/update'，绝不在模板里写死 v0.4.0
// （01 篇 §5.2「禁止写死两份」）。
import { installUrl } from '../core/config'
import { makeQr } from '../core/qr'
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t, locale } = useI18n()

const toast = ref('')

const REPO_URL = 'https://github.com/mynochat/NoChat'
/** 品牌页（欢迎页）地址：别人扫码/点开就能看到安装引导。 */
const brandUrl = installUrl()
const brandQr = ref('')
const copiedUrl = ref(false)

async function copyBrandUrl() {
  try {
    await navigator.clipboard.writeText(brandUrl)
    copiedUrl.value = true
    setTimeout(() => { copiedUrl.value = false }, 2200)
    flash(t('about.repo.copied'))
  } catch {
    flash(t('about.repo.copyFailed'))
  }
}

/** 把 NoChat 分享给好友：优先系统分享，不支持/取消则回落复制链接。 */
async function shareBrand() {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: 'NoChat', url: brandUrl })
      return
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
    }
  }
  await copyBrandUrl()
}

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

async function copyRepo() {
  try {
    await navigator.clipboard.writeText(REPO_URL)
    flash(t('about.repo.copied'))
  } catch {
    flash(t('about.repo.copyFailed'))
  }
}

// 2026-12-14 老板手机实测：以前这里 window.open 外部浏览器，那边是另一份存储、没有身份，
// 点「新版本」后直接落到「创建身份」，看着像身份丢了。
// 流程与 MeView 的升级卡片共用同一份实现，一律在本 App 内完成。

onMounted(() => {
  void makeQr(brandUrl, { width: 220, margin: 4 }).then(q => { brandQr.value = q }).catch(() => { /* 生成失败不展示 */ })
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('common.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('settings.about') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll a-body">
      <div class="nc-cellgrp">
        <div class="nc-cell">
          <NcIcon class="nc-cell__ico" name="file" :size="20" />
          <span class="nc-cell__label">{{ t('about.version') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell">
          <NcIcon class="nc-cell__ico" name="shield-check" :size="20" />
          <span class="nc-cell__label">{{ t('about.e2ee') }}</span>
          <span class="nc-cell__value">{{ t('about.e2ee.desc') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell">
          <NcIcon class="nc-cell__ico" name="file" :size="20" />
          <span class="nc-cell__label">{{ t('about.license') }}</span>
          <span class="nc-cell__value">MIT</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="copyRepo">
          <NcIcon class="nc-cell__ico" name="copy" :size="20" />
          <span class="nc-cell__label">{{ t('about.repo') }}</span>
          <span class="nc-cell__value">{{ t('about.repo.copyHint') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 2026-12-19：公布品牌页（欢迎页）地址与二维码，手机 PWA 也能直接看到/复制/打开 -->
      <div class="a-brand">
        <div v-if="brandQr" class="a-brand__qr"><img :src="brandQr" :alt="brandUrl" /></div>
        <div class="a-brand__meta">
          <div class="a-brand__label">{{ t('about.share') }}</div>
          <div class="a-brand__url">{{ brandUrl }}</div>
          <div class="a-brand__acts">
            <button class="nc-btn nc-btn--secondary nc-btn--sm" @click="copyBrandUrl">{{ copiedUrl ? t('about.repo.copied') : t('common.copy') }}</button>
            <button class="nc-btn nc-btn--primary nc-btn--sm" @click="shareBrand">{{ t('about.share') }}</button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.a-body { padding: 16px; }

.a-note { margin: 0 0 var(--space-2); word-break: break-all; }

.a-dl { margin-top: var(--space-3); }

.a-upgrade { margin-top: var(--space-3); }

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

.a-body { padding: 16px; }
.a-note { color: var(--primary); font-weight: 600; }
/* 品牌页地址卡：左二维码 + 右地址/按钮 */
.a-brand { display: flex; gap: 14px; align-items: center; margin-top: 16px; padding: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
.a-brand__qr { flex: none; width: 108px; height: 108px; padding: 4px; border-radius: 8px; background: #fff; }
.a-brand__qr img { width: 100%; height: 100%; display: block; }
.a-brand__meta { min-width: 0; flex: 1; }
.a-brand__label { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); }
.a-brand__url { margin-top: 4px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); word-break: break-all; line-height: 1.5; }
.a-brand__acts { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.a-brand__acts .nc-btn { min-height: 34px; padding: 0 12px; font-size: calc(13px * var(--font-scale)); text-decoration: none; display: inline-flex; align-items: center; }
</style>
