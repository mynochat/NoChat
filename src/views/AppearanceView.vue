<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 外观设置 · 二级页（老板反馈问题12/14：外观三选项进二级页，不能在「我」一级铺一大块）。
// 字体大小已迁往独立滑块页 /settings/font（老板 2026-12-12：微信式 7 档实时预览），
// 本页只留主题三选，点击即生效、纯本地。
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getThemePref, setThemePref, type ThemePref } from '../core/theme'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t } = useI18n()
const themePref = ref<ThemePref>('system')

const themeOptions: { value: ThemePref; label: string }[] = [
  { value: 'system', label: t('settings.theme.system') },
  { value: 'light', label: t('settings.theme.light') },
  { value: 'dark', label: t('settings.theme.dark') }
]

function chooseTheme(v: ThemePref) { setThemePref(v); themePref.value = v }

onMounted(() => {
  themePref.value = getThemePref()
})
</script>

<template>
  <section class="nc-page">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('aria.appearance') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4 a-body">
      <!-- 主题三档：设计稿为整宽堆叠选择，选中态走强调色 -->
      <div class="nc-section-label">{{ t('appearance.theme') }}</div>
      <div class="a-choice-list">
        <button v-for="o in themeOptions" :key="o.value"
          class="nc-choice" :class="{ 'nc-choice--on': themePref === o.value }"
          @click="chooseTheme(o.value)">{{ o.label }}</button>
      </div>
      <div class="nc-section-label">字体</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/font')">
          <span>字体大小</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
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
.a-choice-list { display: flex; flex-direction: column; }
</style>
