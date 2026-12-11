<script setup lang="ts">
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
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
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
          <span v-if="current === row.value" class="l-check" :aria-label="t('aria.currentLocale')">✓</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.l-body { padding: 16px; }

/* 画布：当前语言的勾走 --brand-deep（这里用同族的 --primary-deep） */
.l-check { color: var(--primary-deep); font-size: 16px; font-weight: 600; flex: none; }
</style>
