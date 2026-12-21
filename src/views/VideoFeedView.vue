<script setup lang="ts">
// 视频号 · 全屏竖滑 feed（P1）：滚动吸附一条一屏，当前条自动播放、离开暂停。
// 交互：单击暂停/播放；300ms 内双击点赞（中央大爱心）；右侧栏关注/点赞/评论/分享。
import NcIcon from '../components/NcIcon.vue'
import ShareSheet from '../components/ShareSheet.vue'
import VideoCommentsSheet from '../components/VideoCommentsSheet.vue'
import VideoPickerSheet from '../components/VideoPickerSheet.vue'
import VideoTooLargeDialog from '../components/VideoTooLargeDialog.vue'
import VideoTrimSheet from '../components/VideoTrimSheet.vue'
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import {
  fetchPublicVideos, publishCircleVideo, readLocalVideos, getLocalVideoBlob,
  VIDEO_MAX_BYTES, type CircleVideo
} from '../core/circle-video'
import { captureVideoCover } from '../core/video-cover'
import { listFollows, toggleFollow } from '../core/video-follows'
import { setCircleLike, listPublicVideoComments } from '../core/circle'
import { getKV, setKV } from '../core/db'
import { sortVideoFeed, type VideoSortMode } from '../core/video-feed-sort'
import { buildVideoFeed, type VideoFeedTab } from '../core/video-feed-tabs'
import { listVideoFavorites, toggleVideoFavorite } from '../core/video-favorites'
import { unreadVideoInboxCount } from '../core/video-inbox'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const videos = ref<CircleVideo[]>([])
const loading = ref(true)
const tab = ref<VideoFeedTab>('recommend')
const sortMode = ref<VideoSortMode>('latest')
const follows = ref<string[]>([])
const favs = ref<Set<string>>(new Set())
const inboxUnread = ref(0)
const scroller = ref<HTMLElement | null>(null)
const current = ref(0)
const isPaused = ref(false)
const muted = ref(true)
const toast = ref('')

const likeStats = ref<Record<string, { count: number; liked: boolean }>>({})
const commentCounts = ref<Record<string, number>>({})
const progress = reactive(new Map<string, number>())
const burst = ref<{ q: string; key: number } | null>(null)

const shareOpen = ref(false)
const shareVideo = ref<CircleVideo | null>(null)
const commentsOpen = ref(false)
const commentQ = ref('')
const pickerVisible = ref(false)
const pickerMode = ref<'menu' | 'gallery'>('menu')
const tooLarge = ref<{ fileName: string; sizeBytes: number; blob: Blob } | null>(null)
const trimSource = ref<{ blob: Blob; durationSec: number; fileName: string } | null>(null)
const pendingPublish = ref<{ blob: Blob; durationSec: number } | null>(null)
const captionDraft = ref('')
const captionOpen = ref(false)
const publishing = ref(false)
const videoCovers = ref<Record<string, string>>({})

const itemEls = new Map<string, HTMLElement>()
const videoEls = new Map<string, HTMLVideoElement>()
const ratios = new Map<number, number>()
let observer: IntersectionObserver | null = null
let tapTimer: ReturnType<typeof setTimeout> | null = null
let burstTimer: ReturnType<typeof setTimeout> | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null
let lastTapAt = 0
let lastTapQ = ''
const localUrlCache = new Map<string, string>()
let loadSeq = 0

const shown = ref<CircleVideo[]>([])

function refreshShown() {
  const friends = store.contactList.map(c => c.pubkey).filter(Boolean)
  const entries = buildVideoFeed(videos.value, tab.value, { follows: follows.value, friends })
  let base = entries.map(e => e.video)
  if (tab.value === 'recommend') base = sortVideoFeed(base, sortMode.value, q => likeStats.value[q]?.count || 0)
  shown.value = base
}

function flash(msg: string) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2600)
}
function nameOf(pub: string): string {
  const c = store.contactList.find(x => x.pubkey === pub)
  return (c && (c.remark || c.profile?.displayName)) || pub.slice(0, 8)
}
function avatarOf(pub: string): string {
  return store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}
