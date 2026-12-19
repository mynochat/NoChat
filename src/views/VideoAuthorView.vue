<script setup lang="ts">
// 视频号 · 作者主页（P2）：封面条 + 作者信息 + 视频/获赞统计 + 3×3 公开视频网格。
// 获赞只读本机 circle:likes（{q,from,ts,act}），按该作者视频 q 去重统计；没有粉丝数据就不展示。
import NcIcon from '../components/NcIcon.vue'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { fetchAuthorVideos, type CircleVideo } from '../core/circle-video'
import { isFollowing, toggleFollow } from '../core/video-follows'
import { getKV } from '../core/db'
import { useI18n } from '../i18n/composables/useI18n'

interface LikeRow { q?: unknown; from?: unknown; ts?: unknown; act?: unknown }

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const pub = computed(() => String(route.params.pub || ''))
const ncNo = computed(() => pub.value ? pub.value.slice(0, 8) : '--------')
const videos = ref<CircleVideo[]>([])
const following = ref(false)
const loading = ref(true)
const likeCount = ref(0)

const contact = computed(() => store.contactList.find(c => c.pubkey === pub.value))
const name = computed(() => (contact.value && (contact.value.remark || contact.value.profile?.displayName)) || (pub.value ? pub.value.slice(0, 8) : '作者'))
const avatar = computed(() => contact.value?.profile?.avatar || '')

/** 视频静帧：让浏览器只取元数据并定位到 0.1s，不自动播放。 */
function frameSrc(url: string): string {
  return url.includes('#') ? url : `${url}#t=0.1`
}

function fmtDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec || 0))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 作者视频获赞数：circle:likes 只读，按 (q, from) 留最新一条，再数 act=like。 */
async function loadLikes(): Promise<void> {
  const qs = new Set(videos.value.map(v => v.q))
  if (!qs.size) { likeCount.value = 0; return }
  try {
    const rows = await getKV<LikeRow[]>('circle:likes')
    if (!Array.isArray(rows)) { likeCount.value = 0; return }
    const latest = new Map<string, LikeRow>()
    for (const row of rows) {
      if (!row || typeof row.q !== 'string' || typeof row.from !== 'string' || !qs.has(row.q)) continue
      const key = `${row.q}|${row.from}`
      const prev = latest.get(key)
      if (!prev || (Number(row.ts) || 0) >= (Number(prev.ts) || 0)) latest.set(key, row)
    }
    likeCount.value = Array.from(latest.values()).filter(row => row.act === 'like').length
  } catch {
    likeCount.value = 0
  }
}

onMounted(async () => {
  try { await store.refresh() } catch { /* offline */ }
  try {
    following.value = await isFollowing(pub.value)
    videos.value = await fetchAuthorVideos(pub.value, { ttlMs: 3000 })
    await loadLikes()
  } finally {
    loading.value = false
  }
})

async function toggle(): Promise<void> {
  following.value = await toggleFollow(pub.value)
}

function openVideo(q: string): void {
  router.push('/v?q=' + q)
}
</script>

<template>
  <section class="nc-page nc-page--list">
    <div class="nc-page__body nc-page__scroll va-body">
      <div class="va-cover">
        <button class="va-back" :aria-label="t('aria.back')" @click="router.push('/v')">
          <NcIcon name="arrow-left" :size="22" />
        </button>
      </div>

      <div class="va-profile">
        <span class="va-avatar">
          <img v-if="avatar" :src="avatar" alt="" />
          <template v-else>{{ name.slice(0, 1) }}</template>
        </span>
        <div class="va-profile__meta">
          <div class="va-name">{{ name }}</div>
          <div class="va-nc">NC号 {{ ncNo }}</div>
        </div>
        <button class="va-follow" :class="{ 'is-on': following }" @click="toggle">
          {{ following ? t('video.follow.on') : t('video.follow.off') }}
        </button>
      </div>

      <div class="va-stats">
        <span class="va-stat"><b>{{ videos.length }}</b> 视频</span>
        <i class="va-stat__line" aria-hidden="true"></i>
        <span class="va-stat"><b>{{ likeCount }}</b> 获赞</span>
      </div>

      <div v-if="loading" class="va-empty">{{ t('common.loading') }}</div>
      <div v-else-if="!videos.length" class="va-empty">{{ t('video.feed.empty') }}</div>
      <div v-else class="va-grid">
        <button v-for="v in videos" :key="v.q" type="button" class="va-cell" @click="openVideo(v.q)">
          <span class="va-thumb">
            <video v-if="v.remoteUrl" :src="frameSrc(v.remoteUrl)" muted playsinline preload="metadata"></video>
            <span class="va-play" aria-hidden="true">
              <svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor"><path d="M0 0l10 6-10 6z"/></svg>
            </span>
            <span class="va-dur">{{ fmtDuration(v.durationSec) }}</span>
          </span>
          <span class="va-title">{{ v.caption || '公开视频' }}</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.va-body { padding: 0 0 24px; }

.va-cover {
  position: relative;
  height: 92px;
  padding-top: var(--safe-top);
  background: #1b1f27;
}
.va-back {
  position: absolute;
  left: 8px;
  top: calc(var(--safe-top) + 4px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #fff;
  cursor: pointer;
}

.va-profile { display: flex; align-items: flex-start; gap: 12px; padding: 0 16px 12px; }
.va-avatar {
  flex: none;
  width: 72px;
  height: 72px;
  margin-top: -34px;
  border: 3px solid var(--surface);
  border-radius: 14px;
  overflow: hidden;
  background: var(--surface-tint);
  color: var(--text-secondary);
  font-size: calc(26px * var(--font-scale));
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.va-avatar img { width: 100%; height: 100%; object-fit: cover; }
.va-profile__meta { flex: 1; min-width: 0; padding-top: 8px; }
.va-name { font-size: calc(18px * var(--font-scale)); font-weight: 600; line-height: 24px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.va-nc { margin-top: 3px; font-size: calc(12px * var(--font-scale)); line-height: 16px; color: var(--text-tertiary); }
.va-follow {
  flex: none;
  margin-top: 12px;
  min-width: 72px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--primary);
  border-radius: 6px;
  background: var(--primary);
  color: var(--on-primary);
  font-size: calc(13px * var(--font-scale));
  cursor: pointer;
}
.va-follow.is-on { background: var(--surface); color: var(--primary); }

.va-stats {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-top: 1px solid var(--row-line);
  border-bottom: 1px solid var(--row-line);
}
.va-stat { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.va-stat b { margin-right: 4px; font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--text); }
.va-stat__line { width: 1px; height: 12px; background: var(--row-line); }

.va-empty { padding: 56px 0; text-align: center; font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary); }

.va-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
  background: var(--row-line);
}
.va-cell {
  display: block;
  min-width: 0;
  padding: 0 0 6px;
  border: 0;
  background: var(--surface);
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.va-thumb {
  position: relative;
  display: block;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  background: #14161b;
}
.va-thumb video { display: block; width: 100%; height: 100%; object-fit: cover; }
.va-play {
  position: absolute;
  left: 6px;
  top: calc(var(--safe-top) + 4px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: rgba(11, 13, 16, 0.6);
  color: #fff;
}
.va-play svg { margin-left: 1px; }
.va-dur {
  position: absolute;
  right: 6px;
  top: calc(var(--safe-top) + 4px);
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(11, 13, 16, 0.65);
  color: #fff;
  font-size: calc(11px * var(--font-scale));
  line-height: 14px;
}
.va-title {
  display: block;
  margin: 5px 4px 0;
  font-size: calc(12px * var(--font-scale));
  line-height: 16px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
