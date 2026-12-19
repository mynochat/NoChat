<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
import VideoPickerSheet from '../components/VideoPickerSheet.vue'
import VideoTooLargeDialog from '../components/VideoTooLargeDialog.vue'
import VideoPlayerFull from '../components/VideoPlayerFull.vue'
import VideoSkeleton from '../components/VideoSkeleton.vue'
import PostVideoCard from '../components/PostVideoCard.vue'
import { captureVideoCover } from '../core/video-cover'
import { canMseStream } from '../core/circle-video-stream'
// 圈子 · 动态列表（画布 #circle / #circle-empty，01 篇 S34 / S73）
//
// 画布口径：顶栏 54「圈子」+ 右侧相机按钮；封面 210（渐变山景 SVG，我的头像 62 压在封面右下）；
// 列表 padding 34 12 12；每条 = 头像 44 + 名字 15 --link + 正文 15/1.6 + 九宫格图（3 列 gap 4）
// + 时间 12 --text-3 + 心/评论图标 + 点赞块（radius 6 浅底 --link 字）。
//
// 数据口径：本机缓存只做即时回显；真实动态来自 core/circle.ts（relay 1018/1019 聚合后解密）。
// 绝不把画布示例假数据（李舟/王悦）混进真实动态当真人发的：示例数据已从 feed 移除，
// 一条真实动态都没有时按 S73 走空态。
// 绝不伪造点赞数 / 已同步状态：心与评论图标只负责进详情页，计数一律以详情页的真实数据为准。
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getProfile, getKV, setKV } from '../core/db'
import { loadCirclePosts, fetchCircleInteractions, readLocalPosts, tombstoneCirclePost, publishCirclePost, type CirclePost as CoreCirclePost } from '../core/circle'
import {
  publishCircleVideo, publishCircleVideoLink, readLocalVideos, fetchCircleVideos, getLocalVideoBlob,
  VIDEO_MAX_BYTES, type CircleVideo
} from '../core/circle-video'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const POSTS_KEY = 'nochat-circle-posts'

/** 一条动态。owner 就是协议里的 ['o', author]（归属身份）：这条数据属于谁。 */
interface CirclePost {
  id: string
  /** #1057：core 协议动态 id（q）；修改/删除时用来发 1022 墓碑 */
  q?: string
  owner: string
  name: string
  /** 头像占位图 id；owner 是真实联系人且设了头像时优先用真实头像 */
  art: string
  text: string
  /** 图片：art 为内置插画 id，src 为本机选图（dataUrl） */
  imgs: { art?: string; src?: string }[]
  time: string
  likes: string[]
  comments: { owner: string; name: string; text: string }[]
}