function fmt(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '')}万`
  return String(n)
}
function topicsOf(caption: string): string[] {
  return (caption.match(/#[^\s#]+/g) || []).slice(0, 4)
}
function plainCaption(caption: string): string {
  return caption.replace(/#[^\s#]+/g, '').replace(/\s+/g, ' ').trim()
}

// ---------- 数据 ----------
function localUrlFor(q: string, blob: Blob): string {
  const hit = localUrlCache.get(q)
  if (hit) return hit
  const url = URL.createObjectURL(blob)
  localUrlCache.set(q, url)
  return url
}

/** 本机已发布的公开视频优先回显：直接读本地 blob，不等转话站往返。 */
async function loadLocalPublicVideos(): Promise<CircleVideo[]> {
  let rows: CircleVideo[] = []
  try { rows = await readLocalVideos() } catch { rows = [] }
  const out: CircleVideo[] = []
  for (const v of rows) {
    if (v.visibility !== 'public') continue
    const entry: CircleVideo = { ...v, cachedFrom: 'self' }
    if (!entry.localUrl) {
      try {
        const blob = await getLocalVideoBlob(v.q)
        if (blob && blob.size > 0) entry.localUrl = localUrlFor(v.q, blob)
      } catch { /* 本地缓存读不出时退回远端 */ }
    }
    if (entry.localUrl || entry.remoteUrl) out.push(entry)
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

async function load() {
  const seq = ++loadSeq
  try { favs.value = new Set(await listVideoFavorites()) } catch { /* 本机收藏读失败不影响 feed */ }
  try { inboxUnread.value = await unreadVideoInboxCount() } catch { /* 同上 */ }
  loading.value = true
  let local: CircleVideo[] = []
  try {
    follows.value = await listFollows()
    try { const saved = await getKV<string>('video:feed-sort'); if (saved === 'hot' || saved === 'latest') sortMode.value = saved } catch { /* 默认最新 */ }
    local = await loadLocalPublicVideos()
  } catch { /* 本地状态失败不阻塞远端 */ }
  if (seq !== loadSeq) return
  if (local.length) {
    videos.value = local
    refreshShown()
    loading.value = false
    await nextTick()
    setupObserver()
    setCurrent(0)
    void loadVideoCovers(seq)
  }
  let remote: CircleVideo[] = []
  try {
    remote = await fetchPublicVideos({ ttlMs: 3000 })
  } catch { remote = [] }
  if (seq !== loadSeq) return
  // 本机优先：同一 q 已有本地副本时保留本地 object URL，不被远端结果覆盖。
  const merged = new Map<string, CircleVideo>()
  for (const v of local) merged.set(v.q, v)
  for (const v of remote) if (!merged.has(v.q)) merged.set(v.q, v)
  videos.value = Array.from(merged.values()).sort((a, b) => b.createdAt - a.createdAt)
  loading.value = false
  refreshShown()
  await Promise.all([loadLikeStats(), loadCommentCounts()])
  if (seq !== loadSeq) return
  if (sortMode.value === 'hot') refreshShown()
  await nextTick()
  setupObserver()
  await jumpToQuery()
  void loadVideoCovers(seq)
}

/** 抓取首帧封面做 poster；失败返回空串，不影响播放。 */
async function loadVideoCovers(seq: number) {
  for (const v of shown.value) {
    if (seq !== loadSeq) return
    const src = v.localUrl || v.remoteUrl || ''
    if (!src || videoCovers.value[v.q]) continue
    try {
      const cover = await captureVideoCover(src)
      if (cover && seq === loadSeq) videoCovers.value = { ...videoCovers.value, [v.q]: cover }
    } catch { /* 无封面就用视频首帧 */ }
  }
}

async function loadLikeStats() {
  const raw = await getKV<Array<{ q?: string; from?: string; ts?: number; act?: string }>>('circle:likes') || []
  const latest = new Map<string, Map<string, string>>()
  for (const row of [...raw].sort((a, b) => (a.ts || 0) - (b.ts || 0))) {
    if (!row.q || !row.from || (row.act !== 'like' && row.act !== 'unlike')) continue
    let byFrom = latest.get(row.q)
    if (!byFrom) { byFrom = new Map(); latest.set(row.q, byFrom) }
    byFrom.set(row.from, row.act)
  }
  const stats: Record<string, { count: number; liked: boolean }> = {}
  for (const v of videos.value) {
    const byFrom = latest.get(v.q)
    let count = 0
    if (byFrom) for (const act of byFrom.values()) if (act === 'like') count++
    stats[v.q] = { count, liked: byFrom?.get(store.myPub) === 'like' }
  }
  likeStats.value = stats
}

async function loadCommentCounts() {
  const entries = await Promise.all(videos.value.map(async v => [v.q, (await listPublicVideoComments(v.q)).length] as const))
  const map: Record<string, number> = {}
  for (const [q, n] of entries) map[q] = n
  commentCounts.value = map
}

async function jumpToQuery() {
  const q = String(route.query.q || '')
  if (!q) { setCurrent(0); return }
  if (tab.value === 'following' && !shown.value.some(v => v.q === q)) tab.value = 'recommend'
  refreshShown()
  await nextTick()
  const idx = shown.value.findIndex(v => v.q === q)
  if (idx < 0) {
    flash('没有找到这条视频')
    setCurrent(0)
    return
  }
  const el = itemEls.get(q)
  if (el && scroller.value) scroller.value.scrollTop = el.offsetTop
  setCurrent(idx)
}

function publish() {
  pickerMode.value = 'menu'
  pickerVisible.value = true
}

function onPicked(blob: Blob, durationSec: number) {
  pickerVisible.value = false
  if (!blob || blob.size <= 0) { flash(t('circle.video.failed')); return }
  const file = blob as File
  const fileName = (file && file.name) || '这个视频'
  if (blob.size > VIDEO_MAX_BYTES || durationSec > 60) {
    trimSource.value = { blob, durationSec, fileName }
    return
  }
  pendingPublish.value = { blob, durationSec }
  captionDraft.value = ''
  captionOpen.value = true
}

function closeCaption() {
  if (publishing.value) return
  captionOpen.value = false
  pendingPublish.value = null
  captionDraft.value = ''
}

async function confirmPublish() {
  const job = pendingPublish.value
  if (!job || publishing.value) return
  publishing.value = true
  try {
    const res = await publishCircleVideo(job.blob, {
      durationSec: job.durationSec,
      caption: captionDraft.value.trim(),
      visibility: 'public'
    })
    if (res.video.localUrl) { try { URL.revokeObjectURL(res.video.localUrl) } catch { /* 已释放 */ } }
    captionOpen.value = false
    pendingPublish.value = null
    captionDraft.value = ''
    flash(t('circle.video.posted'))
    void load().catch(() => { /* 列表刷新失败不影响已发布结果 */ })
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (/too large/i.test(msg) || job.blob.size > VIDEO_MAX_BYTES) flash(t('circle.video.tooLarge'))
    else flash(t('circle.video.failed'))
  } finally {
    publishing.value = false
  }
}

function replaceTooLarge() {
  tooLarge.value = null
  pickerMode.value = 'gallery'
  pickerVisible.value = true
}

function trimTooLarge() {
  const src = tooLarge.value
  tooLarge.value = null
  if (src) trimSource.value = { blob: src.blob, durationSec: 0, fileName: src.fileName }
}

function onTrimmed(blob: Blob, durationSec: number) {
  trimSource.value = null
  if (!blob || blob.size <= 0) { flash(t('circle.video.failed')); return }
  pendingPublish.value = { blob, durationSec }
  captionDraft.value = ''
  captionOpen.value = true
}

// ---------- 播放 ----------
function setItemEl(q: string, el: unknown) {
  const node = el as HTMLElement | null
  if (node) itemEls.set(q, node)
  else itemEls.delete(q)
}
function setVideoEl(q: string, el: unknown) {
  const node = el as HTMLVideoElement | null
  if (node) videoEls.set(q, node)
  else videoEls.delete(q)
}

function setupObserver() {
  if (typeof IntersectionObserver === 'undefined') return // iOS 12.0 等旧浏览器：保留滚动，不依赖观察器
  observer?.disconnect()
  ratios.clear()
  if (!scroller.value) return
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const idx = Number((entry.target as HTMLElement).dataset.index)
      if (!Number.isFinite(idx)) continue
      ratios.set(idx, entry.intersectionRatio)
    }
    let best = -1
    let bestRatio = 0
    ratios.forEach((ratio, idx) => { if (ratio > bestRatio) { best = idx; bestRatio = ratio } })
    if (best >= 0 && bestRatio >= 0.5 && best !== current.value) setCurrent(best)
  }, { root: scroller.value, threshold: [0, 0.25, 0.5, 0.75, 1] })
  for (const v of shown.value) {
    const el = itemEls.get(v.q)
    if (el) observer.observe(el)
  }
}

function setCurrent(idx: number) {
  if (idx < 0 || idx >= shown.value.length) return
  current.value = idx
  isPaused.value = false
  const q = shown.value[idx].q
  for (const [key, el] of videoEls) {
    if (key === q) void tryPlay(el)
    else el.pause()
  }
}

async function tryPlay(el: HTMLVideoElement) {
  if (!el.paused) return
  try {
    el.muted = muted.value
    await el.play()
    isPaused.value = false
  } catch {
    el.muted = true
    muted.value = true
    try { await el.play(); isPaused.value = false } catch { isPaused.value = true }
  }
}

function togglePlay(v: CircleVideo) {
  const el = videoEls.get(v.q)
  if (!el) return
  if (el.paused) void tryPlay(el)
  else { el.pause(); isPaused.value = true }
}

function toggleMute() {
  muted.value = !muted.value
  for (const el of videoEls.values()) el.muted = muted.value
  flash(muted.value ? '已静音' : '已开启声音')
}

function onTime(v: CircleVideo, e: Event) {
  const el = e.target as HTMLVideoElement
  const total = el.duration && Number.isFinite(el.duration) ? el.duration : v.durationSec
  progress.set(v.q, total > 0 ? Math.min(1, el.currentTime / total) : 0)
}

// ---------- 单双击 ----------
function onSurfaceTap(v: CircleVideo) {
  const now = Date.now()
  if (now - lastTapAt < 300 && lastTapQ === v.q) {
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = null }
    lastTapAt = 0
    lastTapQ = ''
    void doubleLike(v)
    return
  }
  lastTapAt = now
  lastTapQ = v.q
  if (tapTimer) clearTimeout(tapTimer)
  tapTimer = setTimeout(() => { tapTimer = null; togglePlay(v) }, 300)
}

// ---------- 点赞 ----------
async function doubleLike(v: CircleVideo) {
  const stat = likeStats.value[v.q] || { count: 0, liked: false }
  if (stat.liked) { await toggleLike(v); return }
  showBurst(v.q)
  await toggleLike(v)
}
function showBurst(q: string) {
  burst.value = { q, key: Date.now() }
  if (burstTimer) clearTimeout(burstTimer)
  burstTimer = setTimeout(() => { burst.value = null }, 700)
}
async function toggleLike(v: CircleVideo) {
  const prev = likeStats.value[v.q] || { count: 0, liked: false }
  const next = !prev.liked
  likeStats.value = {
    ...likeStats.value,
    [v.q]: { count: Math.max(0, prev.count + (next ? 1 : -1)), liked: next }
  }
  try {
    const ev = await setCircleLike(v.q, next ? 'like' : 'unlike')
    if (!ev) throw new Error('no identity')
  } catch {
    likeStats.value = { ...likeStats.value, [v.q]: prev }
    flash('点赞失败，请重试')
  }
}

// ---------- 关注 / 评论 / 分享 ----------
function isFollowed(pub: string): boolean { return follows.value.includes(pub) }
async function toggleFollowOf(pub: string) {
  try {
    const on = await toggleFollow(pub)
    follows.value = await listFollows()
    if (tab.value === 'following') refreshShown()
    flash(on ? '已关注' : '已取消关注')
  } catch { flash('操作失败，请重试') }
}

function openComments(v: CircleVideo) {
  commentQ.value = v.q
  commentsOpen.value = true
}
function onCommentCount(n: number) {
  if (commentQ.value) commentCounts.value = { ...commentCounts.value, [commentQ.value]: n }
}
function openShare(v: CircleVideo) {
  shareVideo.value = v
  shareOpen.value = true
}

async function setSort(next: VideoSortMode) {
  if (sortMode.value === next) return
  sortMode.value = next
  current.value = 0
  refreshShown()
  try { await setKV('video:feed-sort', next) } catch { /* 记不住也不影响本次 */ }
  nextTick(() => {
    if (scroller.value) scroller.value.scrollTop = 0
    setupObserver()
    setCurrent(0)
  })
}

async function toggleFav(v: CircleVideo) {
  const prev = new Set(favs.value)
  const next = new Set(prev)
  if (next.has(v.q)) next.delete(v.q); else next.add(v.q)
  favs.value = next
  try {
    const on = await toggleVideoFavorite(v.q)
    flash(on ? t('video.feed.favorite') : t('common.cancel'))
  } catch { favs.value = prev; flash(t('common.retry')) }
}

function switchTab(next: VideoFeedTab) {
  if (tab.value === next) return
  tab.value = next
  current.value = 0
  refreshShown()
  nextTick(() => {
    if (scroller.value) scroller.value.scrollTop = 0
    setupObserver()
    setCurrent(0)
  })
}

watch(() => shown.value.map(v => v.q).join('|'), async () => {
  await nextTick()
  setupObserver()
})
watch(() => String(route.query.q || ''), async (q, old) => {
  if (q && q !== old && !loading.value) { await nextTick(); await jumpToQuery() }
})

onMounted(async () => {
  try { await store.refresh() } catch { /* offline */ }
  await load()
})
onBeforeUnmount(() => {
  loadSeq++
  observer?.disconnect()
  if (tapTimer) clearTimeout(tapTimer)
  if (burstTimer) clearTimeout(burstTimer)
  if (toastTimer) clearTimeout(toastTimer)
  for (const el of videoEls.values()) el.pause()
  for (const url of localUrlCache.values()) { try { URL.revokeObjectURL(url) } catch { /* 已释放 */ } }
  localUrlCache.clear()
})
</script>

<template>
  <section class="vf-root">
    <div ref="scroller" class="vf-scroll">
      <article
        v-for="(v, i) in shown" :key="v.q" class="vf-slide"
        :data-index="i" :ref="(el) => setItemEl(v.q, el)"
      >
        <div class="vf-media" @click="onSurfaceTap(v)">
          <video
            v-if="v.localUrl || v.remoteUrl"
            :src="v.localUrl || v.remoteUrl"
            :poster="videoCovers[v.q] || undefined"
            :ref="(el) => setVideoEl(v.q, el)"
            playsinline loop preload="metadata" :muted="muted"
            @timeupdate="onTime(v, $event)"
          ></video>
          <div v-else class="vf-missing">视频源不可用</div>
          <div v-if="isPaused && i === current" class="vf-pause" aria-hidden="true">
            <NcIcon name="play" :size="46" />
          </div>
          <div v-if="burst && burst.q === v.q" :key="burst.key" class="vf-burst" aria-hidden="true">
            <NcIcon name="heart" :size="120" />
          </div>
        </div>

        <div class="vf-bottom">
          <button type="button" class="vf-author" @click.stop="router.push('/v/' + v.author)">@{{ nameOf(v.author) }}</button>
          <p v-if="plainCaption(v.caption)" class="vf-caption">{{ plainCaption(v.caption) }}</p>
          <div v-if="topicsOf(v.caption).length" class="vf-topics">
            <span v-for="tag in topicsOf(v.caption)" :key="tag" class="vf-topic">{{ tag }}</span>
          </div>
        </div>

        <div class="vf-rail">
          <button type="button" class="vf-avatar" :aria-label="nameOf(v.author)" @click="router.push('/v/' + v.author)">
            <img v-if="avatarOf(v.author)" :src="avatarOf(v.author)" alt="" />
            <template v-else>{{ nameOf(v.author).slice(0, 1) }}</template>
          </button>
          <button
            type="button" class="vf-follow" :class="{ 'is-on': isFollowed(v.author) }"
            :aria-label="isFollowed(v.author) ? '取消关注' : '关注'"
            @click="toggleFollowOf(v.author)"
          >
            <NcIcon :name="isFollowed(v.author) ? 'check' : 'plus'" :size="13" />
          </button>

          <button type="button" class="vf-stat" :class="{ 'is-liked': likeStats[v.q]?.liked }" :aria-label="likeStats[v.q]?.liked ? '取消点赞' : '点赞'" @click="toggleLike(v)">
            <NcIcon class="vf-heart" name="heart" :size="30" />
            <span>{{ fmt(likeStats[v.q]?.count || 0) }}</span>
          </button>

          <button type="button" class="vf-stat" aria-label="评论" @click="openComments(v)">
            <NcIcon name="message-square" :size="28" />
            <span>{{ fmt(commentCounts[v.q] || 0) }}</span>
          </button>

          <button type="button" class="vf-stat" :class="{ 'is-faved': favs.has(v.q) }" :aria-label="t('video.feed.favorite')" @click="toggleFav(v)">
            <NcIcon name="star" :size="28" />
            <span>{{ favs.has(v.q) ? t('video.feed.favorite') : '' }}</span>
          </button>

          <button type="button" class="vf-stat" aria-label="分享" @click="openShare(v)">
            <NcIcon name="share" :size="28" />
            <span>分享</span>
          </button>
        </div>

        <div class="vf-progress" aria-hidden="true">
          <span :style="{ width: `${(progress.get(v.q) || 0) * 100}%` }"></span>
        </div>
      </article>
    </div>

    <header class="vf-top">
      <div class="vf-top__row">
        <button type="button" class="vf-icon" aria-label="返回" @click="router.push('/circle')"><NcIcon name="arrow-left" :size="24" /></button>
        <span class="vf-top__title">{{ t('video.feed.title') }}</span>
        <div class="vf-top__acts">
          <button type="button" class="vf-icon vf-inboxbtn" :aria-label="t('video.feed.inbox')" @click="router.push('/v/messages')">
            <NcIcon name="message-square" :size="22" />
            <span v-if="inboxUnread" class="vf-inboxbadge">{{ inboxUnread > 99 ? '99+' : inboxUnread }}</span>
          </button>
          <button type="button" class="vf-icon" :aria-label="muted ? '开启声音' : '静音'" @click="toggleMute">
            <NcIcon v-if="muted" name="volume-x" :size="22" />
            <NcIcon v-else name="volume-2" :size="22" />
          </button>
          <button type="button" class="vf-icon" :aria-label="t('video.feed.publish')" @click="publish"><NcIcon name="plus" :size="22" /></button>
        </div>
      </div>
      <nav class="vf-tabs" aria-label="视频分类">
        <div class="vf-tabs__main">
          <button type="button" :class="{ 'is-on': tab === 'following' }" @click="switchTab('following')">{{ t('video.feed.following') }}</button>
          <button type="button" :class="{ 'is-on': tab === 'friends' }" @click="switchTab('friends')">{{ t('video.feed.friends') }}</button>
          <button type="button" :class="{ 'is-on': tab === 'recommend' }" @click="switchTab('recommend')">{{ t('video.feed.recommend') }}</button>
        </div>
        <div class="vf-sort" role="group" aria-label="排序">
          <button type="button" class="vf-sort__btn" :class="{ 'is-on': sortMode === 'latest' }" @click="setSort('latest')">最新</button>
          <button type="button" class="vf-sort__btn" :class="{ 'is-on': sortMode === 'hot' }" @click="setSort('hot')">最热</button>
        </div>
      </nav>
    </header>

    <div v-if="loading" class="vf-state">{{ t('common.loading') }}</div>
    <div v-else-if="!shown.length" class="vf-state">
      <p>{{ t('video.feed.empty') }}</p>
      <button type="button" class="vf-state__btn" @click="publish">{{ t('video.feed.publish') }}</button>
    </div>

    <ShareSheet
      :open="shareOpen" :video="shareVideo"
      :author-name="shareVideo ? nameOf(shareVideo.author) : ''"
      :author-avatar="shareVideo ? avatarOf(shareVideo.author) : ''"
      @close="shareOpen = false" @toast="flash"
    />
    <VideoCommentsSheet
      :open="commentsOpen" :q="commentQ"
      @close="commentsOpen = false" @updated="onCommentCount" @toast="flash"
    />

    <VideoPickerSheet
      v-if="pickerVisible"
      :initial-mode="pickerMode"
      :allow-link="false"
      @publish="onPicked"
      @close="pickerVisible = false"
    />
    <VideoTooLargeDialog
      v-if="tooLarge"
      :file-name="tooLarge.fileName"
      :size-bytes="tooLarge.sizeBytes"
      @replace="replaceTooLarge"
      @trim="trimTooLarge"
      @close="tooLarge = null"
    />
    <VideoTrimSheet
      v-if="trimSource"
      :blob="trimSource.blob"
      :duration-sec="trimSource.durationSec"
      :file-name="trimSource.fileName"
      :size-bytes="trimSource.blob.size"
      @done="onTrimmed"
      @close="trimSource = null"
    />
    <div v-if="captionOpen" class="vf-caption-scrim" @click.self="closeCaption">
      <section class="vf-caption" role="dialog" aria-modal="true" :aria-label="t('video.feed.publish')">
        <div class="vf-caption__head">
          <span>{{ t('video.feed.publish') }}</span>
          <button type="button" class="vf-caption__x" :aria-label="t('common.close')" :disabled="publishing" @click="closeCaption">
            <NcIcon name="x" :size="20" />
          </button>
        </div>
        <textarea
          v-model="captionDraft" class="vf-caption__input" maxlength="1000" rows="3"
          :placeholder="t('video.feed.captionPrompt')" :disabled="publishing"
        ></textarea>
        <div class="vf-caption__foot">
          <span class="vf-caption__count">{{ captionDraft.length }}/1000</span>
          <button type="button" class="vf-caption__btn" :disabled="publishing" @click="closeCaption">{{ t('common.cancel') }}</button>
          <button type="button" class="vf-caption__btn is-primary" :disabled="publishing" @click="confirmPublish">
            {{ publishing ? t('common.loading') : t('video.feed.publish') }}
          </button>
        </div>
      </section>
    </div>

    <div v-if="toast" class="vf-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.vf-root {
  position: fixed; inset: 0; z-index: 40;
  display: flex; flex-direction: column;
  background: #000; color: #fff; overflow: hidden;
}
.vf-scroll {
  flex: 1 1 auto; min-height: 0; height: 100%;
  overflow-y: auto; -webkit-overflow-scrolling: touch;
  scroll-snap-type: y mandatory; overscroll-behavior: contain;
  scrollbar-width: none;
}
.vf-scroll::-webkit-scrollbar { display: none; }
.vf-slide {
  position: relative; height: 100%; width: 100%;
  scroll-snap-align: start; scroll-snap-stop: always;
  flex: 0 0 100%; overflow: hidden; background: #000;
}
.vf-media { position: absolute; inset: 0; }
.vf-media video { width: 100%; height: 100%; object-fit: cover; display: block; background: #000; }
.vf-missing { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(255,255,255,.6); font-size: calc(13px * var(--font-scale)); }
.vf-pause { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: rgba(255,255,255,.72); pointer-events: none; }
.vf-burst { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; color: #fff; }
.vf-burst svg { width: 120px; height: 120px; animation: vf-pop .68s ease forwards; }
@keyframes vf-pop {
  0% { transform: scale(.45); opacity: 0; }
  22% { transform: scale(1.15); opacity: 1; }
  52% { transform: scale(.98); opacity: 1; }
  100% { transform: scale(1.08); opacity: 0; }
}

.vf-top {
  position: absolute; top: 0; left: 0; right: 0; z-index: 8;
  padding: calc(6px + env(safe-area-inset-top)) 10px 0;
  background: rgba(0,0,0,.32);
}
.vf-top__row { display: flex; align-items: center; gap: 6px; height: 44px; }
.vf-top__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: #fff; }
.vf-top__acts { margin-left: auto; display: flex; align-items: center; gap: 2px; }
.vf-icon { width: 38px; height: 38px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: #fff; cursor: pointer; }
.vf-icon:active { background: rgba(255,255,255,.14); }
.vf-tabs { display: flex; align-items: center; gap: 8px; height: 34px; }
.vf-tabs__main { flex: 1; display: flex; justify-content: center; gap: 26px; min-width: 0; }
.vf-sort { display: flex; gap: 2px; padding: 2px; border: 1px solid rgba(255,255,255,.18); border-radius: 7px; }
.vf-sort__btn { height: 24px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: rgba(255,255,255,.62); font-size: calc(11px * var(--font-scale)); cursor: pointer; }
.vf-sort__btn.is-on { background: rgba(255,255,255,.16); color: #fff; font-weight: 600; }
.vf-tabs__main button {
  height: 34px; padding: 0; border: 0; border-bottom: 2px solid transparent;
  background: transparent; color: rgba(255,255,255,.64); font-size: calc(14px * var(--font-scale)); cursor: pointer;
}
.vf-tabs__main button.is-on { color: #fff; font-weight: 600; border-bottom-color: var(--primary); }

.vf-bottom {
  position: absolute; left: 14px; right: 84px; bottom: calc(26px + env(safe-area-inset-bottom));
  z-index: 6; pointer-events: none;
}
.vf-author { max-width: 100%; padding: 0; border: 0; background: transparent; color: #fff; font-size: calc(15px * var(--font-scale)); font-weight: 600; text-align: left; cursor: pointer; pointer-events: auto; }
.vf-caption { margin: 7px 0 0; font-size: calc(14px * var(--font-scale)); line-height: 1.5; color: #fff; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.vf-topics { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 7px; }
.vf-topic { font-size: calc(13px * var(--font-scale)); color: #a9c7ff; }

.vf-rail {
  position: absolute; right: 8px; bottom: calc(104px + env(safe-area-inset-bottom)); z-index: 7;
  display: flex; flex-direction: column; align-items: center; gap: 16px;
}
.vf-avatar {
  width: 46px; height: 46px; padding: 0; border-radius: 10px; overflow: hidden;
  border: 1px solid rgba(255,255,255,.72); background: rgba(255,255,255,.16);
  color: #fff; font-size: calc(16px * var(--font-scale)); display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
}
.vf-avatar img { width: 100%; height: 100%; object-fit: cover; }
.vf-follow {
  width: 21px; height: 21px; margin-top: -13px; border-radius: 50%;
  border: 1px solid #fff; background: var(--primary); color: #fff;
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
}
.vf-follow.is-on { background: #2b2b2b; color: #fff; }
.vf-stat {
  min-width: 44px; padding: 0; border: 0; background: transparent; color: #fff;
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  font-size: calc(12px * var(--font-scale)); line-height: 1.2; cursor: pointer;
}
.vf-stat span { font-weight: 500; }
.vf-stat.is-faved { color: #FFC53D; }
.vf-inboxbtn { position: relative; }
.vf-inboxbadge { position: absolute; top: 2px; right: 0; min-width: 15px; height: 15px; padding: 0 3px; border-radius: 8px; background: var(--danger); color: #fff; font-size: 10px; line-height: 15px; text-align: center; }
.vf-stat.is-liked { color: #ff2d55; }
.vf-stat.is-liked .vf-heart { fill: currentColor; }
.vf-heart { display: block; }

.vf-progress {
  position: absolute; left: 0; right: 0; bottom: 0; height: 2px; z-index: 7;
  background: rgba(255,255,255,.22); pointer-events: none;
}
.vf-progress span { display: block; height: 100%; background: #fff; transition: width .15s linear; }

.vf-state {
  position: absolute; inset: 0; z-index: 5; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 16px;
  color: rgba(255,255,255,.72); font-size: calc(14px * var(--font-scale)); padding: 24px; text-align: center;
}
.vf-state p { margin: 0; }
.vf-state__btn { min-height: 40px; padding: 0 18px; border: 1px solid rgba(255,255,255,.5); border-radius: 8px; background: transparent; color: #fff; font-size: calc(14px * var(--font-scale)); cursor: pointer; }

.vf-toast {
  position: fixed; left: 50%; bottom: calc(90px + env(safe-area-inset-bottom)); z-index: 90;
  transform: translateX(-50%); padding: 8px 14px; border-radius: 8px;
  background: var(--toast-bg); color: var(--toast-ink); font-size: calc(13px * var(--font-scale)); white-space: nowrap;
}
.vf-caption-scrim {
  position: fixed; inset: 0; z-index: 75;
  display: flex; align-items: flex-end; justify-content: center;
  background: var(--overlay-scrim);
}
.vf-caption {
  width: 100%; max-width: 560px;
  padding: 12px 16px calc(14px + env(safe-area-inset-bottom));
  background: var(--surface); color: var(--text);
  border-top: 1px solid var(--border);
  border-radius: var(--radius-md) var(--radius-md) 0 0;
}
.vf-caption__head { display: flex; align-items: center; justify-content: space-between; height: 36px; font-size: calc(15px * var(--font-scale)); font-weight: 600; }
.vf-caption__x { width: 36px; height: 36px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: var(--text-secondary); cursor: pointer; }
.vf-caption__input {
  width: 100%; box-sizing: border-box; min-height: 84px; margin-top: 6px; padding: 10px 12px;
  border: 1px solid var(--border); border-radius: var(--radius-xs);
  background: var(--surface-tint); color: var(--text);
  font: inherit; font-size: calc(15px * var(--font-scale)); line-height: 1.5; resize: none;
}
.vf-caption__input::placeholder { color: var(--text-tertiary); }
.vf-caption__foot { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.vf-caption__count { margin-right: auto; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.vf-caption__btn {
  min-width: 78px; min-height: 40px; padding: 0 14px;
  border: 1px solid var(--border); border-radius: var(--radius-xs);
  background: var(--surface); color: var(--text-secondary);
  font-size: calc(14px * var(--font-scale)); cursor: pointer;
}
.vf-caption__btn.is-primary { border-color: var(--primary); background: var(--primary); color: var(--on-primary); font-weight: 600; }
.vf-caption__btn:disabled { opacity: .55; cursor: default; }

@media (prefers-reduced-motion: reduce) {
  .vf-progress span { transition: none; }
  .vf-burst svg { animation-duration: .01ms; }
}
</style>
