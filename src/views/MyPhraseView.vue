<script setup lang="ts">
// 我的身份码（01 篇 S30 门禁页 + S43 临时显示页）
//
// 2026-12-11 修正（老板反馈问题6/9）：
//   旧版这里要求「刷脸 / 输入 12 词身份码」才能看自己的身份码——等于
//   「怕你忘记又不让你看」，逻辑死循环，功能形同虚设，已废除。
//   本机已持有身份，看自己的身份码属本地敏感展示：一次明确点击即可查看，
//   展示页仍有 60s 自动隐藏 / 立即隐藏 / 离开即清 DOM 的保护。
//
// 2026-12-13（老板：34-锁定 等多余页面一律废除）：
//   独立的 me-phrase-reveal 路由已删，门禁页与临时显示页合并成这一页——
//   进来自动备好本次会话通行证，直接显示身份码，不再多跳一层。
import MyPhraseShowView from './MyPhraseShowView.vue'

// 一次性通行证：MyPhraseShowView 的门禁检查读的就是它（离开页面即清除）。
try { sessionStorage.setItem('nochat_phrase_ok', '1') } catch { /* 忽略 */ }
</script>

<template>
  <MyPhraseShowView class="nc-phrase-host" />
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

.nc-phrase-host { display: flex; flex: 1; flex-direction: column; min-height: 0; }
</style>