const LOCAL_KEY = 'circle-posts-local'
/** 本机动态优先读 IndexedDB（含图片 dataUrl，不受 localStorage 5MB 配额限制）；兼容旧 localStorage 缓存。 */
async function readMine(): Promise<CirclePost[]> {
  try {
    const kv = await getKV<CirclePost[]>(LOCAL_KEY)
    if (Array.isArray(kv)) return kv
  } catch { /* fallthrough */ }
  try {
    const raw = localStorage.getItem(POSTS_KEY)
    if (!raw) return []
    const list = JSON.parse(raw) as CirclePost[]
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

/** core 解密后的真实动态 → 列表展示形态。媒体明文只留本机缓存，远端不展示伪造图片。 */
function fromCore(p: CoreCirclePost): CirclePost {
  const c = store.contactList.find(x => x.pubkey === p.author)
  const name = p.author === store.myPub ? '我'
    : (c?.remark || c?.profile?.displayName || p.author.slice(0, 8))
  const ago = Date.now() - p.createdAt
  const time = ago < 60_000 ? t('time.justNow')
    : ago < 3_600_000 ? t('time.minutesAgo', { n: Math.floor(ago / 60_000) })
    : ago < 86_400_000 ? t('time.hoursAgo', { n: Math.floor(ago / 3_600_000) })
    : (() => { const d = new Date(p.createdAt); const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; return t('time.monthDay', { m: d.getMonth() + 1, d: d.getDate(), time }) })()
  return { id: `core-${p.q}`, owner: p.author, name, art: '', text: p.text, imgs: [], time, likes: [], comments: [] }
}

/** 本机缓存先显示；再从 core 聚合 relay 动态，按 (作者,正文,图片数) 去重防自己的帖子重复出现。 */
async function mergeFromCore(): Promise<void> {
  try {
    const core = await loadCirclePosts()
    // 朋友端互动回显：1022 墓碑（作者删掉的不再展示）/ 1021 点赞 / 1020 评论（凭本机 postKey 解）
    let inter = new Map<string, { likes: string[]; comments: { id: string; from: string; text: string; ts: number }[]; deleted?: boolean }>()
    try { inter = await fetchCircleInteractions(core) } catch { /* 拉取失败不挡主列表 */ }
    const nameOfPub = (pub: string) => {
      if (pub === store.myPub) return '我'
      const c = store.contactList.find(x => x.pubkey === pub)
      return c?.remark || c?.profile?.displayName || pub.slice(0, 8)
    }
    // #1047：去重按 作者|正文（不再把图片数算进 key，否则本地带图动态与 core 文本回显会重复两条）。
    const seen = new Set(mine.value.map(p => `${p.owner}|${p.text}`))
    const fresh: CirclePost[] = []
    for (const p of core) {
      const act = inter.get(p.q)
      if (act?.deleted) continue
      const item = fromCore(p)
      if (act) {
        item.likes = act.likes.map(nameOfPub)
        item.comments = act.comments.map(c => ({ owner: c.from, name: nameOfPub(c.from), text: c.text }))
      }
      if (!seen.has(`${item.owner}|${item.text}`)) fresh.push(item)
    }
    mine.value = [...mine.value, ...fresh]
  } catch { /* 离线时本机即时缓存照常显示 */ }
}

const mine = ref<CirclePost[]>([])
// P0-3：圈子短视频
const videos = ref<CircleVideo[]>([])
const videoBusy = ref(false)
const videoToast = ref('')
const pickerVisible = ref(false)
const pickerMode = ref<'menu' | 'link' | 'gallery'>('menu')
const tooLarge = ref<{ name: string; size: number } | null>(null)
const selectedVideo = ref<CircleVideo | null>(null)
const likedVideos = ref<Set<string>>(new Set())
/** fetchCircleVideos 回调报上来的收片进度（只展示真实片数，不伪造总数）。 */
const videoProgress = ref<Record<string, { received: number; total: number; bytes: number }>>({})

const pendingVideos = computed(() =>
  Object.entries(videoProgress.value)
    .filter(([q, p]) => p.received < p.total && !videos.value.some(x => x.q === q))
    .map(([q, p]) => ({ q, received: p.received, total: p.total, bytes: p.bytes }))
)

const playerSrc = computed(() => selectedVideo.value?.localUrl || selectedVideo.value?.remoteUrl || '')
const streamSource = computed(() => {
  const v = selectedVideo.value
  if (!v || playerSrc.value) return undefined
  return { q: v.q, mime: v.mime, durationSec: v.durationSec, size: v.size }
})
/** 每个视频的首帧封面（q → jpeg dataURL）；截不到就不放，卡片继续显示深色块。 */
const videoCovers = ref<Record<string, string>>({})
let coverRun = 0

async function loadVideoCovers() {
  const run = ++coverRun
  for (const v of videos.value) {
    if (run !== coverRun) return
    if (videoCovers.value[v.q]) continue
    const src = v.localUrl || v.remoteUrl || ''
    if (!src) continue
    const cover = await captureVideoCover(src)
    if (run !== coverRun) return
    if (cover) videoCovers.value = { ...videoCovers.value, [v.q]: cover }
  }
}

function flashVideo(msg: string) {
  videoToast.value = msg
  setTimeout(() => { if (videoToast.value === msg) videoToast.value = '' }, 3000)
}

async function loadVideos() {
  videoProgress.value = {}
  try {
    const local = await readLocalVideos()
    // 刷新后 object URL 失效，用本地 blob 重新生成
    for (const v of local) {
      if (!v.localUrl) {
        const blob = await getLocalVideoBlob(v.q)
        if (blob) v.localUrl = URL.createObjectURL(blob)
      }
    }
    const remote = await fetchCircleVideos({
      ttlMs: 2500,
      streamMode: canMseStream(),
      onProgress: p => {
        videoProgress.value = { ...videoProgress.value, [p.q]: { received: p.received, total: p.total, bytes: p.bytes } }
      }
    })
    const byQ = new Map<string, CircleVideo>()
    for (const v of [...local, ...remote]) byQ.set(v.q, v)
    videos.value = Array.from(byQ.values()).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)
    void loadVideoCovers()
  } catch { /* 离线时本机视频照常显示 */ }
}

function openVideoPicker(mode: 'menu' | 'link' | 'gallery' = 'menu') {
  pickerMode.value = mode
  pickerVisible.value = true
}

/** 面板交回来的本机视频：先查 15MB（超限只弹窗，不进分片），再发布。 */
async function publishPicked(blob: Blob, durationSec: number) {
  pickerVisible.value = false
  if (!blob || blob.size <= 0) return
  if (durationSec > 60) { flashVideo('视频超过 60 秒，请先在相册里剪短'); return }
  if (blob.size > VIDEO_MAX_BYTES) {
    const name = blob instanceof File ? blob.name : '这个视频'
    tooLarge.value = { name, size: blob.size }
    return
  }
  if (videoBusy.value) return
  videoBusy.value = true
  try {
    await publishCircleVideo(blob, { durationSec, caption: '' })
    await loadVideos()
    flashVideo(t('circle.video.posted'))
  } catch (err) {
    flashVideo(err instanceof Error && /too large/.test(err.message) ? t('circle.video.tooLarge') : t('circle.video.failed'))
  } finally { videoBusy.value = false }
}

/** 面板链接模式：外部存储桥，不经过分片。 */
async function publishLink(url: string) {
  pickerVisible.value = false
  if (videoBusy.value) return
  videoBusy.value = true
  try {
    await publishCircleVideoLink({ url, mime: 'video/mp4' })
    await loadVideos()
    flashVideo(t('circle.video.posted'))
  } catch { flashVideo(t('circle.video.failed')) }
  finally { videoBusy.value = false }
}

function replaceTooLargeVideo() {
  tooLarge.value = null
  openVideoPicker('gallery')
}

/** P0 没有剪辑能力：如实引导去系统相册裁剪，不假装能剪。 */
function trimTooLargeVideo() {
  tooLarge.value = null
  flashVideo('请先在相册里把视频剪到 60 秒内，再重新选择')
}

function openPlayer(v: CircleVideo) { selectedVideo.value = v }
function closePlayer() { selectedVideo.value = null }
function likePlayer() {
  const v = selectedVideo.value
  if (!v) return
  const next = new Set(likedVideos.value)
  if (next.has(v.q)) next.delete(v.q)
  else next.add(v.q)
  likedVideos.value = next
}

/** 画布封面右下角那张头像：自己有头像用头像，否则用内置 logo（与 App / 欢迎页同一路径约定）。 */
const myAvatar = ref('')
/** #1045：封面头像边的用户昵称（有资料昵称用昵称，没有就显示「我」）。 */
const myName = ref('我')
const meAvatar = computed(() =>
  myAvatar.value || ((window as any).__NC_LOGO__ || import.meta.env.BASE_URL + 'nc-logo-vector.svg'))

/** #1050：圈子封面可更换（点右上角「换封面」选图，压缩后存 IndexedDB；默认仍是内置山景）。 */
const COVER_KEY = 'circle-cover'
const coverSrc = ref('')
const coverInput = ref<HTMLInputElement | null>(null)
function pickCover() { coverInput.value?.click() }
function shrinkCover(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取失败'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('解码失败'))
      img.onload = () => {
        const maxW = 1080
        const scale = Math.min(1, maxW / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w; canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) { reject(new Error('画布不可用')); return }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(canvas.toDataURL('image/jpeg', 0.84))
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}
async function onCoverPick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files && input.files[0]
  input.value = ''
  if (!file) return
  if (!/^image\//.test(file.type)) { flashVideo('请选择图片文件'); return }
  try {
    const dataUrl = await shrinkCover(file)
    await setKV(COVER_KEY, dataUrl)
    coverSrc.value = dataUrl
    flashVideo('封面已更换')
  } catch { flashVideo('封面更换失败，请重试') }
}

/** 只有真实动态（本机 + relay 聚合）才进列表；一条都没有就走 S73 空态。 */
/** #1057：自己发的圈子动态可编辑/删除。 */
const editingId = ref('')
const editText = ref('')
function startEdit(p: CirclePost) {
  editingId.value = p.id
  editText.value = p.text
}
function cancelEdit() { editingId.value = ''; editText.value = '' }
function coreQOf(p: CirclePost): string {
  if (p.q) return p.q
  if (p.id.startsWith('core-')) return p.id.slice(5)
  return ''
}
async function saveEdit(p: CirclePost) {
  const text = editText.value.trim()
  if (!text) { flashVideo('内容不能为空'); return }
  const oldQ = coreQOf(p)
  try {
    if (oldQ) await tombstoneCirclePost(oldQ)
    let newQ = ''
    try {
      const r = await publishCirclePost({ text })
      newQ = r.q || ''
    } catch { /* 离线也保留本机修改 */ }
    const list = await readMine()
    const next = list.map(x => x.id === p.id ? { ...x, text, q: newQ || x.q, time: t('time.justNow') } : x)
    await setKV(LOCAL_KEY, next)
    mine.value = mine.value.map(x => x.id === p.id ? { ...x, text, q: newQ || x.q, time: t('time.justNow') } : x)
    editingId.value = ''
    editText.value = ''
    flashVideo('已修改')
  } catch { flashVideo('修改失败，请重试') }
}
async function deleteMyPost(p: CirclePost) {
  if (!window.confirm('删除这条动态？')) return
  try {
    let q = coreQOf(p)
    if (!q) {
      // 旧版本地帖没带 q：按 作者|正文 找 core 本机缓存里对应的动态
      const core = await readLocalPosts()
      const hit = core.find(x => x.author === store.myPub && x.text === p.text)
      if (hit) q = hit.q
    }
    if (q) await tombstoneCirclePost(q)
  } catch { /* 墓碑失败也删本机展示 */ }
  try {
    const list = await readMine()
    await setKV(LOCAL_KEY, list.filter(x => x.id !== p.id))
  } catch { /* ignore */ }
  mine.value = mine.value.filter(x => x.id !== p.id)
  if (editingId.value === p.id) cancelEdit()
  flashVideo('已删除')
}
const posts = computed<CirclePost[]>(() => mine.value)

function avatarOf(post: CirclePost): string {
  if (!post.owner || post.owner.startsWith('demo:')) return ''
  return store.contactList.find(c => c.pubkey === post.owner)?.profile?.avatar || ''
}

function openPost(id: string) { router.push(`/circle/${id}`) }
function goPost() { router.push('/circle/post') }

onMounted(async () => {
  mine.value = await readMine()
  try { await store.refresh() } catch { /* 离线也能看本机内容 */ }
  await mergeFromCore()
  await loadVideos()
  // 自己的头像存在 profile 表里（与 MeView 一致），不在 contactList 里
  try {
    const savedCover = await getKV<string>(COVER_KEY)
    if (typeof savedCover === 'string' && savedCover.startsWith('data:image/')) coverSrc.value = savedCover
  } catch { /* 没换过封面就用默认山景 */ }
  if (store.myPub) {
    try {
      const prof = await getProfile(store.myPub)
      myAvatar.value = prof?.avatar || ''
      myName.value = (prof?.displayName || '').trim() || '我'
    } catch { /* 读不到就用 logo + 我 */ }
  }
})
</script>

<template>
  <section class="nc-page nc-page--list c-feed-page">
    <!-- #1044 微信式：独立「发现」列表页做入口；这里只留返回 + 圈子标题 + 一个发布按钮 -->
    <header class="c-feedtop">
      <button class="nc-icon-btn c-feedtop__back" aria-label="返回" @click="router.push('/circle')">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="c-feedtop__title">{{ t('home.tab.circle') }}</span>
    </header>
    <div class="c-feedscroll">
      <!-- 画布 .cover：平涂山景，不使用渐变 -->
      <div class="c-cover" :class="{ 'c-cover--custom': !!coverSrc }">
        <img v-if="coverSrc" class="c-cover__img" :src="coverSrc" alt="圈子封面" />
        <button type="button" class="c-cover__change" aria-label="更换封面" @click="pickCover">
          <NcIcon name="image" :size="14" /> 换封面
        </button>
        <input ref="coverInput" type="file" accept="image/*" class="nc-u-hidden" @change="onCoverPick" />
        <svg v-show="!coverSrc" class="c-cover__art" viewBox="0 0 390 210" preserveAspectRatio="none" aria-hidden="true">
          <rect width="390" height="210" fill="#EAF1FF" />
          <circle cx="300" cy="56" r="42" fill="#FFF3D6" opacity=".32" />
          <circle cx="300" cy="56" r="23" fill="#FFD98A" />
          <path d="M0 152 C24 130 44 114 66 122 C90 131 100 102 122 90 C144 78 158 106 180 118 C202 130 216 110 240 102 C262 94 278 118 300 130 C322 142 340 126 362 114 L390 106 V210 H0 Z" fill="#BFD2F0" opacity=".92" />
          <path d="M0 174 C26 152 50 140 74 150 C98 160 110 134 134 126 C158 118 172 144 196 154 C220 164 236 146 260 140 C284 134 300 156 324 166 C346 175 366 164 390 154 V210 H0 Z" fill="#7E9CC9" opacity=".96" />
          <path d="M0 198 C40 182 70 174 100 186 C132 198 150 182 180 178 C212 174 232 192 264 198 C296 204 320 188 352 184 L390 188 V210 H0 Z" fill="#3E5D86" />
        </svg>
        <span class="c-cover__me">
          <span class="c-cover__name">{{ myName }}</span>
          <img :src="meAvatar" alt="" />
        </span>
      </div>

      <!-- P0-3：圈子短视频：收片中的走骨架（真实进度），收齐的走视频卡 -->
      <div v-if="videos.length || pendingVideos.length" class="c-videos">
        <VideoSkeleton
          v-for="p in pendingVideos"
          :key="'sk-' + p.q"
          :received="p.received"
          :total="p.total"
          :bytes="p.bytes"
        />
        <PostVideoCard
          v-for="v in videos"
          :key="v.q"
          :caption="v.caption || t('circle.video.title')"
          :duration-sec="v.durationSec"
          :poster="videoCovers[v.q] || ''"
          @open="openPlayer(v)"
          @like="openPlayer(v)"
          @comment="openPlayer(v)"
          @share="openPlayer(v)"
        />
      </div>

      <!-- 有内容：画布 .feedlist（padding 34 12 12） -->
      <div v-if="posts.length" class="c-feedlist">
        <article v-for="p in posts" :key="p.id" class="c-frow">
          <span class="c-favatar">
            <img v-if="avatarOf(p)" :src="avatarOf(p)" :alt="p.name" />
            <svg v-else-if="p.art === 'li'" viewBox="0 0 48 48" aria-hidden="true">
              <rect width="48" height="48" fill="#cfe0f5" />
              <circle cx="24" cy="20" r="10" fill="#f3c9a2" />
              <path d="M13 19 Q13 8 24 8 Q35 8 35 19 Q31 13 24 13 Q17 13 13 19 Z" fill="#33312f" />
              <circle cx="20" cy="20" r="1" fill="#333" />
              <circle cx="28" cy="20" r="1" fill="#333" />
              <ellipse cx="24" cy="48" rx="15" ry="12" fill="#3f5f96" />
            </svg>
            <svg v-else-if="p.art === 'wang'" viewBox="0 0 48 48" aria-hidden="true">
              <rect width="48" height="48" fill="#f7dfe4" />
              <circle cx="24" cy="20" r="10" fill="#f7d2b0" />
              <path d="M13 19 Q13 8 24 8 Q35 8 35 19 Q31 12 24 12 Q17 12 13 19 Z" fill="#5a3a2a" />
              <rect x="12" y="16" width="5" height="16" rx="2.5" fill="#5a3a2a" />
              <rect x="31" y="16" width="5" height="16" rx="2.5" fill="#5a3a2a" />
              <circle cx="20" cy="20" r="1" fill="#333" />
              <circle cx="28" cy="20" r="1" fill="#333" />
              <ellipse cx="24" cy="48" rx="14" ry="11" fill="#d76a8a" />
            </svg>
            <template v-else>{{ p.name.slice(0, 1) }}</template>
          </span>

          <div class="c-fbody">
            <div class="c-fname">{{ p.name }}</div>
            <template v-if="editingId === p.id">
              <textarea v-model="editText" class="c-editbox" rows="3" maxlength="2000" aria-label="修改动态"></textarea>
              <div class="c-editacts">
                <button type="button" class="c-editbtn" @click="cancelEdit">取消</button>
                <button type="button" class="c-editbtn c-editbtn--primary" @click="saveEdit(p)">保存</button>
              </div>
            </template>
            <div v-else class="c-ftext">{{ p.text }}</div>
            <div v-if="p.imgs.length" class="c-fimgs">
              <span v-for="(im, i) in p.imgs" :key="i" class="c-fimg">
                <img v-if="im.src" :src="im.src" alt="" />
                <svg v-else-if="im.art === 'm1'" viewBox="0 0 60 60" aria-hidden="true">
                  <rect width="60" height="60" fill="#8fc7ee" />
                  <circle cx="45" cy="15" r="8" fill="#fff3b0" />
                  <path d="M0 60L25 22L50 60Z" fill="#5b9e6b" />
                  <path d="M20 60L42 28L60 60Z" fill="#3f7d52" />
                </svg>
                <svg v-else-if="im.art === 'm2'" viewBox="0 0 60 60" aria-hidden="true">
                  <rect width="60" height="60" fill="#a9d8f0" />
                  <path d="M0 45 Q15 30 30 45 T60 45 V60 H0Z" fill="#6f9fb5" />
                  <path d="M10 20l4-8 4 8-4 4z" fill="#fff" />
                </svg>
                <svg v-else-if="im.art === 'm3'" viewBox="0 0 60 60" aria-hidden="true">
                  <rect width="60" height="60" fill="#bfe3f5" />
                  <path d="M0 60 Q30 10 60 60Z" fill="#4e8a5e" />
                  <circle cx="30" cy="18" r="6" fill="#fff2a8" />
                </svg>
                <svg v-else-if="im.art === 'coffee'" viewBox="0 0 120 60" aria-hidden="true">
                  <rect width="120" height="60" fill="#e8d5b7" />
                  <ellipse cx="60" cy="34" rx="26" ry="18" fill="#fff" />
                  <ellipse cx="60" cy="34" rx="20" ry="13" fill="#a86b3c" />
                  <path d="M52 34q8-10 16 0" stroke="#fff" stroke-width="3" fill="none" />
                </svg>
              </span>
            </div>

            <div v-if="p.owner === store.myPub && editingId !== p.id" class="c-mytools">
              <button type="button" @click="startEdit(p)">编辑</button>
              <button type="button" @click="deleteMyPost(p)">删除</button>
            </div>
            <div class="c-fmeta">
              <span class="c-ftime">{{ p.time }}</span>
              <span class="c-fact">
                <button class="c-fact__btn" aria-label="查看动态与点赞" @click="openPost(p.id)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 21s-8-4.8-8-10a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 11c0 5.2-8 10-8 10z"/></svg>
                </button>
                <button class="c-fact__btn" aria-label="查看评论" @click="openPost(p.id)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 11.5a8 8 0 0 1-9 8 8 8 0 0 1-3-.6L4 20l1.2-3.6A8 8 0 0 1 12 3.5a8 8 0 0 1 9 8z"/></svg>
                </button>
              </span>
            </div>

            <div v-if="p.likes.length" class="c-likes">{{ p.likes.join('　') }}</div>
          </div>
        </article>
      </div>

      <!-- 空态统一为三段式：线性图标 + 标题 + 说明 + 主行动 -->
      <NcEmptyState
        v-else
        icon="inbox"
        :title="t('circle.empty.title')"
        :description="t('circle.empty.sub')"
        :action-label="t('circle.empty.postFirst')"
        @action="goPost"
      />
    </div>
    <button type="button" class="c-fab" @click="goPost">发动态</button>
    <div v-if="videoToast" class="nc-toast" role="status">{{ videoToast }}</div>
    <VideoPickerSheet
      v-if="pickerVisible"
      :initial-mode="pickerMode"
      @publish="publishPicked"
      @link="publishLink"
      @close="pickerVisible = false"
    />
    <VideoTooLargeDialog
      v-if="tooLarge"
      :file-name="tooLarge.name"
      :size-bytes="tooLarge.size"
      @replace="replaceTooLargeVideo"
      @trim="trimTooLargeVideo"
      @close="tooLarge = null"
    />
    <VideoPlayerFull
      v-if="selectedVideo && (playerSrc || streamSource)"
      :src="playerSrc"
      :stream="streamSource"
      :duration-sec="selectedVideo.durationSec"
      :caption="selectedVideo.caption"
      :liked="likedVideos.has(selectedVideo.q)"
      @close="closePlayer"
      @like="likePlayer"
    />
  </section>
</template>

<style scoped>
/* 画布 .feedtop */
.c-feedtop {
  height: 54px; flex: 0 0 auto; position: relative;
  display: flex; align-items: center; justify-content: center;
  background: var(--topbar-bg);
}
.c-feedtop__title { font-size: var(--font-lg); font-weight: 600; color: var(--text); }
.c-feedtop__back { position: absolute; left: 8px; }
.c-feedtop__cam { position: absolute; right: 8px; }

/* 画布 .feedscroll / .cover */
.c-feedscroll { flex: 1; min-height: 0; overflow-y: auto; background: var(--list-bg); }
.c-cover { height: 210px; position: relative; background: var(--brand-deep-bg); } /* #1063：不要 overflow:hidden，否则压在封面右下、下探 -24px 的头像会被裁掉 */
.c-cover__art, .c-cover__img { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.c-cover__img { object-fit: cover; }
.c-cover__change { position: absolute; top: 10px; right: 12px; z-index: 2; display: inline-flex; align-items: center; gap: 4px; padding: 5px 9px; border: 0; border-radius: 999px; background: rgba(0, 0, 0, .34); color: #fff; font-size: calc(12px * var(--font-scale)); font-family: inherit; line-height: 1; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.c-cover__change:active { background: rgba(0, 0, 0, .5); }
.c-cover__me { position: absolute; z-index: 3; right: 14px; bottom: -24px; display: flex; align-items: flex-end; gap: 8px; }
.c-cover__name { margin-bottom: 30px; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fff; font-size: calc(15px * var(--font-scale)); font-weight: 600; line-height: 1.1; text-shadow: 0 1px 4px rgba(0, 0, 0, .38); }
.c-cover__me img {
  width: 62px; height: 62px; display: block;
  border: 3px solid var(--surface); border-radius: var(--radius-xs);
}

/* 画布 .feedlist / .frow */
.c-feedlist { padding: 34px 12px 12px; }
.c-frow {
  display: flex; gap: 10px; padding: 12px 0;
  border-bottom: 1px solid var(--row-line);
}
.c-favatar {
  flex: 0 0 44px; width: 44px; height: 44px; overflow: hidden;
  border-radius: var(--radius-xs); background: var(--primary-soft);
  display: flex; align-items: center; justify-content: center;
  color: var(--primary); font-weight: 700; font-size: var(--font-md);
}
.c-favatar img, .c-favatar svg { width: 44px; height: 44px; display: block; object-fit: cover; }

.c-fbody { flex: 1; min-width: 0; }
.c-fname { color: var(--link); font-size: calc(15px * var(--font-scale)); font-weight: 600; }
.c-ftext { font-size: calc(15px * var(--font-scale)); color: var(--text); line-height: 1.6; margin: 5px 0 8px; }

.c-fimgs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; max-width: 240px; }
.c-fimg { display: block; }
.c-fimg img, .c-fimg svg {
  width: 100%; aspect-ratio: 1; display: block;
  border-radius: var(--radius-xs); object-fit: cover;
}

.c-fmeta { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; }
.c-ftime { font-size: var(--font-xs); color: var(--text-tertiary); }
.c-fact { display: flex; gap: 14px; }
.c-fact__btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 18px; height: 18px; padding: 0; border: 0; background: transparent;
  color: var(--text-tertiary); cursor: pointer;
}
.c-fact__btn svg { width: 18px; height: 18px; }

/* 画布 .likes：浅底、radius 6、14 号 --link */
.c-likes {
  margin-top: 8px; padding: 8px 10px; border-radius: var(--radius-xs);
  background: var(--primary-soft); color: var(--link);
  font-size: calc(14px * var(--font-scale)); line-height: 1.6;
}

/* 画布 .empty-hint / .eh-title / .eh-sub（#circle-empty 里是 padding-top:56px） */
.c-empty {
  display: flex; flex-direction: column; align-items: center; text-align: center;
  padding: 56px 30px 0; color: var(--text-tertiary);
}
.c-empty svg { margin-bottom: 16px; color: var(--text-tertiary); }
.c-empty__title { font-size: var(--font-md); font-weight: 600; color: var(--text-secondary); margin-bottom: 8px; }
.c-empty__sub { font-size: calc(14px * var(--font-scale)); color: var(--text-tertiary); line-height: 1.7; }
.c-empty__btn { max-width: 260px; margin-top: var(--space-5); }

.nc-circle-card { border: 1px solid var(--border); border-radius: 12px; }

/* 批次2视觉接线 */
.c-feedtop__acts { display: flex; align-items: center; gap: 2px; }
/* 顶栏按钮在 acts 里按横排走，不叠在同一位置 */
.c-feedtop__acts .c-feedtop__cam { position: static; }
.c-videos { display: flex; flex-direction: column; gap: 10px; padding: 12px 12px 0; }
.c-mytools { display: flex; gap: 6px; margin: 2px 0 4px; }
.c-mytools button { padding: 2px 8px; border: 0; border-radius: 6px; background: var(--surface-tint, #f2f3f5); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); font-family: inherit; cursor: pointer; }
.c-mytools button:active { background: var(--primary-soft); color: var(--primary-deep); }
.c-editbox { width: 100%; min-height: 74px; margin: 4px 0 6px; padding: 8px 10px; box-sizing: border-box; border: 1px solid var(--primary); border-radius: 8px; background: var(--surface); color: var(--text); font-family: inherit; font-size: calc(15px * var(--font-scale)); line-height: 1.5; outline: none; resize: vertical; }
.c-editacts { display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 4px; }
.c-editbtn { padding: 5px 12px; border: 1px solid var(--border, #e2e2e7); border-radius: 8px; background: var(--surface); color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); font-family: inherit; cursor: pointer; }
.c-editbtn--primary { border-color: transparent; background: var(--primary); color: #fff; }.c-feed-page { position: relative; }
.c-fab { position: absolute; right: 14px; bottom: calc(64px + var(--safe-bottom, 0px)); z-index: 4; padding: 9px 16px; border: 0; border-radius: 999px; background: var(--primary, #2f6fed); color: #fff; font-size: calc(14px * var(--font-scale)); font-weight: 600; font-family: inherit; box-shadow: 0 6px 18px rgba(47,111,237,.32); cursor: pointer; }
</style>
