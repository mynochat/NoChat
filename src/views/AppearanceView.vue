<script setup lang="ts">
// 外观设置 · 二级页（老板反馈问题12/14：字体号设置 + 外观三选项都要进二级页，
// 不能在「我」一级铺一大块）。主题三档 + 字体号三档，点击即生效、纯本地。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getThemePref, setThemePref, type ThemePref } from '../core/theme'
import { getFontScalePref, setFontScalePref, type FontScale } from '../core/font-size'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t } = useI18n()
const themePref = ref<ThemePref>('system')
const fontScale = ref<FontScale>('normal')

const themeOptions: { value: ThemePref; label: string }[] = [
  { value: 'system', label: t('welcome.theme.system') },
  { value: 'light', label: t('settings.theme.light') },
  { value: 'dark', label: t('settings.theme.dark') }
]
const fontOptions: { value: FontScale; label: string }[] = [
  { value: 'small', label: '小' },
  { value: 'normal', label: '标准' },
  { value: 'large', label: '大' }
]
const themeLabel = computed(() => themeOptions.find(o => o.value === themePref.value)?.label || '')
const fontLabel = computed(() => fontOptions.find(o => o.value === fontScale.value)?.label || '')

function chooseTheme(v: ThemePref) { setThemePref(v); themePref.value = v }
function chooseFont(v: FontScale) { setFontScalePref(v); fontScale.value = v }

onMounted(() => {
  themePref.value = getThemePref()
  fontScale.value = getFontScalePref()
})
</script>

<template>
  <section class="nc-page">
    <header class="nc-header">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="nc-header__title">外观</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <!-- 主题三档 -->
      <div class="nc-card">
        <div class="nc-u-title-primary nc-u-mb-3">主题</div>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">当前：{{ themeLabel }}</p>
        <div class="nc-theme-picker">
          <button v-for="o in themeOptions" :key="o.value"
            class="nc-theme-picker__btn" :class="{ 'nc-theme-picker__btn--on': themePref === o.value }"
            @click="chooseTheme(o.value)">{{ o.label }}</button>
        </div>
      </div>

      <!-- 字体号三档 -->
      <div class="nc-card nc-u-mt-4">
        <div class="nc-u-title-primary nc-u-mb-3">字体大小</div>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">当前：{{ fontLabel }}</p>
        <div class="nc-theme-picker">
          <button v-for="o in fontOptions" :key="o.value"
            class="nc-theme-picker__btn" :class="{ 'nc-theme-picker__btn--on': fontScale === o.value }"
            @click="chooseFont(o.value)">{{ o.label }}</button>
        </div>
        <p class="nc-hint nc-u-hint-flush nc-u-mt-3">字号影响全应用文字，选择后立即生效。</p>
      </div>
    </div>
  </section>
</template>
