<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 设置 · 语言（画布 #settings-language，01 篇 S91 / 07 篇 §2.4）
//
// 语言行由 i18n 引擎的 SUPPORTED_LOCALES 驱动：新增一门语言只需在
// src/i18n/{types,index,locales} 注册，这里自动列出，不再硬编码三行。
// 选中即生效、即返回：setLocale 是即时的（不刷页、不动身份/数据），随后 push('/settings')。
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import { SUPPORTED_LOCALES } from '../i18n/index'
import type { Locale, MessageKey } from '../i18n/types'

const router = useRouter()
const { t, locale, setLocale } = useI18n()

interface Row {
  key: Locale
  label: string
  value: Locale
}

/** locale → 语言名 key（源语言两行沿用画布既有 key，其余与 locale 同名） */
const LABEL_KEYS: Record<Locale, MessageKey> = {
  'zh-CN': 'settings.language.zhCN',
  'zh-TW': 'settings.language.zhTW',
  en: 'settings.language.en',
  ja: 'settings.language.ja',
  ko: 'settings.language.ko',
  fr: 'settings.language.fr',
  es: 'settings.language.es',
  de: 'settings.language.de',
  ru: 'settings.language.ru',
  pt: 'settings.language.pt',
}

const rows = computed<Row[]>(() =>
  SUPPORTED_LOCALES.map((key) => ({ key, label: t(LABEL_KEYS[key]), value: key })),
)

const current = computed(() => locale.value)

function pick(row: Row) {
  if (row.value !== current.value) setLocale(row.value)
  router.push('/settings')
}
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('settings.language') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll l-body">
      <div class="nc-cellgrp">
        <div v-for="row in rows" :key="row.key" class="nc-cell"
          role="button" tabindex="0" @click="pick(row)">
          <span class="nc-cell__label">{{ row.label }}</span>
          <!-- 画布：只有当前语言有勾，其余右侧留空 -->
          <span v-if="current === row.value" class="l-check" :aria-label="t('aria.currentLocale')" role="img">
            <NcIcon name="check" :size="18" />
          </span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.l-body { padding: 16px; }

/* 画布：当前语言的勾走 --brand-deep（这里用同族的 --primary-deep） */
.l-check { display: inline-flex; align-items: center; color: var(--primary-deep); flex: none; }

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

.l-body { padding: 16px; }
.l-check { color: var(--primary); }
</style>
