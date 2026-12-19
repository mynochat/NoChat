<script setup lang="ts">
// P1-06 视频号入口卡：圈子页顶部入口 + 本机视频缩略图（最多 3 个）。
// 本机没有视频时只显示入口卡；“我发的视频”整块不出现。
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { readLocalVideos, type CircleVideo } from '../core/circle-video'

const router = useRouter()
const mine = ref<CircleVideo[]>([])

onMounted(async () => {
  try {
    mine.value = (await readLocalVideos()).slice(0, 3)
  } catch {
    mine.value = []
  }
})

function goFeed(): void {
  router.push('/v')
}

function openMine(q: string): void {
  router.push('/v?q=' + encodeURIComponent(q))
}
</script>

<template>
  <section class="vec">
    <div class="vec-top">
      <button class="vec-main" type="button" @click="goFeed">
        <span class="vec-title">视频号</span>
        <span class="vec-sub">只看视频，上下滑着看</span>
      </button>
      <button class="vec-go" type="button" @click="goFeed">去看看</button>
    </div>

    <div v-if="mine.length" class="vec-mine">
      <div class="vec-mine__label">我发的视频</div>
      <div class="vec-grid">
        <button
          v-for="v in mine"
          :key="v.q"
          class="vec-thumb"
          type="button"
          aria-label="打开我的视频"
          @click="openMine(v.q)"
        >
          <video
            v-if="v.localUrl"
            class="vec-thumb__media"
            :src="v.localUrl"
            muted
            preload="metadata"
            playsinline
          ></video>
          <span v-else class="vec-thumb__dark"></span>
          <span v-if="!v.localUrl" class="vec-thumb__play" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M9 6.5v11a.6.6 0 0 0 .92.5l8.4-5.5a.6.6 0 0 0 0-1l-8.4-5.5A.6.6 0 0 0 9 6.5z"/></svg>
          </span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 白底卡片：1px 分隔线、零阴影零渐变、圆角 12 */
.vec {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: none;
}

.vec-top { display: flex; align-items: center; gap: 12px; padding: 14px; }

.vec-main {
  flex: 1; min-width: 0;
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
  padding: 0; border: 0; background: transparent; text-align: left;
  font: inherit; cursor: pointer;
}
.vec-title { font-size: calc(17px * var(--font-scale)); font-weight: 600; line-height: 1.3; color: var(--text); }
.vec-sub { font-size: calc(12px * var(--font-scale)); line-height: 1.4; color: var(--text-tertiary); }

.vec-go {
  flex: none; height: 30px; padding: 0 14px;
  border: 1px solid var(--primary); border-radius: var(--radius-pill);
  background: var(--primary); color: var(--on-primary);
  font-size: calc(13px * var(--font-scale)); font-weight: 500; line-height: 1; cursor: pointer;
}

.vec-mine { padding: 10px 14px 14px; border-top: 1px solid var(--row-line); }
.vec-mine__label { margin-bottom: 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }

.vec-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.vec-thumb {
  position: relative; display: block; width: 100%; aspect-ratio: 1 / 1;
  padding: 0; border: 0; border-radius: var(--radius-xs); overflow: hidden;
  background: #23262b; cursor: pointer;
}
.vec-thumb__media {
  position: absolute; inset: 0; width: 100%; height: 100%;
  display: block; object-fit: cover; background: #23262b; pointer-events: none;
}
.vec-thumb__dark { position: absolute; inset: 0; background: #23262b; }
.vec-thumb__play {
  position: absolute; right: 4px; bottom: 4px;
  width: 18px; height: 18px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(255, 255, 255, .2);
}
.vec-thumb__play svg { width: 10px; height: 10px; fill: #fff; margin-left: 1px; }
</style>