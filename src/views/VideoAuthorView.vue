<script setup lang="ts">
// 视频号 · 作者主页：NoChat 视频号标识 + 作品/喜欢双 Tab + 本机收藏口径（D3）。
// 粉丝等端侧算不出的数字显示「—」，不伪造；本地作品先回显，远端公开作品随后并入。
import NcIcon from '../components/NcIcon.vue'
import VideoPlayerFull from '../components/VideoPlayerFull.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { fetchAuthorVideos, getLocalVideoBlob, readLocalVideos, type CircleVideo } from '../core/circle-video'
import { isFollowing, toggleFollow } from '../core/video-follows'
import { listVideoFavorites, toggleVideoFavorite } from '../core/video-favorites'
import { getKV } from '../core/db'
import { loadVideoCover } from '../core/video-publish'
import { useI18n } from '../i18n/composables/useI18n'

interface LikeRow { q?: unknown; from?: unknown; ts?: unknown; act?: unknown }
type AuthorTab = 'works' | 'likes'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const pub = computed(() => String(route.params.pub || ''))
const ncNo = computed(() => pub.value ? pub.value.slice(0, 8) : '--------')
const tab = ref<AuthorTab>(route.query.tab === 'likes' ? 'likes' : 'works')
const videos = ref<CircleVideo[]>([])
const favorites = ref<string[]>([])
const following = ref(false)
const loading = ref(true)
const likeCount = ref(0)
const covers = ref<Record<string, string>>({})
const playerQ = ref('')
const toast = ref('')

const contact = computed(() => store.contactList.find(c => c.pubkey === pub.value))
const profile = computed(() => contact.value?.profile)
const name = computed(() => (contact.value && (contact.value.remark || profile.value?.displayName)) || (pub.value ? pub.value.slice(0, 8) : '作者'))
const avatar = computed(() => profile.value?.avatar || '')
const bio = computed(() => profile.value?.bio || '')
const likes = computed(() => favorites.value.map(q => videos.value.find(v => v.q === q)).filter((v): v is CircleVideo => !!v))
const shown = computed(() => tab.value === 'likes' ? likes.value : videos.value)
const localUrls = new Map<string, string>()
let toastTimer: ReturnType<typeof setTimeout> | null = null
const playerVideo = computed(() => videos.value.find(v => v.q === playerQ.value) || null)

function flash(msg: string) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2400)
}
function frameSrc(url: string): string { return url.includes('#') ? url : `${url}#t=0.1` }
function fmtDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec || 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
function srcOf(v: CircleVideo): string { return v.localUrl || v.remoteUrl || '' }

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
  } catch { likeCount.value = 0 }
}

async function loadCovers(): Promise<void> {
  for (const v of shown.value) {
    if (covers.value[v.q]) continue
    try {
      const hit = await loadVideoCover(v.q)
      if (hit) covers.value = { ...covers.value, [v.q]: hit }
    } catch { /* 封面失败保留深色块 */ }
  }
}

async function load(): Promise<void> {
  loading.value = true
  try {
    favorites.value = await listVideoFavorites()
    following.value = await isFollowing(pub.value)
    let local: CircleVideo[] = []
    try { local = (await readLocalVideos()).filter(v => v.author === pub.value) } catch { local = [] }
    for (const v of local) {
      if (v.localUrl) continue
      try {
        const blob = await getLocalVideoBlob(v.q)
        if (blob && typeof URL.createObjectURL === 'function') {
          const url = URL.createObjectURL(blob)
          localUrls.set(v.q, url)
          v.localUrl = url
        }
      } catch { /* 本地 blob 读失败时退回远端 */ }
    }
    let remote: CircleVideo[] = []
    try { remote = await fetchAuthorVideos(pub.value, { ttlMs: 3000 }) } catch { remote = [] }
    const merged = new Map<string, CircleVideo>()
    for (const v of remote) merged.set(v.q, v)
    for (const v of local) merged.set(v.q, v)
    videos.value = Array.from(merged.values()).sort((a, b) => b.createdAt - a.createdAt)
    await loadLikes()
    await loadCovers()
  } finally { loading.value = false }
}

async function toggle(): Promise<void> {
  const prev = following.value
  following.value = !prev
  try { following.value = await toggleFollow(pub.value) } catch { following.value = prev; flash('操作失败，请重试') }
}

