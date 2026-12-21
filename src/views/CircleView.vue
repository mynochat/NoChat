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
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getProfile, getKV, setKV } from '../core/db'
import { readMyProfileSnapshot } from '../core/profile-cache'
import { loadCirclePosts, fetchCircleInteractions, readLocalPosts, tombstoneCirclePost, publishCirclePost, resolveCircleImage, saveCircleImageFile, type CirclePost as CoreCirclePost, type CircleVisibility } from '../core/circle'
import { readCircleAuthorSnapshot, saveCircleAuthorSnapshot, readLocalCircleImage } from '../core/circle-media'
import { syncSetting } from '../core/sync'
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
  /** 协议媒体元数据（不丢 media，含 blobQ/size/w/h） */
  media?: CoreCirclePost['media']
  time: string
  likes: string[]
  comments: { owner: string; name: string; text: string }[]
  location?: { lat: number; lng: number; name: string }
  visibility?: CircleVisibility
  visibleTo?: string[]
  remindTo?: string[]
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

/** core 解密后的真实动态 → 列表展示形态。保留 media 与作者资料；媒体明文只留本机缓存，远端不展示伪造图片。 */
function fromCore(p: CoreCirclePost): CirclePost {
  const isMe = p.author === store.myPub
  const c = isMe ? undefined : store.contactList.find(x => x.pubkey === p.author)
  const name = isMe
    ? (myName.value || '我')
    : (c?.remark || c?.profile?.displayName || p.author.slice(0, 8))
  const art = isMe ? (myAvatar.value || '') : (c?.profile?.avatar || '')
  const ago = Date.now() - p.createdAt
  const time = ago < 60_000 ? t('time.justNow')
    : ago < 3_600_000 ? t('time.minutesAgo', { n: Math.floor(ago / 60_000) })
    : ago < 86_400_000 ? t('time.hoursAgo', { n: Math.floor(ago / 3_600_000) })
    : (() => { const d = new Date(p.createdAt); const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; return t('time.monthDay', { m: d.getMonth() + 1, d: d.getDate(), time }) })()
  const media = p.media || []
  return {
    id: `core-${p.q}`, q: p.q, owner: p.author, name, art, text: p.text,
    imgs: media.map(m => ({ art: m.blobQ, src: m.thumb || '' })), media, time, likes: [], comments: [],
    location: p.location, visibility: p.visibility, visibleTo: p.visibleTo, remindTo: p.remindTo
  }
}

