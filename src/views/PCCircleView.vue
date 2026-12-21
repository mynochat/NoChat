<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import NcEmptyState from '../components/NcEmptyState.vue'
// PC · 圈子（画布 #pc-circle，01 篇 S39 / §4.2）
//
// 画布口径（S39 明确：PC 圈子是「列表 + 内容」两栏，不套聊天三栏）：
//   图标栏 62（圈子选中）+ 左列表 230（--tabbar-bg，标题「圈子」18-700 --brand-deep，
//   「全部动态」/「我的动态」两行）+ 右内容（顶条 44 标题 + 相机按钮，动态流 padding 15）
//
// 动态数据与手机端同源：本机已发动态 + core 解密的真实好友动态；点赞/评论取真实互动。
// 没有任何示例动态、示例点赞数或伪造同步状态；无数据时走空态。
//
// 窗口按钮只在桌面外壳里出现（§4.5 第 6 条），Web 上整条不渲染。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getKV, getProfile, setKV } from '../core/db'
import { loadCirclePosts, fetchCircleInteractions, resolveCircleImage, saveCircleImageFile, type CirclePost as CoreCirclePost, type CircleVisibility } from '../core/circle'
import { readCircleAuthorSnapshot, saveCircleAuthorSnapshot, readLocalCircleImage } from '../core/circle-media'
import { readMyProfileSnapshot } from '../core/profile-cache'

const router = useRouter()
const store = useAppStore()
const totalUnread = computed(() => Object.values(store.unread || {}).reduce((n, v) => n + (Number(v) || 0), 0))
function badgeText(n: number) { return n > 99 ? '99+' : String(n) }

const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || import.meta.env.BASE_URL + 'nc-logo-vector.svg'

const isDesktopShell = (() => {
  const w = window as unknown as Record<string, unknown>
  return !!(w.__TAURI__ || w.__TAURI_INTERNALS__ || w.__ELECTRON__)
})()

function winAction(kind: 'min' | 'max' | 'close') {
  const w = window as unknown as Record<string, Record<string, any> | undefined>
  try {
    const cur = w.__TAURI__?.window?.getCurrentWindow?.()
    if (cur) {
      if (kind === 'min') cur.minimize()
      else if (kind === 'max') cur.toggleMaximize()
      else cur.close()
      return
    }
    const e = w.__ELECTRON__
    if (e) (kind === 'min' ? e.minimize : kind === 'max' ? e.maximize : e.close)?.()
  } catch { /* 外壳没给这个能力就什么也不做 */ }
}

const POSTS_KEY = 'nochat-circle-posts'
const LOCAL_KEY = 'circle-posts-local'

interface CirclePost {
  id: string
  q?: string
  owner: string
  name: string
  art: string
  text: string
  imgs: { art?: string; src?: string }[]
  media?: CoreCirclePost['media']
  time: string
  likes: string[]
  comments: { owner: string; name: string; text: string }[]
  location?: { lat: number; lng: number; name: string }
  visibility?: CircleVisibility
  visibleTo?: string[]
  remindTo?: string[]
}

/** 本机已发动态：优先 IndexedDB（含图片 dataUrl），兼容旧 localStorage 缓存。 */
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

