<script setup lang="ts">
// 设置（画布 #settings，01 篇 S91）
//
// 画布口径：两组白卡。
//   第一组 = 消息通知（开关）/ 深色模式（开关）/ 语言（右侧当前语言 ›）
//   第二组 = 关于 NoChat（右侧 v 版本号 ›）/ 清除聊天记录（›）
// 文案铁律：写「NC号」不带空格；不出现「标为未读」「NoChat号」。
//
// 三处必须是真的、不是死按钮：
//   1. 消息通知 —— 走浏览器 Notification 权限，没有权限就引导，不假装已开；
//   2. 深色模式 —— core/theme.ts 里偏好是三态（system/light/dark），
//      画布这一屏是二态开关，所以「非 dark 一律视为关」，打开写 dark，关闭写 light；
//   3. 清除聊天记录 —— 跳真正的删数据页 /settings/clear-data（A-3 唯一删数据入口），
//      不在设置页就地删。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore, type FontScalePref } from '../stores/app'
import { getThemePref, setThemePref, watchSystemTheme } from '../core/theme'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'
import {
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()
const { autoTranslate, targetLang, setAutoTranslate, setTargetLang } = useTranslatePrefs()
const showLangPicker = ref(false)

const dark = ref(getThemePref() === 'dark')
const notifyOn = ref(typeof Notification !== 'undefined' && Notification.permission === 'granted')
const notifyBusy = ref(false)
const toast = ref('')
let stopSystemWatch: (() => void) | null = null

const localeLabel = computed(() =>
  t(locale.value === 'en' ? 'settings.language.en' : 'settings.language.zhCN'),
)

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

function syncNotifyState() {
  notifyOn.value = typeof Notification !== 'undefined' && Notification.permission === 'granted'
}

async function toggleNotify(e: Event) {
  const input = e.target as HTMLInputElement
  const want = input.checked
  if (!want) {
    // 浏览器不允许网页自己撤销权限：只能告诉用户去哪儿关，开关回弹到真实状态
    syncNotifyState()
    flash(t('settings.notify.disableHint'))
    return
  }
  if (typeof Notification === 'undefined') {
    syncNotifyState()
    flash(t('settings.notify.unsupported'))
    return
  }
  if (Notification.permission === 'denied') {
    syncNotifyState()
    flash(t('settings.notify.deniedHint'))
    return
  }
  if (Notification.permission === 'granted') { syncNotifyState(); return }
  notifyBusy.value = true
  try {
    const ok = await store.requestNotifyPermission()
    syncNotifyState()
    flash(ok ? t('settings.notify.on') : t('settings.notify.noPermission'))
  } catch {
    syncNotifyState()
    flash(t('settings.notify.permissionError'))
  } finally { notifyBusy.value = false }
}

function toggleDark(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  dark.value = on
  // 二态开关映射到三态偏好：关 = 浅色（跟随系统会让「关」看起来像开着）
  setThemePref(on ? 'dark' : 'light')
  flash(on ? t('settings.darkMode.on') : t('settings.darkMode.off'))
}

/** 消息翻译总开关：开启时若云端未同意，先做「数据出境」知情确认。 */
function toggleTranslate(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  if (on) {
    const consented = localStorage.getItem(CLOUD_CONSENT_KEY) === '1'
    if (!consented && !window.confirm(cloudConsentPrompt((k) => t(k)))) return
  }
  setAutoTranslate(on)
  flash(on ? t('settings.translate.on') : t('settings.translate.off'))
}

function chooseLang(l: Lang) { setTargetLang(l); showLangPicker.value = false }
const targetLangLabel = computed(() => targetLang.value)

// 字体大小：档位存 pinia + localStorage，比例写到 documentElement 的 --font-scale
const fontScales: { value: FontScalePref; label: string }[] = [
  { value: 'small', label: t('settings.fontSize.small') },
  { value: 'normal', label: t('settings.fontSize.normal') },
  { value: 'large', label: t('settings.fontSize.large') }
]
const fontScaleLabel = computed(() => fontScales.find(o => o.value === store.fontScale)?.label || t('settings.fontSize.normal'))
function chooseFontScale(v: FontScalePref) {
  store.setFontScale(v)
  flash(t('settings.fontSize.changed'))
}

// 开关显示的是「实际是不是深色」，所以跟随系统时也要跟着系统变
function syncDarkState() {
  const pref = getThemePref()
  const prefersDark = typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches
  dark.value = pref === 'dark' || (pref === 'system' && prefersDark)
}

onMounted(() => {
  syncNotifyState()
  syncDarkState()
  stopSystemWatch = watchSystemTheme()
  if (typeof matchMedia !== 'undefined') {
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', syncDarkState)
  }
})
onUnmounted(() => {
  stopSystemWatch?.()
  if (typeof matchMedia !== 'undefined') {
    matchMedia('(prefers-color-scheme: dark)').removeEventListener?.('change', syncDarkState)
  }
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
      </button>
      <span class="nc-header__title">{{ t('settings.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll s-body">
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('settings.notifications') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="notifyOn" :disabled="notifyBusy" @change="toggleNotify" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('settings.darkMode') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="dark" @change="toggleDark" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
          <span class="nc-cell__label">{{ t('settings.language') }}</span>
          <span class="nc-cell__value">{{ localeLabel }}</span>
          <svg class="nc-cell__chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('settings.fontSize') }}</span>
          <span class="nc-cell__value">{{ fontScaleLabel }}</span>
        </div>
        <div class="nc-theme-picker">
          <button v-for="o in fontScales" :key="o.value"
            class="nc-theme-picker__btn" :class="{ 'nc-theme-picker__btn--on': store.fontScale === o.value }"
            @click="chooseFontScale(o.value)">{{ o.label }}</button>
        </div>
      </div>

      <!-- 消息翻译：老板裁决——全局开关从聊天页迁到此处，聊天页只留长按单条翻译 -->
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">{{ t('chat.trans.title') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="autoTranslate" @change="toggleTranslate" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell__note">{{ t('chat.trans.autoDesc') }}</div>
        <div class="nc-cell" role="button" tabindex="0" @click="showLangPicker = !showLangPicker">
          <span class="nc-cell__label">{{ t('chat.trans.targetLang') }}</span>
          <span class="nc-cell__value">{{ targetLangLabel }}</span>
          <svg class="nc-cell__chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div v-if="showLangPicker" class="nc-lang-picker">
          <button v-for="l in SUPPORTED_LANGUAGES" :key="l" class="nc-lang-picker__item"
            :class="{ 'nc-lang-picker__item--on': targetLang === l }" @click="chooseLang(l)">{{ l }}</button>
        </div>
        <div class="nc-cell__note">{{ t('settings.translate.neverHint') }}</div>
      </div>

      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/about')">
          <span class="nc-cell__label">{{ t('settings.about') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <svg class="nc-cell__chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/clear-data')">
          <span class="nc-cell__label">{{ t('settings.clearHistory') }}</span>
          <svg class="nc-cell__chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.s-body { padding: 16px; }
.nc-cell__note {
  padding: 6px 16px 10px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.nc-lang-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 16px 12px;
}
.nc-lang-picker__item {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-secondary);
  border-radius: 16px;
  padding: 5px 12px;
  font-size: 13px;
  cursor: pointer;
}
.nc-lang-picker__item--on {
  border-color: var(--primary);
  background: var(--primary-soft);
  color: var(--primary);
}
</style>