/** 本机缓存先显示；再从 core 聚合 relay 动态，按 q 优先、无 q 回退 (作者,正文) 去重，并把真实动态写回本机缓存。 */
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
    const base = mine.value.slice()
    const byQ = new Map<string, number>()
    const byKey = new Map<string, number>()
    base.forEach((p, i) => {
      if (p.q) byQ.set(p.q, i)
      byKey.set(`${p.owner}|${p.text}`, i)
    })
    const deletedQs = new Set<string>()
    const fresh: CirclePost[] = []
    for (const p of core) {
      const act = inter.get(p.q)
      if (act?.deleted) deletedQs.add(p.q)
      if (act?.deleted) continue
      const item = fromCore(p)
      if (act) {
        item.likes = act.likes.map(nameOfPub)
        item.comments = act.comments.map(c => ({ owner: c.from, name: nameOfPub(c.from), text: c.text }))
      }
      const idx = byQ.get(p.q) ?? byKey.get(`${item.owner}|${item.text}`)
      if (idx !== undefined) {
        const cur = base[idx]
        // 本机缓存优先：保留已压缩的图片 dataUrl、头像、昵称与时间，core 只补本机缺的字段
        base[idx] = {
          ...cur,
          q: cur.q || p.q,
          name: (cur.owner === store.myPub && (!cur.name || cur.name === '我'))
            ? (item.name || cur.name)
            : (cur.name || item.name),
          art: cur.art || item.art,
          imgs: cur.imgs.length ? cur.imgs : item.imgs,
          media: cur.media?.length ? cur.media : item.media,
          location: cur.location || item.location,
          visibility: cur.visibility || item.visibility,
          visibleTo: cur.visibleTo?.length ? cur.visibleTo : item.visibleTo,
          remindTo: cur.remindTo?.length ? cur.remindTo : item.remindTo,
          likes: item.likes.length ? item.likes : cur.likes,
          comments: item.comments.length ? item.comments : cur.comments
        }
      } else {
        fresh.push(item)
      }
    }
    mine.value = [...base.filter(p => !(p.q && deletedQs.has(p.q))), ...fresh]
    // 自己的动态 + 朋友动态（元数据/分片）都落本机缓存：刷新/重开仍在，本设备也是分发点
    try { await setKV(LOCAL_KEY, mine.value.slice(0, 100)) } catch { /* 缓存写失败不挡展示 */ }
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
function shrinkCoverImage(img: HTMLImageElement, maxW: number, quality: number): string {
  const scale = Math.min(1, maxW / Math.max(img.width || img.naturalWidth || 1, img.height || img.naturalHeight || 1))
  const w = Math.max(1, Math.round((img.width || img.naturalWidth || 1) * scale))
  const h = Math.max(1, Math.round((img.height || img.naturalHeight || 1) * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画布不可用')
  ctx.drawImage(img, 0, 0, w, h)
  return canvas.toDataURL('image/jpeg', quality)
}
function shrinkCoverTo(file: File, maxW: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取失败'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('解码失败'))
      img.onload = () => { try { resolve(shrinkCoverImage(img, maxW, quality)) } catch (e) { reject(e) } }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}
function shrinkCover(file: File): Promise<string> { return shrinkCoverTo(file, 1080, 0.84) }
function shrinkCoverDataUrl(dataUrl: string, maxW: number, quality: number): Promise<string> {
  return new Promise(resolve => {
    const img = new Image()
    img.onerror = () => resolve(dataUrl)
    img.onload = () => { try { resolve(shrinkCoverImage(img, maxW, quality)) } catch { resolve(dataUrl) } }
    img.src = dataUrl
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
    // 同步给同号 PC/平板：用小尺寸副本避免把大图塞进中继事件。
    const syncUrl = await shrinkCoverTo(file, 480, 0.62).catch(() => dataUrl)
    syncSetting('circleCover', syncUrl)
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
  let newQ = ''
  try {
    const r = await publishCirclePost({ text })
    if (r.ack?.status === 'failed') {
      // 发布失败：本机不改、不发旧帖墓碑，不能假装已修改
      flashVideo('修改失败，请重试')
      return
    }
    newQ = r.q || ''
  } catch {
    flashVideo('修改失败，请重试')
    return
  }
  if (oldQ && oldQ !== newQ) {
    try { await tombstoneCirclePost(oldQ) } catch { /* 旧帖墓碑失败不挡新内容展示 */ }
  }
  const note = newQ ? '' : '（未确认送达，稍后重发）'
  const patch = (x: CirclePost): CirclePost =>
    x.id === p.id
      ? {
          ...x, text, q: newQ || x.q, time: t('time.justNow'),
          name: (x.name && x.name !== '我') ? x.name : myName.value,
          art: x.art || myAvatar.value
        }
      : x
  let saved = true
  try {
    const list = await readMine()
    const next = list.some(x => x.id === p.id) ? list.map(patch) : [patch(p), ...list]
    await setKV(LOCAL_KEY, next)
  } catch { saved = false }
  mine.value = mine.value.some(x => x.id === p.id) ? mine.value.map(patch) : [patch(p), ...mine.value]
  editingId.value = ''
  editText.value = ''
  flashVideo(saved ? `已修改${note}` : `已修改${note}，但本机缓存写入失败`)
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
  if (post.owner === store.myPub) return myAvatar.value || post.art || ''
  return store.contactList.find(c => c.pubkey === post.owner)?.profile?.avatar || post.art || ''
}

function openPost(id: string) { router.push(`/circle/${id}`) }
function goPost() { router.push('/circle/post') }

/** 微信式九宫格：1 张大图、2/4 张两列，其余三列。 */
function gridClass(n: number): string {
  if (n === 1) return 'c-fimgs--1'
  if (n === 2 || n === 4) return 'c-fimgs--2'
  return ''
}
function sourceOf(p: CirclePost): string {
  return p.owner === store.myPub ? '来自本机' : '来自通讯录'
}
function scopeOf(p: CirclePost): string {
  if (p.visibility === 'onlyMe') return '仅自己可见'
  if (p.visibility === 'selected') return `指定 ${p.visibleTo?.length || 0} 人可见`
  return '通讯录朋友可见'
}

const imageViewer = ref<{ src: string; name: string } | null>(null)
/** 点缩略图才取原图：本机快照优先，未命中时用媒体 key 从 q 下载；失败仍显示缩略图。 */
async function openImage(p: CirclePost, i: number) {
  const im = p.imgs[i]
  let src = im?.src || ''
  const m = p.media?.[i]
  const postQ = p.q || (p.id.startsWith('core-') ? p.id.slice(5) : '')
  if (m?.blobQ) {
    try {
      const full = await resolveCircleImage(m, postQ, 2500)
      if (full) { src = full; im.src = full }
    } catch { /* 原图没到就继续用缩略图 */ }
  }
  if (!src) { flashVideo('原图尚未到达，稍后重试'); return }
  imageViewer.value = { src, name: p.name || '圈子图片' }
}
function saveViewerImage() {
  const v = imageViewer.value
  if (!v) return
  flashVideo(saveCircleImageFile(v.src, `circle-${Date.now()}.jpg`) ? '已保存图片' : '当前环境不支持保存')
}

/** 作者头像/昵称也走本机快照：列表先渲染快照，网络资料只做校正后回写快照。 */
async function applyAuthorSnapshots(list: CirclePost[]): Promise<void> {
  await Promise.all(list.map(async p => {
    if (!p.owner) return
    if (p.owner === store.myPub) {
      if (myName.value) p.name = myName.value
      if (myAvatar.value) p.art = myAvatar.value
      return
    }
    const snap = await readCircleAuthorSnapshot(p.owner)
    if (!snap) return
    p.name = snap.name || p.name
    p.art = snap.avatar || p.art
  }))
}

/** 缩略图缺失时，直接用本机原图快照回填（自己是自己的分发点，不等网络）。 */
async function hydrateLocalImages(list: CirclePost[]): Promise<void> {
  for (const p of list) {
    const media = p.media || []
    if (!p.imgs?.length && media.length) p.imgs = media.map(m => ({ art: m.blobQ, src: m.thumb || '' }))
    if (!p.imgs?.length) continue
    for (let i = 0; i < p.imgs.length; i++) {
      const im = p.imgs[i]
      const m = media[i]
      // 旧缓存可能被写成 blobQ 哈希或空串：先判有效再回填，不能让坏 src 继续显示裂图。
      if (im.src && !im.src.startsWith('data:image/') && !/^https?:/i.test(im.src)) im.src = ''
      if (!im.src && m?.thumb?.startsWith('data:image/')) im.src = m.thumb
      if (im.src) continue
      const blobQ = m?.blobQ || im.art || ''
      if (!blobQ || blobQ.startsWith('demo:')) continue
      try {
        const local = await readLocalCircleImage(blobQ)
        if (local?.dataUrl) im.src = local.dataUrl
      } catch { /* 单张失败不挡列表 */ }
    }
  }
}

/** 先读本机资料（IndexedDB 快照 + profiles），返回后立即刷新头和所有自己的动态。 */
async function loadMyProfileNow(): Promise<void> {
  const [snap, prof] = await Promise.all([
    readMyProfileSnapshot(),
    store.myPub ? getProfile(store.myPub).catch(() => null) : Promise.resolve(null)
  ])
  const name = (prof?.displayName || snap?.displayName || '').trim() || '我'
  const avatar = prof?.avatar || snap?.avatar || ''
  myName.value = name
  myAvatar.value = avatar
  for (const p of mine.value) {
    if (p.owner === store.myPub) { p.name = name; p.art = avatar }
  }
}
async function rememberVisibleAuthors(): Promise<void> {
  for (const p of mine.value) {
    if (!p.owner) continue
    if (p.owner === store.myPub) {
      await saveCircleAuthorSnapshot(p.owner, myName.value, myAvatar.value)
      continue
    }
    const c = store.contactList.find(x => x.pubkey === p.owner)
    if (c) await saveCircleAuthorSnapshot(p.owner, c.remark || c.profile?.displayName || p.name, c.profile?.avatar || p.art || '')
  }
}

async function onProfileUpdated() {
  await loadMyProfileNow()
  await applyAuthorSnapshots(mine.value)
  await rememberVisibleAuthors()
}
async function onSyncApplied() {
  await loadMyProfileNow()
  try {
    const c = await getKV<string>(COVER_KEY)
    if (typeof c === 'string' && c.startsWith('data:image/')) coverSrc.value = c
  } catch { /* ignore */ }
}

onMounted(async () => {
  // 第一帧先读本机缓存 + 资料快照 + 封面，不等任何网络。
  const [savedCover, localList] = await Promise.all([
    getKV<string>(COVER_KEY).catch(() => ''),
    readMine()
  ])
  if (typeof savedCover === 'string' && savedCover.startsWith('data:image/')) {
    coverSrc.value = savedCover
    // 老版本只存了本机封面：用 480px 小图补同步给 PC/平板，避免重开仍看不到封面。
    void shrinkCoverDataUrl(savedCover, 480, 0.62).then(small => { if (small) syncSetting('circleCover', small) }).catch(() => {})
  }
  mine.value = localList
  await loadMyProfileNow()
  await applyAuthorSnapshots(mine.value)
  void hydrateLocalImages(mine.value)
  window.addEventListener('nochat:profile-updated', onProfileUpdated)
  window.addEventListener('nochat:sync-applied', onSyncApplied)

  // 网络刷新放后台：绝不阻塞头像/昵称/封面出现。
  void (async () => {
    try { await store.refresh() } catch { /* 离线也能看本机内容 */ }
    await loadMyProfileNow()
    await applyAuthorSnapshots(mine.value)
    await rememberVisibleAuthors()
    await mergeFromCore()
    await hydrateLocalImages(mine.value)
    void loadVideos()
  })()
})

onUnmounted(() => {
  window.removeEventListener('nochat:profile-updated', onProfileUpdated)
  window.removeEventListener('nochat:sync-applied', onSyncApplied)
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
    <button type="button" class="c-feedcam" aria-label="相机" @click="goPost">
      <NcIcon name="camera" :size="22" />
    </button>
    <div class="c-feedscroll">
      <!-- 画布 .cover：平涂山景，不使用渐变 -->
      <div class="c-cover" :class="{ 'c-cover--custom': !!coverSrc }">
        <img v-if="coverSrc" class="c-cover__img" :src="coverSrc" alt="圈子封面" />
        <button type="button" class="c-cover__change" aria-label="更换封面" @click="pickCover">
          <NcIcon name="image" :size="14" /> 换封面
        </button>
        <input ref="coverInput" type="file" accept="image/*" class="nc-u-hidden" @change="onCoverPick" />
        <div v-show="!coverSrc" class="c-cover__art" aria-hidden="true">
          <span class="c-cover__sun"></span>
          <span class="c-cover__layer c-cover__layer--far"></span>
          <span class="c-cover__layer c-cover__layer--mid"></span>
          <span class="c-cover__layer c-cover__layer--near"></span>
        </div>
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
            <div v-if="p.location?.name" class="c-floc"><NcIcon name="location" :size="12" /> {{ p.location.name }}</div>
            <div v-if="p.visibility === 'onlyMe' || p.visibility === 'selected'" class="c-fscope">{{ scopeOf(p) }}</div>
            <div v-if="p.imgs.length" class="c-fimgs" :class="gridClass(p.imgs.length)">
              <button v-for="(im, i) in p.imgs" :key="i" type="button" class="c-fimg" :aria-label="'查看大图 ' + (i + 1)" @click="openImage(p, i)">
                <img v-if="im.src" :src="im.src" alt="" />
                <NcIcon v-else name="image" :size="54" />
              </button>
            </div>

            <div v-if="p.owner === store.myPub && editingId !== p.id" class="c-mytools">
              <button type="button" @click="startEdit(p)">编辑</button>
              <button type="button" @click="deleteMyPost(p)">删除</button>
            </div>
            <div class="c-fmeta">
              <span class="c-ftime">{{ p.time }} · {{ sourceOf(p) }}</span>
              <span class="c-fact">
                <button class="c-fact__btn" aria-label="查看动态与点赞" @click="openPost(p.id)">
                  <NcIcon name="heart" :size="18" />
                </button>
                <button class="c-fact__btn" aria-label="查看评论" @click="openPost(p.id)">
                  <NcIcon name="message-square" :size="18" />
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
        :action-label="t('circle.empty.postFirst')"
        @action="goPost"
      />
    </div>
    <div v-if="imageViewer" class="c-viewer" @click.self="imageViewer = null">
      <div class="c-viewer__bar">
        <span>{{ imageViewer.name }}</span>
        <span class="c-viewer__acts">
          <button type="button" aria-label="保存图片" @click="saveViewerImage"><NcIcon name="download" :size="18" /> 保存</button>
          <button type="button" aria-label="关闭大图" @click="imageViewer = null"><NcIcon name="x" :size="20" /></button>
        </span>
      </div>
      <img class="c-viewer__img" :src="imageViewer.src" alt="查看大图" />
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
.c-feed-page { position: relative; }
.c-feedcam { position: absolute; top: 10px; right: 12px; z-index: 5; width: 34px; height: 34px; border: 0; border-radius: 10px; background: transparent; color: var(--text-secondary); display: flex; align-items: center; justify-content: center; cursor: pointer; }
.c-feedcam:hover { background: var(--search-bg); color: var(--text); }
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
.c-cover__art { overflow: hidden; background: #EAF1FF; }
.c-cover__sun { position: absolute; left: 76.9%; top: 26.7%; width: 84px; height: 84px; transform: translate(-50%, -50%); border-radius: 50%; background: #FFF3D6; opacity: .32; }
.c-cover__sun::after { content: ''; position: absolute; left: 50%; top: 50%; width: 46px; height: 46px; transform: translate(-50%, -50%); border-radius: 50%; background: #FFD98A; }
.c-cover__layer { position: absolute; left: 0; right: 0; bottom: 0; }
.c-cover__layer--far { height: 58%; background: #BFD2F0; opacity: .92; clip-path: polygon(0 74%, 17% 48%, 31% 58%, 42% 22%, 54% 44%, 62% 30%, 77% 52%, 93% 32%, 100% 28%, 100% 100%, 0 100%); }
.c-cover__layer--mid { height: 42%; background: #7E9CC9; opacity: .96; clip-path: polygon(0 66%, 19% 43%, 31% 57%, 43% 26%, 54% 52%, 66% 36%, 79% 60%, 91% 45%, 100% 52%, 100% 100%, 0 100%); }
.c-cover__layer--near { height: 22%; background: #3E5D86; clip-path: polygon(0 58%, 19% 34%, 31% 54%, 45% 22%, 58% 52%, 69% 36%, 82% 58%, 100% 42%, 100% 100%, 0 100%); }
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
.c-fimgs--1 { grid-template-columns: minmax(0, 180px); }
.c-fimgs--2 { grid-template-columns: repeat(2, minmax(0, 116px)); }
.c-fimgs .c-fimg { padding: 0; border: 0; background: transparent; cursor: zoom-in; }
.c-floc, .c-fscope { display: flex; align-items: center; gap: 4px; margin-top: 6px; font-size: var(--font-xs); color: var(--text-tertiary); }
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

.c-viewer { position: fixed; inset: 0; z-index: 1000; background: rgba(0, 0, 0, .92); display: flex; flex-direction: column; align-items: center; justify-content: center; }
.c-viewer__bar { position: absolute; top: 0; left: 0; right: 0; height: 50px; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; color: #fff; font-size: calc(14px * var(--font-scale)); }
.c-viewer__acts { display: flex; align-items: center; gap: 14px; }
.c-viewer__acts button { display: inline-flex; align-items: center; gap: 5px; padding: 6px 8px; border: 0; border-radius: 8px; background: rgba(255,255,255,.12); color: #fff; font-family: inherit; font-size: calc(13px * var(--font-scale)); cursor: pointer; }
.c-viewer__img { max-width: 100%; max-height: calc(100% - 70px); object-fit: contain; display: block; }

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
