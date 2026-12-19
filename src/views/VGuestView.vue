<script setup lang="ts">
// 视频号 · 游客只读页：无身份也能看单条公开视频。
// 红线：不写 KV、不创建身份/联系人/关注；只经 fetchAuthorVideos 只读 relay 并验签。
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { fetchAuthorVideos, type CircleVideo } from '../core/circle-video'

const route = useRoute()
const pub = computed(() => String(route.params.pub || ''))
const q = computed(() => String(route.params.q || ''))
const loading = ref(true)
const video = ref<CircleVideo | null>(null)
const playing = ref(false)
const videoEl = ref<HTMLVideoElement | null>(null)

const src = computed(() => video.value?.remoteUrl || video.value?.localUrl || '')
const caption = computed(() => video.value?.caption || '')
const authorNo = computed(() => (pub.value ? pub.value.slice(0, 8) : '--------'))
const authorInitial = computed(() => (authorNo.value === '--------' ? 'N' : authorNo.value.slice(0, 1).toUpperCase()))

function onPlay(): void { playing.value = true }
function onPause(): void { playing.value = false }

function togglePlay(): void {
  const el = videoEl.value
  if (!el) return
  if (el.paused) void el.play().catch(() => { /* 用户手势/格式不支持 */ })
  else el.pause()
}

async function load(): Promise<void> {
  loading.value = true
  playing.value = false
  video.value = null
  try {
    if (!pub.value || !q.value) return
    const list = await fetchAuthorVideos(pub.value, { ttlMs: 3000 })
    video.value = list.find(v => v.q === q.value) || null
  } catch {
    video.value = null
  } finally {
    loading.value = false
  }
}

watch([pub, q], () => { void load() }, { immediate: true })
</script>

<template>
  <main class="vg-page">
    <div class="vg-bar">游客浏览 · 只能看公开视频</div>

    <div class="vg-main">
      <div v-if="loading" class="vg-state">加载中…</div>
      <div v-else-if="!video" class="vg-state vg-state--miss">
        <p class="vg-miss__title">这条视频已不可看</p>
        <p class="vg-miss__sub">可能已被作者删除，或已经过期。</p>
      </div>
      <template v-else>
        <div class="vg-media" @click="togglePlay">
          <video
            ref="videoEl"
            :src="src"
            playsinline
            preload="metadata"
            @play="onPlay"
            @pause="onPause"
            @ended="onPause"
          ></video>
          <button v-if="!playing" type="button" class="vg-play" aria-label="播放" @click.stop="togglePlay">
            <svg width="18" height="20" viewBox="0 0 10 12" fill="currentColor"><path d="M0 0l10 6-10 6z"/></svg>
          </button>
        </div>

        <section class="vg-author">
          <span class="vg-avatar">{{ authorInitial }}</span>
          <div class="vg-author__meta">
            <div class="vg-author__name">NC {{ authorNo }}</div>
            <div class="vg-author__sub">作者</div>
          </div>
        </section>

        <p v-if="caption" class="vg-caption">{{ caption }}</p>
      </template>

      <div class="vg-cta">
        <RouterLink to="/" class="vg-cta__btn">打开 NoChat 看更多</RouterLink>
        <p class="vg-cta__hint">不用注册，本地就有身份</p>
      </div>
    </div>
  </main>
</template>

<style scoped>
.vg-page {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--surface);
  color: var(--text);
}

.vg-bar {
  position: sticky;
  top: 0;
  z-index: 12;
  padding: calc(var(--safe-top) + 8px) 16px 8px;
  border-bottom: 1px solid var(--row-line);
  background: var(--surface-tint);
  text-align: center;
  font-size: calc(12px * var(--font-scale));
  line-height: 17px;
  color: var(--text-secondary);
}

.vg-main {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 560px;
  flex: 1;
  min-height: 0;
  margin: 0 auto;
  padding: 16px 16px 28px;
  box-sizing: border-box;
}

.vg-state { padding: 80px 0; text-align: center; font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary); }
.vg-miss__title { margin: 0; font-size: calc(15px * var(--font-scale)); color: var(--text-secondary); }
.vg-miss__sub { margin: 8px 0 0; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }

.vg-media {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  border-radius: 8px;
  overflow: hidden;
  background: #0b0d10;
  cursor: pointer;
}
.vg-media video {
  display: block;
  width: 100%;
  max-height: 68vh;
  object-fit: contain;
  background: #0b0d10;
}
.vg-play {
  position: absolute;
  top: 50%;
  left: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  margin: -28px 0 0 -28px;
  padding-left: 4px;
  border: 1px solid rgba(255, 255, 255, 0.4);
  border-radius: 50%;
  background: rgba(11, 13, 16, 0.6);
  color: #fff;
  cursor: pointer;
}

.vg-author {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--row-line);
}
.vg-avatar {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  background: var(--surface-tint);
  color: var(--text-secondary);
  font-size: calc(16px * var(--font-scale));
  font-weight: 600;
}
.vg-author__name { font-size: calc(14px * var(--font-scale)); line-height: 19px; color: var(--text); }
.vg-author__sub { margin-top: 2px; font-size: calc(12px * var(--font-scale)); line-height: 16px; color: var(--text-tertiary); }

.vg-caption {
  margin: 12px 0 0;
  font-size: calc(15px * var(--font-scale));
  line-height: 1.7;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}

.vg-cta {
  margin-top: auto;
  padding-top: 28px;
  border-top: 1px solid var(--row-line);
  text-align: center;
}
.vg-cta__btn {
  display: block;
  height: 44px;
  border-radius: 8px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: calc(14px * var(--font-scale));
  font-weight: 600;
  line-height: 44px;
  text-decoration: none;
}
.vg-cta__hint { margin: 8px 0 0; font-size: calc(12px * var(--font-scale)); line-height: 17px; color: var(--text-tertiary); }
</style>
