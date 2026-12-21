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
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getKV, getProfile, setKV } from '../core/db'
import { loadCirclePosts, fetchCircleInteractions, type CirclePost as CoreCirclePost } from '../core/circle'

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
    time: timeOf(p.createdAt), likes: [], comments: []
  }
}

const localPosts = ref<CirclePost[]>([])
const corePosts = ref<CirclePost[]>([])
const scope = ref<'all' | 'mine'>('all')
const myAvatar = ref('')
const myName = ref('我')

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

onMounted(async () => {
  localPosts.value = await readMine()
  try { await store.refresh() } catch { /* 离线也能看本机内容 */ }
  if (store.myPub) {
    try {
      const prof = await getProfile(store.myPub)
      myAvatar.value = prof?.avatar || ''
      myName.value = (prof?.displayName || '').trim() || '我'
    } catch { /* 读不到就用 logo */ }
  }
  await mergeFromCore()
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

              <div v-if="p.imgs.length" class="pc-moment__imgs">
                <span v-for="(im, i) in p.imgs" :key="i" class="pc-moment__img">
                  <img v-if="im.src" :src="im.src" alt="" />
                  <NcIcon v-else class="pc-moment__imgicon" name="image" :size="24" />
                </span>
              </div>

              <!-- 左时间、右真实点赞人数，整行可点进动态详情 -->
              <div class="pc-moment__meta">
                <span class="pc-moment__time">{{ p.time }}</span>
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
.pc-moment__imgs { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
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
</style>
