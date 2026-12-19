<script setup lang="ts">
// 发现页（微信式入口列表）：圈子 / 视频号 / 遇见 —— 纯入口列表，不再把标题图标群和宣传 banner 堆进 feed 里（#1044）。
import NcIcon from '../components/NcIcon.vue'
import { useRouter } from 'vue-router'

// #1073：平板/PC 列表列里复用本组件时传 headless（壳已有「发现」标题，不重复画 header）
withDefaults(defineProps<{ headless?: boolean }>(), { headless: false })
const router = useRouter()
const entries = [
  { key: 'circles', path: '/circle/feed', label: '圈子', desc: '好友动态与视频', tone: 'blue' },
  { key: 'video', path: '/v', label: '视频号', desc: '只看视频，上下滑着看', tone: 'orange' },
  { key: 'scan', path: '/add-friend/scan', label: '扫一扫', desc: '扫码加好友', tone: 'teal' },
  { key: 'meet', path: '/meet', label: '遇见', desc: '附近与同好', tone: 'green' },
] as const

function go(path: string) { if (router.currentRoute.value.path !== path) router.push(path) }
</script>

<template>
  <section class="nc-page nc-page--list discover">
    <header v-if="!headless" class="nc-header discover__head">
      <span class="nc-header__title">发现</span>
    </header>
    <div class="discover__body">
      <div class="discover__group" role="list">
        <button v-for="e in entries" :key="e.key" type="button" class="discover-row" role="listitem" :aria-label="e.label" @click="go(e.path)">
          <span class="discover-row__ic" :class="'discover-row__ic--' + e.tone" aria-hidden="true">
            <template v-if="e.key === 'circles'">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-4.6 3.6 3 2.6-2.2L20 17"/></svg>
            </template>
            <template v-else-if="e.key === 'video'">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3V9Z" fill="currentColor" stroke="none"/></svg>
            </template>
            <template v-else-if="e.key === 'scan'">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/></svg>
            </template>
            <template v-else>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="m15.4 8.6-2 4.8-4.8 2 2-4.8 4.8-2Z"/></svg>
            </template>
          </span>
          <span class="discover-row__copy">
            <span class="discover-row__label">{{ e.label }}</span>
            <span class="discover-row__desc">{{ e.desc }}</span>
          </span>
          <NcIcon name="chevron-right" :size="16" class="discover-row__chev" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.discover { height: 100%; display: flex; flex-direction: column; background: var(--bg, #f7f7f9); }
.discover__head { flex: none; }
.discover__body { flex: 1; overflow-y: auto; padding: 8px 0 24px; }
.discover__group { max-width: 560px; margin: 0 auto; background: var(--surface, #fff); border-top: 1px solid var(--row-line, #ececf0); border-bottom: 1px solid var(--row-line, #ececf0); }
.discover-row {
  display: flex; align-items: center; gap: 12px; width: 100%; min-height: 58px;
  padding: 9px 14px; border: 0; border-bottom: 1px solid var(--row-line, #ececf0);
  background: var(--surface, #fff); color: var(--text, #111318); text-align: left; cursor: pointer;
  font-family: inherit; -webkit-tap-highlight-color: transparent;
}
.discover-row:last-child { border-bottom: 0; }
.discover-row:active { background: var(--surface-tint, #f5f6f8); }
.discover-row__ic { flex: none; width: 34px; height: 34px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; color: #fff; }
.discover-row__ic--blue { background: linear-gradient(145deg, #4f8cff, #2f6fed); }
.discover-row__ic--orange { background: linear-gradient(145deg, #ffb04d, #f08a1c); }
.discover-row__ic--green { background: linear-gradient(145deg, #3fd0a3, #16a37b); }
.discover-row__ic--teal { background: linear-gradient(145deg, #35c3d6, #159bb5); }
.discover-row__copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.discover-row__label { font-size: calc(16px * var(--font-scale)); font-weight: 600; line-height: 1.3; }
.discover-row__desc { font-size: calc(12px * var(--font-scale)); line-height: 1.4; color: var(--text-tertiary, #9a9fa7); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.discover-row__chev { flex: none; color: var(--text-tertiary, #b0b5bd); }
</style>