async function toggleFav(v: CircleVideo): Promise<void> {
  const prev = [...favorites.value]
  favorites.value = favorites.value.includes(v.q) ? favorites.value.filter(q => q !== v.q) : [v.q, ...favorites.value]
  try {
    const on = await toggleVideoFavorite(v.q)
    favorites.value = await listVideoFavorites()
    flash(on ? '已收藏' : '已取消收藏')
  } catch { favorites.value = prev; flash(t('common.retry')) }
}

function openVideo(q: string): void { playerQ.value = q }
function closePlayer(): void { playerQ.value = '' }
function likeFromPlayer(): void { if (playerVideo.value) void toggleFav(playerVideo.value) }

watch(() => String(route.query.tab || ''), value => { tab.value = value === 'likes' ? 'likes' : 'works' })
watch(tab, () => { void loadCovers() })
onMounted(load)
onBeforeUnmount(() => {
  if (toastTimer) clearTimeout(toastTimer)
  for (const url of localUrls.values()) { try { URL.revokeObjectURL(url) } catch { /* 已释放 */ } }
  localUrls.clear()
})
</script>

<template>
  <section class="nc-page nc-page--list va-root">
    <div class="nc-page__body nc-page__scroll va-body">
      <div class="va-cover">
        <div class="va-cover__art" aria-hidden="true">
          <NcIcon name="image" :size="56" />
        </div>
        <button class="va-back" aria-label="返回" @click="router.push('/v')"><NcIcon name="arrow-left" :size="22" /></button>
      </div>

      <div class="va-profile">
        <span class="va-avatar">
          <img v-if="avatar" :src="avatar" alt="" />
          <template v-else>{{ name.slice(0, 1) }}</template>
        </span>
        <div class="va-profile__meta">
          <div class="va-name">{{ name }}</div>
          <div class="va-badge">NoChat 视频号 · npub{{ ncNo }}…</div>
          <p v-if="bio" class="va-bio">{{ bio }}</p>
        </div>
        <button class="va-follow" :class="{ 'is-on': following }" @click="toggle">
          {{ following ? t('video.follow.on') : t('video.follow.off') }}
        </button>
      </div>

      <div class="va-stats">
        <span class="va-stat"><b>{{ videos.length }}</b>作品</span>
        <span class="va-stat"><b>—</b>粉丝</span>
        <span class="va-stat"><b>{{ likeCount }}</b>获赞</span>
      </div>

      <nav class="va-tabs" aria-label="作品与喜欢">
        <button type="button" :class="{ 'is-on': tab === 'works' }" @click="tab = 'works'">作品</button>
        <button type="button" :class="{ 'is-on': tab === 'likes' }" @click="tab = 'likes'">喜欢</button>
      </nav>

      <div v-if="loading" class="va-empty">{{ t('common.loading') }}</div>
      <div v-else-if="!shown.length" class="va-empty">
        {{ tab === 'likes' ? '还没有喜欢的视频' : t('video.author.empty') }}
      </div>
      <div v-else class="va-grid">
        <button v-for="(v, i) in shown" :key="v.q" type="button" class="va-cell" @click="openVideo(v.q)">
          <span class="va-thumb">
            <img v-if="covers[v.q]" :src="covers[v.q]" alt="" />
            <video v-else-if="srcOf(v)" :src="frameSrc(srcOf(v))" muted playsinline preload="metadata"></video>
            <span v-if="tab === 'works' && i === 0" class="va-flag">置顶</span>
            <span v-if="tab === 'likes'" class="va-heart" :aria-label="favorites.includes(v.q) ? '已收藏' : '收藏'" @click.stop="toggleFav(v)">
              <NcIcon name="heart" :size="14" />
            </span>
            <span class="va-play" aria-hidden="true"><NcIcon name="play" :size="14" /></span>
            <span class="va-dur">{{ fmtDuration(v.durationSec) }}</span>
          </span>
          <span class="va-title">{{ v.caption || '公开视频' }}</span>
        </button>
      </div>
    </div>

    <VideoPlayerFull
      v-if="playerVideo" :src="srcOf(playerVideo)" :duration-sec="playerVideo.durationSec"
      :caption="playerVideo.caption" :liked="favorites.includes(playerVideo.q)"
      @close="closePlayer" @like="likeFromPlayer"
    />
    <div v-if="toast" class="va-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.va-root { background: var(--bg); }
