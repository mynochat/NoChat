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
import { getKV, getProfile } from '../core/db'
import { loadCirclePosts, fetchCircleInteractions, type CirclePost as CoreCirclePost } from '../core/circle'

const router = useRouter()
const store = useAppStore()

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

/** core 解密并验签后的真实动态 → 列表展示形态。媒体明文只留本机缓存，远端不展示伪造图片。 */
function fromCore(p: CoreCirclePost): CirclePost {
  const c = store.contactList.find(x => x.pubkey === p.author)
  const name = p.author === store.myPub ? '我'
    : (c?.remark || c?.profile?.displayName || p.author.slice(0, 8))
  return {
    id: `core-${p.q}`, q: p.q, owner: p.author, name, art: '', text: p.text,
    imgs: [], time: timeOf(p.createdAt), likes: [], comments: []
  }
}

const localPosts = ref<CirclePost[]>([])
const corePosts = ref<CirclePost[]>([])
const scope = ref<'all' | 'mine'>('all')
const myAvatar = ref('')

const meAvatar = computed(() => myAvatar.value || logoSrc)

/** 按 (作者, 正文) 去重：本机即时缓存与 core 回显不重复展示。 */
function mergePosts(list: CirclePost[]): CirclePost[] {
  const seen = new Set<string>()
  const out: CirclePost[] = []
  for (const p of list) {
    if (!p || typeof p.text !== 'string') continue
    const key = `${p.owner}|${p.text}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

const allPosts = computed<CirclePost[]>(() => mergePosts([...localPosts.value, ...corePosts.value]))
const minePosts = computed<CirclePost[]>(() => allPosts.value.filter(p => !p.owner || p.owner === store.myPub))
const posts = computed<CirclePost[]>(() => (scope.value === 'mine' ? minePosts.value : allPosts.value))

function avatarOf(post: CirclePost): string {
  if (!post.owner) return ''
  return store.contactList.find(c => c.pubkey === post.owner)?.profile?.avatar || ''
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
    for (const p of core) {
      const act = interactions.get(p.q)
      if (act?.deleted) continue
      const item = fromCore(p)
      if (act) {
        item.likes = act.likes.map(nameOfPub)
        item.comments = act.comments.map(c => ({ owner: c.from, name: nameOfPub(c.from), text: c.text }))
      }
      out.push(item)
    }
    corePosts.value = out
  } catch {
    corePosts.value = []
    // 离线时本机即时缓存照常显示，不拿示例数据补位
  }
}

onMounted(async () => {
  try { await store.refresh() } catch { /* 离线也能看本机内容 */ }
  localPosts.value = await readMine()
  if (store.myPub) {
    try { myAvatar.value = (await getProfile(store.myPub))?.avatar || '' } catch { /* 读不到就用 logo */ }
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
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14" /></svg>
        </button>
        <button class="pc-win__btn" aria-label="最大化" @click="winAction('max')">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 5V4" /></svg>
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
        </button>
        <button class="pc-rail__item" title="通讯录" @click="router.push('/pc/contacts')">
          <NcIcon name="users" :size="19" />
        </button>
        <button class="pc-rail__item pc-rail__item--on" title="圈子" aria-current="page">
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /></svg>
        </button>
        <button class="pc-rail__item" title="设置" @click="router.push('/pc/settings')">
          <NcIcon name="settings" :size="19" />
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
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 8.6A2.6 2.6 0 0 1 5.6 6h1.8l1.3-1.7a1 1 0 0 1 .8-.4h5a1 1 0 0 1 .8.4L16.6 6h1.8A2.6 2.6 0 0 1 21 8.6v9.8A2.6 2.6 0 0 1 18.4 21H5.6A2.6 2.6 0 0 1 3 18.4z" /><circle cx="12" cy="13" r="3.6" /></svg>
          </button>
        </header>

        <div class="pc-feed__scroll">
          <NcEmptyState
            v-if="!posts.length"
            class="pc-feed__empty"
            icon="inbox"
            :title="scope === 'mine' ? '你还没发过动态' : '这里还没有动态'"
            description="圈子只显示你通讯录里的人。<br />先把身边的人加进来，或者自己发一条。"
            description-html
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
  width: 42px; height: 38px; border: 0; border-radius: 12px; background: transparent;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-secondary); cursor: pointer; transition: background .14s ease, color .14s ease;
}
.pc-rail__item:hover { background: var(--search-bg); color: var(--text); }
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
