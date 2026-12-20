<script setup lang="ts">
/**
 * 设置字体大小（微信式滑块预览页，老板 2026-12-12）
 *
 * 交互口径：
 * - 进入记下已保存档位；拖滑块实时预览（只写 --font-scale，不落盘）；
 * - 「完成」才落盘（core 键 + store 镜像同步）并返回；
 * - 「取消」回滚进入时的档位再返回。
 * 预览气泡全部走主题变量（--bubble-self/--bubble-other/--surface/--text-*），深浅色都成立。
 * router.ts 由 Lead 统一改，本页只假设 /settings/font 路由存在。
 */
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import { useAppStore } from '../stores/app'
import { applyFontScale, FONT_SCALE_ORDER, type FontScale } from '../core/font-size'

const { t } = useI18n()
const router = useRouter()
const app = useAppStore()

/** 7 档，下标 0–6 与滑块 min=0/max=6/step=1 一一对应 */
const levels = FONT_SCALE_ORDER
/** 进入时的已保存档位（取消回滚基准） */
const initial: FontScale = app.fontScale
const idx = ref(levels.indexOf(initial))
const level = ref<FontScale>(initial)

const levelName = computed(() => t(`settings.font.level.${level.value}`))

watch(idx, (n) => {
  const clamped = Math.min(Math.max(n, 0), levels.length - 1)
  const next = levels[clamped]
  level.value = next
  applyFontScale(next) // 实时预览，不落盘
})

function goBack(): void {
  const back = (window.history.state as { back?: string } | null)?.back
  if (back) router.back()
  else router.replace('/settings')
}

/** 完成：落盘 + 同步 store 镜像，返回 */
function done(): void {
  app.setFontScale(level.value)
  goBack()
}

/** 取消：回滚进入时的档位再返回 */
function cancel(): void {
  app.setFontScale(initial)
  goBack()
}

// 兜底：既没点「完成」也没点「取消」就离开（系统返回手势）——按已保存档位复位预览，
// 避免预览档位泄漏到别的页面；点过「完成/取消」时 app.fontScale 已同步，这里不会误触发。
onUnmounted(() => {
  if (app.fontScale !== level.value) applyFontScale(app.fontScale)
})
</script>

<template>
  <div class="nc-page nc-page--form fs-page">
    <header class="nc-header nc-header--center fs-header">
      <button class="fs-header-btn" type="button" @click="cancel">
        {{ t('settings.font.cancel') }}
      </button>
      <h1 class="nc-header__title">{{ t('settings.font.title') }}</h1>
      <button class="fs-header-btn fs-header-btn--done" type="button" @click="done">
        {{ t('settings.font.done') }}
      </button>
    </header>

    <!-- 顶部滑块：级别名 + 小A [轨道+7档刻度] 大A -->
    <div class="fs-toolbar">
      <div class="fs-slider">
        <span class="fs-level">{{ levelName }}</span>
        <span class="fs-a fs-a--small" aria-hidden="true">A</span>
        <div class="fs-track-wrap">
          <input
            v-model.number="idx"
            class="fs-range"
            type="range"
            min="0"
            max="6"
            step="1"
            :aria-label="t('settings.font.title')"
            :aria-valuetext="levelName"
          />
          <div class="fs-ticks" aria-hidden="true">
            <span
              v-for="n in levels.length"
              :key="n"
              class="fs-tick"
              :class="{ 'fs-tick--on': n - 1 <= idx }"
            />
          </div>
        </div>
        <span class="fs-a fs-a--big" aria-hidden="true">A</span>
      </div>
    </div>
    <!-- 预览区：自己的气泡 + NoChat 团队两条白气泡 -->
    <div class="fs-preview">
      <div class="fs-msg fs-msg--self">
        <div class="fs-bubble fs-bubble--self">{{ t('settings.font.preview') }}</div>
      </div>
      <div class="fs-msg">
        <span class="fs-avatar" aria-hidden="true">N</span>
        <div class="fs-msg__body">
          <div class="fs-msg__sender">{{ t('settings.font.teamName') }}</div>
          <div class="fs-bubble">{{ t('settings.font.team1') }}</div>
          <div class="fs-bubble">{{ t('settings.font.team2') }}</div>
        </div>
      </div>
    </div>

  </div>
</template>

<style scoped>
/* 骨架：头部固定、滑块置顶防误触、预览区弹性滚动 */
.fs-page {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.fs-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.fs-header .nc-header__title {
  flex: 1;
  margin: 0;
  text-align: center;
}

.fs-header-btn {
  flex: none;
  min-width: 44px;
  padding: 6px 4px;
  border: 0;
  background: none;
  color: var(--primary);
  font-size: var(--font-md);
  cursor: pointer;
}

.fs-header-btn--done {
  font-weight: 600;
}

/* 预览区 */
.fs-preview {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 16px 8px;
}

.fs-msg {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 16px;
}

.fs-msg--self {
  justify-content: flex-end;
}

.fs-avatar {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--radius);
  background: var(--primary);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--font-md);
  font-weight: 600;
}

.fs-msg__body {
  min-width: 0;
  max-width: 72%;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.fs-msg__sender {
  font-size: var(--font-xs);
  color: var(--text-tertiary);
  padding-left: 2px;
}

.fs-bubble {
  max-width: 100%;
  padding: 10px 14px;
  border-radius: var(--radius);
  background: var(--bubble-other);
  color: var(--text);
  line-height: 1.55;
  word-break: break-word;
}

.fs-bubble--self {
  background: var(--bubble-self);
  color: #fff;
}

/* 顶部滑块：位于页眉下方、预览区上方，远离手机底部手势区 */
.fs-toolbar {
  flex: none;
  padding: 10px 16px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.fs-slider {
  display: flex;
  align-items: center;
  gap: 10px;
}

.fs-level {
  flex: none;
  min-width: 2.5em;
  font-size: var(--font-md);
  color: var(--text-secondary);
}

.fs-a {
  flex: none;
  color: var(--text-tertiary);
  font-weight: 600;
  line-height: 1;
}

.fs-a--small {
  font-size: var(--font-md);
}

.fs-a--big {
  font-size: var(--font-2xl);
}

.fs-track-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 32px;
  display: flex;
  align-items: center;
}

.fs-range {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 4px;
  margin: 0;
  border: 0;
  border-radius: 8px;
  background: var(--border);
  outline: none;
  cursor: pointer;
}

.fs-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  border: 1px solid var(--border);
  cursor: pointer;
}

.fs-range::-moz-range-thumb {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  border: 1px solid var(--border);
  cursor: pointer;
}

.fs-range:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

/* 7 档刻度：覆盖在轨道上，两端缩进对准拇指中心，不挡手势 */
.fs-ticks {
  position: absolute;
  left: 11px;
  right: 11px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  justify-content: space-between;
  pointer-events: none;
}

.fs-tick {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--text-tertiary);
  opacity: 0.4;
}

.fs-tick--on {
  background: var(--primary);
  opacity: 1;
}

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

.fs-header { min-height: 48px; }
.fs-header-btn { color: var(--primary); font-size: calc(15px * var(--font-scale)); }
.fs-bubble { max-width: 100%; padding: 10px 14px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); color: var(--text); line-height: 1.55; }
.fs-bubble--self { background: var(--bg-subtle); border-color: var(--border); color: var(--text); }
.fs-avatar { border-radius: 8px; }
.fs-toolbar { border-bottom: 1px solid var(--row-line); }
</style>