.va-cover { position: relative; height: 190px; overflow: hidden; background: #2A2F36; }
.va-cover__art { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.va-cover::after { content: ''; position: absolute; inset: 0 0 auto 0; height: 92px; background: rgba(0,0,0,.32); }
.va-back { position: absolute; z-index: 1; left: 6px; top: calc(var(--safe-top) + 6px); width: 38px; height: 38px; border: 0; background: transparent; color: #fff; display: inline-flex; align-items: center; justify-content: center; }
.va-profile { display: flex; align-items: flex-start; gap: 12px; padding: 0 16px 12px; }
.va-avatar { flex: none; width: 80px; height: 80px; margin-top: -40px; border: 3px solid var(--surface); border-radius: 16px; overflow: hidden; background: var(--surface-tint); color: var(--text-secondary); font-size: calc(27px * var(--font-scale)); display: inline-flex; align-items: center; justify-content: center; }
.va-avatar img { width: 100%; height: 100%; object-fit: cover; }
.va-profile__meta { flex: 1; min-width: 0; padding-top: 8px; }
.va-name { font-size: calc(20px * var(--font-scale)); font-weight: 700; line-height: 28px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.va-badge { margin-top: 4px; font-size: calc(11px * var(--font-scale)); line-height: 16px; color: var(--text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.va-bio { margin: 6px 0 0; color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); line-height: 1.5; }
.va-follow { flex: none; margin-top: 12px; min-width: 66px; height: 32px; padding: 0 14px; border: 1px solid var(--primary); border-radius: 16px; background: var(--primary); color: var(--on-primary); font-size: calc(13px * var(--font-scale)); font-weight: 600; }
.va-follow.is-on { background: var(--surface-tint); border-color: var(--border); color: var(--text-secondary); }
.va-stats { display: flex; gap: 28px; padding: 12px 16px; border-top: 0; border-bottom: 1px solid var(--row-line); }
.va-stat { display: inline-flex; align-items: baseline; gap: 4px; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); }
.va-stat b { color: var(--text); font-size: calc(17px * var(--font-scale)); font-weight: 700; }
.va-tabs { display: flex; border-bottom: 1px solid var(--row-line); background: var(--surface); }
.va-tabs button { flex: 1; min-height: 44px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-tertiary); font-size: calc(14px * var(--font-scale)); }
.va-tabs button.is-on { border-bottom-color: var(--primary); color: var(--text); font-weight: 600; }
.va-empty { padding: 56px 0; text-align: center; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale)); }
.va-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2px; background: var(--row-line); }
.va-cell { display: block; min-width: 0; padding: 0 0 6px; border: 0; background: var(--surface); color: inherit; text-align: left; }
.va-thumb { position: relative; display: block; aspect-ratio: 3 / 4; overflow: hidden; background: #14161b; }
.va-thumb img, .va-thumb video { display: block; width: 100%; height: 100%; object-fit: cover; }
.va-flag { position: absolute; left: 4px; top: 4px; padding: 1px 5px; border-radius: 3px; background: rgba(0,0,0,.62); color: #fff; font-size: 10px; }
.va-heart { position: absolute; right: 4px; top: 4px; display: inline-flex; color: #ff3b5c; }
.va-play { position: absolute; left: 6px; bottom: 6px; display: inline-flex; color: #fff; }
.va-dur { position: absolute; right: 6px; bottom: 6px; padding: 1px 4px; border-radius: 3px; background: rgba(11,13,16,.65); color: #fff; font-size: calc(11px * var(--font-scale)); line-height: 14px; }
.va-title { display: block; margin: 5px 4px 0; font-size: calc(12px * var(--font-scale)); line-height: 16px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.va-toast { position: fixed; left: 50%; bottom: calc(90px + var(--safe-bottom)); z-index: 90; transform: translateX(-50%); padding: 8px 14px; border-radius: var(--radius-xs); background: var(--toast-bg); color: var(--toast-ink); font-size: calc(13px * var(--font-scale)); }
@media (min-width: 768px) { .va-cover { height: 180px; } .va-grid { grid-template-columns: repeat(4, 1fr); } }
.va-cover__art { position: absolute; inset: 0; display: grid; place-items: center; color: rgba(255,255,255,.22); background: linear-gradient(160deg, #2A2F36 0%, #3C434D 100%); }
</style>