<script setup lang="ts">
// 视频卡：没有 poster 就是深色纯色块（不带渐变），中央播放钮 + 右下时长 + 单行标题。
import { computed } from 'vue'
import NcIcon from './NcIcon.vue'

const props = withDefaults(defineProps<{
  caption?: string
  durationSec?: number
  poster?: string
  favorited?: boolean
}>(), { caption: '', durationSec: 0, poster: '', favorited: false })

const emit = defineEmits<{
  (e: 'open'): void
  (e: 'like'): void
  (e: 'comment'): void
  (e: 'favorite'): void
  (e: 'share'): void
}>()

const mmss = computed(() => {
  const sec = Math.max(0, Math.round(props.durationSec || 0))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')
})
</script>

<template>
  <article class="pvc">
    <button class="pvc-cover" aria-label="播放视频" @click="emit('open')">
      <img v-if="poster" class="pvc-cover__img" :src="poster" alt="" />
      <span v-else class="pvc-cover__dark"></span>
      <span class="pvc-play" aria-hidden="true">
        <NcIcon name="play" :size="30" />
      </span>
      <span class="pvc-dur">{{ mmss }}</span>
    </button>

    <h3 class="pvc-title">{{ caption || '短视频' }}</h3>

    <div class="pvc-acts">
      <button class="pvc-act" @click="emit('like')">
        <NcIcon name="heart" :size="18" />
        <span>点赞</span>
      </button>
      <button class="pvc-act" @click="emit('comment')">
        <NcIcon name="message-square" :size="18" />
        <span>评论</span>
      </button>
      <button class="pvc-act" :class="{ 'is-on': favorited }" @click="emit('favorite')">
        <NcIcon name="star" :size="18" />
        <span>藏</span>
      </button>
      <button class="pvc-act" @click="emit('share')">
        <NcIcon name="share" :size="18" />
        <span>转发</span>
      </button>
    </div>
  </article>
</template>

<style scoped>
.pvc { border: 1px solid var(--row-line); border-radius: var(--radius-md); overflow: hidden; background: var(--surface); }
.pvc-cover {
  position: relative; display: block; width: 100%; height: 200px;
  padding: 0; border: 0; background: #23262b; cursor: pointer;
}
.pvc-cover__dark { position: absolute; inset: 0; background: #23262b; }
.pvc-cover__img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.pvc-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 56px; height: 56px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(255, 255, 255, .92);
}
.pvc-play svg { width: 30px; height: 30px; margin-left: 2px; }
.pvc-dur {
  position: absolute; right: 8px; bottom: 8px;
  padding: 2px 6px; border-radius: var(--radius-pill);
  background: rgba(0, 0, 0, .62); color: #fff;
  font-size: calc(12px * var(--font-scale)); font-variant-numeric: tabular-nums;
}
.pvc-title {
  margin: 0; padding: 10px 12px 0;
  font-size: calc(15px * var(--font-scale)); font-weight: 500; line-height: 1.5; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pvc-acts { display: flex; align-items: center; padding: 0 4px 2px; }
.pvc-act {
  flex: 1; min-height: 40px; padding: 0 8px;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  border: 0; background: transparent; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale));
}
.pvc-act.is-on { color: #FFC53D; }
.pvc-act svg { width: 18px; height: 18px; }
</style>