function timeOf(ts: number): string {
  const ago = Math.max(0, Date.now() - ts)
  if (ago < 60_000) return '刚刚'
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)}分钟前`
  if (ago < 86_400_000) return `${Math.floor(ago / 3_600_000)}小时前`
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** core 解密并验签后的真实动态 → 列表展示形态。保留 media 与作者信息，媒体明文只留本机缓存。 */
function fromCore(p: CoreCirclePost): CirclePost {
  const isMe = p.author === store.myPub
  const c = isMe ? undefined : store.contactList.find(x => x.pubkey === p.author)
  const name = isMe
    ? (myName.value || '我')
    : (c?.remark || c?.profile?.displayName || p.author.slice(0, 8))
  const art = isMe ? (myAvatar.value || '') : (c?.profile?.avatar || '')
  const media = p.media || []
  return {
    id: `core-${p.q}`, q: p.q, owner: p.author, name, art, text: p.text,
    imgs: media.map(m => ({ art: m.blobQ, src: m.thumb || '' })), media,
    time: timeOf(p.createdAt), likes: [], comments: [],
    location: p.location, visibility: p.visibility, visibleTo: p.visibleTo, remindTo: p.remindTo
  }
}

const localPosts = ref<CirclePost[]>([])
const corePosts = ref<CirclePost[]>([])
const scope = ref<'all' | 'mine'>('all')
const myAvatar = ref('')
const myName = ref('我')
const COVER_KEY = 'circle-cover'
const coverSrc = ref('')

const meAvatar = computed(() => myAvatar.value || logoSrc)

/** 按 q 优先、无 q 回退 (作者, 正文) 去重；先到的本机缓存优先，后到的 core 只补空字段。 */
function mergePosts(list: CirclePost[]): CirclePost[] {
  const byQ = new Map<string, number>()
  const byKey = new Map<string, number>()
  const out: CirclePost[] = []
  for (const p of list) {
    if (!p || typeof p.text !== 'string') continue
    const key = `${p.owner}|${p.text}`
    const idx = p.q && byQ.has(p.q) ? byQ.get(p.q) : byKey.get(key)
    if (idx !== undefined) {
      const cur = out[idx]
      out[idx] = {
        ...cur,
        name: cur.name || p.name,
        art: cur.art || p.art,
        imgs: cur.imgs?.length ? cur.imgs : p.imgs,
        media: cur.media?.length ? cur.media : p.media,
        location: cur.location || p.location,
        visibility: cur.visibility || p.visibility,
        visibleTo: cur.visibleTo?.length ? cur.visibleTo : p.visibleTo,
        remindTo: cur.remindTo?.length ? cur.remindTo : p.remindTo,
        likes: cur.likes?.length ? cur.likes : p.likes,
        comments: cur.comments?.length ? cur.comments : p.comments,
        q: cur.q || p.q
      }
      if (out[idx].q) byQ.set(out[idx].q as string, idx)
      continue
    }
    const i = out.push(p) - 1
    if (p.q) byQ.set(p.q, i)
    byKey.set(key, i)
  }
  return out
}

const allPosts = computed<CirclePost[]>(() => mergePosts([...localPosts.value, ...corePosts.value]))
const minePosts = computed<CirclePost[]>(() => allPosts.value.filter(p => !p.owner || p.owner === store.myPub))
const posts = computed<CirclePost[]>(() => (scope.value === 'mine' ? minePosts.value : allPosts.value))

function avatarOf(post: CirclePost): string {
  if (!post.owner || post.owner.startsWith('demo:')) return ''
  if (post.owner === store.myPub) return myAvatar.value || post.art || ''
  return store.contactList.find(c => c.pubkey === post.owner)?.profile?.avatar || post.art || ''
}

function openPost(id: string) { router.push(`/circle/${id}`) }
function goPost() { router.push('/circle/post') }

function gridClass(n: number): string {
  if (n === 1) return 'pc-moment__imgs--1'
  if (n === 2 || n === 4) return 'pc-moment__imgs--2'
  return ''
}
function sourceOf(p: CirclePost): string {
  return !p.owner || p.owner === store.myPub ? '来自本机' : '来自通讯录'
}
function scopeOf(p: CirclePost): string {
  if (p.visibility === 'onlyMe') return '仅自己可见'
  if (p.visibility === 'selected') return `指定 ${p.visibleTo?.length || 0} 人可见`
  return '通讯录朋友可见'
}

const imageViewer = ref<{ src: string; name: string } | null>(null)
async function openImage(p: CirclePost, i: number) {
  const im = p.imgs[i]
  let src = im?.src || ''
  const m = p.media?.[i]
  const q = p.q || (p.id.startsWith('core-') ? p.id.slice(5) : '')
  if (m?.blobQ) {
    try {
      const full = await resolveCircleImage(m, q, 2500)
      if (full) { src = full; im.src = full }
    } catch { /* 原图没到就继续用缩略图 */ }
  }
  if (!src) return
  imageViewer.value = { src, name: p.name || '圈子图片' }
}
function saveViewerImage() {
  const v = imageViewer.value
  if (v) saveCircleImageFile(v.src, `circle-${Date.now()}.jpg`)
}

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

async function hydrateLocalImages(list: CirclePost[]): Promise<void> {
  for (const p of list) {
    const media = p.media || []
    if (!p.imgs?.length && media.length) p.imgs = media.map(m => ({ art: m.blobQ, src: m.thumb || '' }))
    if (!p.imgs?.length) continue
    for (let i = 0; i < p.imgs.length; i++) {
      const im = p.imgs[i]
      const m = media[i]
      if (im.src && !im.src.startsWith('data:image/') && !/^https?:/i.test(im.src)) im.src = ''
      if (!im.src && m?.thumb?.startsWith('data:image/')) im.src = m.thumb
      if (im.src) continue
      const blobQ = m?.blobQ || im.art || ''
      if (!blobQ || blobQ.startsWith('demo:')) continue
      try {
        const local = await readLocalCircleImage(blobQ)
        if (local?.dataUrl) im.src = local.dataUrl
      } catch { /* ignore */ }
    }
  }
}

async function loadMyProfileNow(): Promise<void> {
  const [snap, prof] = await Promise.all([
    readMyProfileSnapshot(),
    store.myPub ? getProfile(store.myPub).catch(() => null) : Promise.resolve(null)
  ])
  const name = (prof?.displayName || snap?.displayName || '').trim() || '我'
  const avatar = prof?.avatar || snap?.avatar || ''
  myName.value = name
  myAvatar.value = avatar
  for (const p of localPosts.value) {
    if (p.owner === store.myPub) { p.name = name; p.art = avatar }
  }
}
async function rememberVisibleAuthors(): Promise<void> {
  for (const p of allPosts.value) {
    if (!p.owner) continue
    if (p.owner === store.myPub) {
      await saveCircleAuthorSnapshot(p.owner, myName.value, myAvatar.value)
      continue
    }
    const c = store.contactList.find(x => x.pubkey === p.owner)
    if (c) await saveCircleAuthorSnapshot(p.owner, c.remark || c.profile?.displayName || p.name, c.profile?.avatar || p.art || '')
  }
}

/** 点赞数只数真实互动名单，不再使用画布给的数字。 */
function likeCountOf(p: CirclePost): number {
  return p.likes?.length || 0
}

async function mergeFromCore(): Promise<void> {
  try {
    const core = await loadCirclePosts()
    if (!core.length) { corePosts.value = []; return }
    let interactions = new Map<string, { likes: string[]; comments: { id: string; from: string; text: string; ts: number }[]; deleted?: boolean }>()
    try { interactions = await fetchCircleInteractions(core) } catch { /* 互动拉取失败不挡主列表 */ }
    const nameOfPub = (pub: string) => {
      if (pub === store.myPub) return '我'
      const c = store.contactList.find(x => x.pubkey === pub)
      return c?.remark || c?.profile?.displayName || pub.slice(0, 8)
    }
    const out: CirclePost[] = []
    const deletedQs = new Set<string>()
    for (const p of core) {
      const act = interactions.get(p.q)
      if (act?.deleted) { deletedQs.add(p.q); continue }
      const item = fromCore(p)
      if (act) {
        item.likes = act.likes.map(nameOfPub)
        item.comments = act.comments.map(c => ({ owner: c.from, name: nameOfPub(c.from), text: c.text }))
      }
      out.push(item)
    }
    corePosts.value = out
    // 本机已发 + 朋友动态统一落本机缓存：刷新/重开仍在，本设备也作为分发点缓存
    const merged = mergePosts([
      ...localPosts.value.filter(p => !(p.q && deletedQs.has(p.q))),
      ...out
    ])
    localPosts.value = merged
    try { await setKV(LOCAL_KEY, merged.slice(0, 100)) } catch { /* 配额不足不挡展示 */ }
  } catch {
    corePosts.value = []
    // 离线时本机即时缓存照常显示，不拿示例数据补位
  }
}

async function onProfileUpdated() {
  await loadMyProfileNow()
  await applyAuthorSnapshots(localPosts.value)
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
  const [savedCover, local] = await Promise.all([
    getKV<string>(COVER_KEY).catch(() => ''),
    readMine()
  ])
  if (typeof savedCover === 'string' && savedCover.startsWith('data:image/')) coverSrc.value = savedCover
  localPosts.value = local
  await loadMyProfileNow()
  await applyAuthorSnapshots(localPosts.value)
  void hydrateLocalImages(localPosts.value)
  window.addEventListener('nochat:profile-updated', onProfileUpdated)
  window.addEventListener('nochat:sync-applied', onSyncApplied)
  // 网络刷新不阻塞本地封面/头像/昵称/图片
  void (async () => {
    try { await store.refresh() } catch { /* 离线也能看本机内容 */ }
    await loadMyProfileNow()
    await applyAuthorSnapshots(localPosts.value)
    await rememberVisibleAuthors()
    await mergeFromCore()
    await hydrateLocalImages(localPosts.value)
  })()
})

onUnmounted(() => {
  window.removeEventListener('nochat:profile-updated', onProfileUpdated)
  window.removeEventListener('nochat:sync-applied', onSyncApplied)
})
</script>

<template>
  <section class="pc">
    <div v-if="isDesktopShell" class="pc-win">
      <img class="pc-win__logo" :src="logoSrc" alt="" />
      <span class="pc-win__title">NoChat · 圈子</span>
      <span class="pc-win__btns">
        <button class="pc-win__btn" aria-label="最小化" @click="winAction('min')">
          <NcIcon name="chevron-right" :size="14" class="pc-win__min" />
        </button>
        <button class="pc-win__btn" aria-label="最大化" @click="winAction('max')">
          <NcIcon name="monitor" :size="13" />
        </button>
        <button class="pc-win__btn pc-win__btn--close" aria-label="关闭" @click="winAction('close')">
          <NcIcon name="x" :size="14" />
        </button>
      </span>
    </div>

    <div class="pc__body">
      <nav class="pc-rail" aria-label="主导航">
        <img class="pc-rail__logo" :src="logoSrc" alt="NoChat" />
        <button class="pc-rail__item" title="消息" @click="router.push('/pc')">
          <NcIcon name="message-square" :size="19" />
          <span v-if="totalUnread" class="nc-badge pc-rail__badge">{{ badgeText(totalUnread) }}</span>
        </button>
        <button class="pc-rail__item" title="通讯录" @click="router.push('/pc/contacts')">
          <NcIcon name="users" :size="19" />
        </button>
        <button class="pc-rail__item pc-rail__item--on" title="发现">
          <NcIcon name="circle" :size="19" />
        </button>
        <button class="pc-rail__item" title="我" @click="router.push('/me')">
          <NcIcon name="user" :size="19" />
        </button>
      </nav>

      <!-- 左列表 230 -->
      <aside class="pc-list">
        <div class="pc-circle-card">
          <div class="pc-circle-cover" :class="{ 'has-cover': !!coverSrc }">
            <img v-if="coverSrc" :src="coverSrc" alt="圈子封面" />
          </div>
          <div class="pc-circle-me">
            <span class="pc-circle-av">
              <img v-if="myAvatar" :src="myAvatar" alt="" />
              <NcIcon v-else name="user" :size="18" />
            </span>
            <span class="pc-circle-name">{{ myName }}</span>
          </div>
        </div>
        <div class="pc-list__title">圈子</div>
        <button class="pc-cell" :class="{ 'pc-cell--on': scope === 'all' }" @click="scope = 'all'">
          <span class="pc-cell__label">全部动态</span>
          <span class="pc-cell__count">{{ allPosts.length }}</span>
        </button>
        <button class="pc-cell" :class="{ 'pc-cell--on': scope === 'mine' }" @click="scope = 'mine'">
          <span class="pc-cell__label">我的动态</span>
          <span class="pc-cell__count">{{ minePosts.length }}</span>
        </button>
      </aside>

      <!-- 右内容 -->
      <main class="pc-feed">
        <header class="pc-feed__top">
          <span class="pc-feed__title">{{ scope === 'mine' ? '我的动态' : '全部动态' }}</span>
          <button class="pc-feed__cam" aria-label="发圈子" @click="goPost">
            <NcIcon name="plus" :size="19" />
          </button>
        </header>

        <div class="pc-feed__scroll">
          <NcEmptyState
            v-if="!posts.length"
            class="pc-feed__empty"
            icon="inbox"
            :title="scope === 'mine' ? '你还没发过动态' : '这里还没有动态'"
            action-label="发一条动态"
            @action="goPost"
          />

          <article v-for="p in posts" :key="p.id" class="pc-moment" role="button" tabindex="0"
            @click="openPost(p.id)" @keyup.enter="openPost(p.id)">
            <span class="pc-moment__av">
              <img v-if="avatarOf(p)" :src="avatarOf(p)" :alt="p.name" />
              <img v-else-if="p.owner === store.myPub && meAvatar" :src="meAvatar" alt="" />
              <template v-else>{{ p.name.slice(0, 1) }}</template>
            </span>

            <div class="pc-moment__body">
              <div class="pc-moment__name">{{ p.name }}</div>
              <div class="pc-moment__text">{{ p.text }}</div>

              <div v-if="p.location?.name" class="pc-moment__extra"><NcIcon name="location" :size="12" /> {{ p.location.name }}</div>
              <div v-if="p.visibility === 'onlyMe' || p.visibility === 'selected'" class="pc-moment__extra">{{ scopeOf(p) }}</div>
              <div v-if="p.imgs.length" class="pc-moment__imgs" :class="gridClass(p.imgs.length)">
                <button v-for="(im, i) in p.imgs" :key="i" type="button" class="pc-moment__img" :aria-label="'查看大图 ' + (i + 1)" @click.stop="openImage(p, i)">
                  <img v-if="im.src" :src="im.src" alt="" />
                  <NcIcon v-else class="pc-moment__imgicon" name="image" :size="24" />
                </button>
              </div>

              <!-- 左时间/来源、右真实点赞人数，整行可点进动态详情 -->
              <div class="pc-moment__meta">
                <span class="pc-moment__time">{{ p.time }} · {{ sourceOf(p) }}</span>
                <span class="pc-moment__like"><NcIcon name="heart" :size="14" /> {{ likeCountOf(p) }}</span>
              </div>
            </div>
          </article>

          <div class="pc-feed__foot">
            <NcIcon name="lock" :size="13" /> 动态只发送给通讯录里的人，没有推荐算法。
          </div>
        </div>
      </main>
    </div>
    <div v-if="imageViewer" class="pc-viewer" @click.self="imageViewer = null">
      <div class="pc-viewer__bar">
        <span>{{ imageViewer.name }}</span>
        <span class="pc-viewer__acts">
          <button type="button" aria-label="保存图片" @click="saveViewerImage"><NcIcon name="download" :size="18" /> 保存</button>
          <button type="button" aria-label="关闭大图" @click="imageViewer = null"><NcIcon name="x" :size="20" /></button>
        </span>
      </div>
      <img class="pc-viewer__img" :src="imageViewer.src" alt="查看大图" />
    </div>
  </section>
</template>

<style scoped>
.pc-win {
  flex: 0 0 38px; height: 38px; display: flex; align-items: center; gap: 8px;
  padding: 0 10px; background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.pc-win__logo { width: 19px; height: 19px; border-radius: 8px; display: block; }
.pc-win__title { font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-win__btns { margin-left: auto; display: flex; align-items: center; color: var(--text-secondary); }
.pc-win__btn {
  width: 36px; height: 28px; display: flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: inherit; border-radius: 8px; cursor: pointer;
  transition: background .14s ease, color .14s ease;
}
.pc-win__btn:hover { background: var(--search-bg); color: var(--text); }
.pc-win__btn--close { color: var(--danger); }
.pc-win__btn--close:hover { background: var(--danger-soft); }

.pc { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface); overflow: hidden; }
.pc__body { flex: 1; min-height: 0; display: flex; }

.pc-rail {
  flex: 0 0 62px; display: flex; flex-direction: column; align-items: center;
  gap: 8px; padding: 12px 0;
  background: var(--topbar-bg); border-right: 1px solid var(--border);
}
.pc-rail__logo { width: 30px; height: 30px; border-radius: 8px; margin-bottom: 4px; display: block; }
.pc-rail__item {
  position: relative;
  width: 42px; height: 38px; border: 0; border-radius: 12px; background: transparent;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-secondary); cursor: pointer; transition: background .14s ease, color .14s ease;
}
.pc-rail__item:hover { background: var(--search-bg); color: var(--text); }
.pc-rail__badge { position: absolute; top: 2px; right: 2px; min-width: 18px; height: 18px; padding: 0 5px; background: var(--danger); color: #fff; font-size: calc(11px * var(--font-scale)); }
.pc-win__min { transform: rotate(90deg); }
.pc-rail__item--on { color: var(--primary); background: var(--primary-soft); }
.pc-rail__item--on:hover { color: var(--primary); background: var(--primary-soft); }

/* 左列表 230 */
.pc-list {
  flex: 0 0 230px; min-width: 0; display: flex; flex-direction: column;
  background: var(--tabbar-bg); border-right: 1px solid var(--border); overflow: hidden;
}
.pc-list__title { padding: 16px; font-size: calc(18px * var(--font-scale)); font-weight: 700; color: var(--primary-deep); }

.pc-cell {
  width: 100%; display: flex; align-items: center; gap: 12px;
  padding: 12px 15px; min-height: 50px;
  border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); font-size: calc(15px * var(--font-scale)); color: var(--text);
  font-family: inherit; text-align: left; cursor: pointer;
  transition: background .14s ease;
}
.pc-cell:hover { background: var(--surface-tint); }
.pc-cell--on { background: var(--primary-soft); }
.pc-cell--on:hover { background: var(--primary-soft); }
.pc-cell__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-cell__count { flex: 0 0 auto; font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary); }

/* 右内容 */
.pc-feed { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--surface); }
.pc-feed__top {
  flex: 0 0 44px; height: 44px; display: flex; align-items: center; gap: 8px;
  padding: 0 16px; background: var(--topbar-bg); border-bottom: 1px solid var(--border);
}
.pc-feed__title { flex: 1; min-width: 0; font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-feed__cam {
  flex: 0 0 auto; width: 32px; height: 32px; border: 0; border-radius: 8px;
  background: transparent; color: var(--text-secondary); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background .14s ease, color .14s ease;
}
.pc-feed__cam:hover { background: var(--search-bg); color: var(--text); }
.pc-feed__scroll { flex: 1; min-height: 0; overflow-y: auto; }
.pc-feed__empty { padding-top: 56px; }
.pc-feed__foot { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 14px 12px 20px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }

.pc-moment {
  display: flex; gap: 11px; padding: 15px 13px;
  border-bottom: 1px solid var(--row-line); background: var(--surface);
  cursor: pointer; transition: background .14s ease;
}
.pc-moment:hover { background: var(--surface-tint); }
.pc-moment__av {
  flex: 0 0 42px; width: 42px; height: 42px; border-radius: 8px; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--primary); font-weight: 700; font-size: calc(15px * var(--font-scale));
}
.pc-moment__av img, .pc-moment__av svg { width: 100%; height: 100%; object-fit: cover; display: block; }
.pc-moment__body { flex: 1; min-width: 0; }
.pc-moment__name { font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--link); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-moment__text { font-size: calc(15px * var(--font-scale)); line-height: 1.6; color: var(--text); margin-top: 5px; overflow-wrap: anywhere; }
.pc-moment__extra { display: flex; align-items: center; gap: 4px; margin-top: 6px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.pc-moment__imgs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.pc-moment__imgs--1 .pc-moment__img, .pc-moment__imgs--2 .pc-moment__img { flex-basis: 110px; width: 110px; height: 110px; }
.pc-moment__img { padding: 0; cursor: zoom-in; }
.pc-viewer { position: fixed; inset: 0; z-index: 1000; background: rgba(0, 0, 0, .92); display: flex; flex-direction: column; align-items: center; justify-content: center; }
.pc-viewer__bar { position: absolute; top: 0; left: 0; right: 0; height: 50px; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; color: #fff; font-size: calc(14px * var(--font-scale)); }
.pc-viewer__acts { display: flex; align-items: center; gap: 14px; }
.pc-viewer__acts button { display: inline-flex; align-items: center; gap: 5px; padding: 6px 8px; border: 0; border-radius: 8px; background: rgba(255,255,255,.12); color: #fff; font-family: inherit; font-size: calc(13px * var(--font-scale)); cursor: pointer; }
.pc-viewer__img { max-width: 100%; max-height: calc(100% - 70px); object-fit: contain; display: block; }
.pc-moment__img { flex: 0 0 74px; width: 74px; height: 74px; border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center; background: var(--bg-subtle); border: 1px solid var(--border); color: var(--text-tertiary); }
.pc-moment__img img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pc-moment__imgicon { width: 24px; height: 24px; }
.pc-moment__meta { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 9px; }
.pc-moment__time { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.pc-moment__like { display: inline-flex; align-items: center; gap: 4px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); white-space: nowrap; }

/* 响应式：≥900 两栏；760–899 列表收窄；<760 单栏 */
@media (max-width: 899px) {
  .pc-list { flex: 0 0 180px; }
}
@media (max-width: 759px) {
  .pc-list { display: none; }
}

.pc-circle-card { margin: 12px 12px 4px; border-radius: 12px; overflow: hidden; border: 1px solid var(--border); background: var(--surface); }
.pc-circle-cover { height: 92px; background: linear-gradient(135deg, #dfeaff 0%, #9db8e6 55%, #5f7fb3 100%); position: relative; overflow: hidden; }
.pc-circle-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pc-circle-me { display: flex; align-items: center; gap: 8px; padding: 0 10px 10px; margin-top: -18px; position: relative; }
.pc-circle-av { width: 40px; height: 40px; flex: 0 0 40px; border-radius: 10px; overflow: hidden; background: var(--primary-soft); color: var(--primary); display: grid; place-items: center; border: 2px solid var(--surface); box-shadow: 0 2px 8px rgba(0,0,0,.12); }
.pc-circle-av img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pc-circle-name { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-top: 16px; }
</style>
