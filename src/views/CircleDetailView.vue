<script setup lang="ts">
// 圈子 · 动态详情与评论
// 数据口径：动态本体来自本机缓存 circle-posts-local（自己/朋友真实动态）或 core 聚合后的真实帖子；
// 本机评论/点赞按 postId 存 KV，远端互动走 core 的 1020 评论 / 1021 点赞。
// 绝不伪造：不展示演示动态、示例点赞人或编造计数。
import { computed, onMounted, ref } from 'vue'
import NcIcon from '../components/NcIcon.vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { loadCirclePosts, fetchCircleInteractions, addCircleComment, setCircleLike, type CirclePost as CoreCirclePost } from '../core/circle'
import { getKV, getProfile, setKV } from '../core/db'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const POSTS_KEY = 'nochat-circle-posts'
// #1068：与 CircleView/CirclePostView 同口径——本机动态（含图片）存 IndexedDB KV；旧 localStorage 兼容回退
const LOCAL_KEY = 'circle-posts-local'
const COMMENTS_KEY = 'nochat-circle-comments'
const LIKES_KEY = 'nochat-circle-likes'

interface CircleComment { name: string; text: string }
interface CirclePost {
  id: string
  q?: string
  owner: string
  name: string
  /** 作者头像（本机 dataUrl / 联系人资料头像） */
  art?: string
  text: string
  imgs: { art?: string; src?: string }[]
  media?: CoreCirclePost['media']
  time: string
  likes: string[]
  comments: CircleComment[]
}

const postId = computed(() => String(route.params.postId || ''))
const post = ref<CirclePost | null>(null)
const myAvatar = ref('')
const myName = ref('我')
const missing = ref(false)
const extraComments = ref<CircleComment[]>([])
const myLike = ref(false)
/** 朋友端互动回显（来自中继的 1021 点赞 / 1020 评论） */
const remoteLikes = ref<string[]>([])
const remoteComments = ref<{ from: string; name: string; text: string; ts: number }[]>([])
const draft = ref('')
const toast = ref('')

async function readList(): Promise<CirclePost[]> {
  try {
    const kv = await getKV<CirclePost[]>(LOCAL_KEY)
    if (Array.isArray(kv)) return kv
  } catch { /* 回退旧 localStorage */ }
  try {
    const raw = localStorage.getItem(POSTS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed as CirclePost[] : []
  } catch { return [] }
}
function readMap<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) as Record<string, T> : {}
  } catch { return {} }
}
function writeMap(key: string, postId: string, value: unknown) {
  try {
    const map = readMap<unknown>(key)
    map[postId] = value
    localStorage.setItem(key, JSON.stringify(map))
  } catch { /* 存不下不影响阅读 */ }
}

/** core 解密后的真实动态 → 详情页形态（远端动态不再伪造图片/点赞/评论）。 */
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
    : (() => { const d = new Date(p.createdAt); const tt = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; return t('time.monthDay', { m: d.getMonth() + 1, d: d.getDate(), time: tt }) })()
  const media = p.media || []
  return {
    id: `core-${p.q}`, q: p.q, owner: p.author, name, art, text: p.text,
    imgs: media.map(m => ({ art: m.blobQ, src: m.thumb || '' })), media, time, likes: [], comments: []
  }
}

/** 远端动态 id = `core-<q>`：q 用于 1020 评论 / 1021 点赞 */
const coreQ = computed(() => {
  const p = post.value
  if (!p) return ''
  if (p.q) return p.q
  return p.id.startsWith('core-') ? p.id.slice(5) : ''
})

/** 作者头像：owner 是真实联系人且设了头像就用真头像。 */
const authorAvatar = computed(() => {
  const p = post.value
  const owner = p?.owner || ''
  if (!owner || owner.startsWith('demo:')) return ''
  if (owner === store.myPub) return myAvatar.value || p?.art || ''
  return store.contactList.find(c => c.pubkey === owner)?.profile?.avatar || p?.art || ''
})

function pubName(pub: string): string {
  if (pub === store.myPub) return '我'
  const c = store.contactList.find(x => x.pubkey === pub)
  return c?.remark || c?.profile?.displayName || pub.slice(0, 8)
}
const comments = computed<CircleComment[]>(() => {
  const base = [...(post.value?.comments || []), ...extraComments.value]
  const seen = new Set(base.map(c => `${c.name}|${c.text}`))
  const out = [...base]
  for (const c of remoteComments.value) {
    const key = `${c.name}|${c.text}`
    if (!seen.has(key)) { seen.add(key); out.push({ name: c.name, text: c.text }) }
  }
  return out
})
/** 点赞人一行：线性心形图标 + 人名（本机 + 中继回显的 1021 点赞），我点了就接一个「我」在后面，不另造人数。 */
const likeLine = computed(() => {
  const names = (post.value?.likes || [])
    .map(x => x.replace(/^❤️\s*/, '').trim())
    .filter(Boolean)
  for (const pub of remoteLikes.value) {
    const n = pubName(pub)
    if (n && !names.includes(n)) names.push(n)
  }
  if ((myLike.value || remoteLikes.value.includes(store.myPub)) && !names.includes('我')) names.push('我')
  return names.length ? names.join('、') : ''
})

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2600)
}

function back() { router.push('/circle/feed') }

async function toggleLike() {
  if (!post.value) return
  myLike.value = !myLike.value
  writeMap(LIKES_KEY, postId.value, myLike.value)
  const q = coreQ.value
  if (q) {
    try { await setCircleLike(q, myLike.value ? 'like' : 'unlike') } catch { /* 离线只记本机 */ }
  }
}

async function submit() {
  const text = draft.value.trim()
  if (!text || !post.value) return
  draft.value = ''
  extraComments.value.push({ name: '我', text })
  writeMap(COMMENTS_KEY, postId.value, extraComments.value)
  const q = coreQ.value
  if (q) {
    try {
      const ev = await addCircleComment(q, text)
      flash(ev ? '评论已发送' : t('circle.detail.commentLocal'))
    } catch { flash(t('circle.detail.commentLocal')) }
  } else {
    flash(t('circle.detail.commentLocal'))
  }
}

onMounted(async () => {
  // 先读本机缓存立即回显：自己的/朋友的已缓存动态不等待网络和资料刷新
  const cached = (await readList()).find(p => p.id === postId.value)
  if (cached) post.value = cached
  try { await store.refresh() } catch { /* 离线也能看 */ }
  if (store.myPub) {
    try {
      const prof = await getProfile(store.myPub)
      myAvatar.value = prof?.avatar || ''
      myName.value = (prof?.displayName || '').trim() || '我'
    } catch { /* 读不到资料不影响阅读 */ }
  }
  if (post.value) {
    const cur = post.value
    const isMe = cur.owner === store.myPub
    const c = isMe ? undefined : store.contactList.find(x => x.pubkey === cur.owner)
    post.value = {
      ...cur,
      name: isMe
        ? (cur.name && cur.name !== '我' ? cur.name : (myName.value || '我'))
        : (c?.remark || c?.profile?.displayName || cur.name),
      art: isMe ? (myAvatar.value || cur.art || '') : (c?.profile?.avatar || cur.art || '')
    }
  } else {
    // 远端动态：core 列表 id = `core-<q>`；找不到就如实显示「动态不存在」，绝不回退演示假数据
    try {
      const core = await loadCirclePosts()
      const hit = core.find(p => `core-${p.q}` === postId.value)
      if (hit) {
        const mapped = fromCore(hit)
        post.value = mapped
        // 朋友动态同样写入本机缓存（作者资料/媒体元数据），刷新或重开可立即显示，本机也作为分发点
        try {
          const list = await readList()
          const idx = list.findIndex(p => (mapped.q && p.q === mapped.q) || p.id === mapped.id)
          if (idx >= 0) {
            const cur = list[idx]
            const merged: CirclePost = {
              ...cur,
              ...mapped,
              id: cur.id || mapped.id,
              name: cur.name && cur.name !== '我' ? cur.name : mapped.name,
              art: cur.art || mapped.art,
              imgs: cur.imgs?.length ? cur.imgs : mapped.imgs,
              media: cur.media?.length ? cur.media : mapped.media,
              likes: cur.likes?.length ? cur.likes : mapped.likes,
              comments: cur.comments?.length ? cur.comments : mapped.comments
            }
            list[idx] = merged
            post.value = merged
          } else {
            list.unshift(mapped)
          }
          await setKV(LOCAL_KEY, list.slice(0, 100))
        } catch { /* 缓存写失败不影响当前展示 */ }
      }
    } catch { /* 离线 */ }
  }
  if (!post.value) missing.value = true
  extraComments.value = readMap<CircleComment[]>(COMMENTS_KEY)[postId.value] || []
  myLike.value = !!readMap<boolean>(LIKES_KEY)[postId.value]
  // 朋友端互动回显：1021 点赞 / 1020 评论（凭本机 postKey 解）；离线/超时不影响本机展示
  try {
    const q = coreQ.value
    if (q) {
      const probe = { q, author: post.value?.owner || '' } as unknown as CoreCirclePost
      const act = (await fetchCircleInteractions([probe])).get(q)
      if (act) {
        remoteLikes.value = act.likes
        remoteComments.value = act.comments.map(c => ({ from: c.from, name: pubName(c.from), text: c.text, ts: c.ts }))
        if (act.likes.includes(store.myPub)) myLike.value = true
      }
    }
  } catch { /* 离线忽略 */ }
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ t('circle.detail.title') }}</span>
      <span class="nc-header__spacer" />
    </header>

    <div class="nc-page__body nc-page__scroll d-body">
      <template v-if="post">
        <!-- 画布 .moment（详情页去掉了底部 6px 分隔） -->
        <article class="d-moment">
          <span class="d-mav">
            <img v-if="authorAvatar" :src="authorAvatar" alt="" />
            <span v-else class="d-mav__letter">{{ post.name.slice(0, 1) }}</span>
          </span>

          <div class="d-mcont">
            <div class="d-mnm">{{ post.name }}</div>
            <div class="d-mtxt">{{ post.text }}</div>
            <div v-if="post.imgs.length" class="d-mimgs">
              <span v-for="(im, i) in post.imgs" :key="i" class="d-mimg">
                <img v-if="im.src" :src="im.src" alt="" />
                <NcIcon v-else name="image" :size="54" />
              </span>
            </div>
            <div class="d-mmeta">
              <span>{{ post.time }}</span>
              <button class="d-like" :aria-label="myLike ? '取消点赞' : '点赞'" @click="toggleLike">
                <NcIcon name="heart" :size="14" />
                {{ likeLine || t('circle.like') }}
              </button>
            </div>
          </div>
        </article>

        <!-- 画布 .cellgrp：每条评论一行，左「名字：」右内容 -->
        <div v-if="comments.length" class="nc-cellgrp d-cmtgrp">
          <div v-for="(c, i) in comments" :key="i" class="nc-cell d-cmt">
            <span class="nc-cell__label d-cmt__who">{{ c.name }}：</span>
            <span class="nc-cell__value d-cmt__text">{{ c.text }}</span>
          </div>
        </div>

        <div class="d-compose">
          <input v-model="draft" class="d-input" :placeholder="t('circle.detail.commentPlaceholder')" maxlength="300" aria-label="评论" @keyup.enter="submit" />
          <button v-if="draft.trim()" class="d-send" @click="submit">{{ t('chat.send') }}</button>
        </div>
      </template>

      <div v-else-if="missing" class="d-missing">
        <p class="d-missing__title">动态不存在</p>
        <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-3" @click="router.push('/circle/feed')">返回圈子</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.d-body { padding: 16px; }
.d-missing { padding: 48px 16px; text-align: center; }
.d-missing__title { margin: 0 0 8px; font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }

/* 画布 .moment：gap 11、padding 15 13、底 --card-bg（= --surface）；详情页 border-bottom:none、圆角 0 */
.d-moment {
  display: flex; gap: 11px; padding: 15px 13px;
  background: var(--surface);
}
.d-mav {
  width: 42px; height: 42px; flex: 0 0 42px; overflow: hidden;
  border-radius: var(--radius-xs); background: var(--primary-soft);
  display: flex; align-items: center; justify-content: center;
  color: var(--primary); font-weight: 700; font-size: var(--font-md);
}
.d-mav svg { width: 42px; height: 42px; display: block; }
.d-mav img { width: 42px; height: 42px; display: block; object-fit: cover; }

.d-mcont { flex: 1; min-width: 0; }
.d-mnm { font-size: calc(15px * var(--font-scale)); color: var(--link); font-weight: 600; }
.d-mtxt { font-size: calc(14px * var(--font-scale)); color: var(--text); line-height: 1.7; margin-top: 5px; }
.d-mimgs { display: flex; gap: 5px; margin-top: 8px; flex-wrap: wrap; }
.d-mimg { display: block; }
.d-mimg img, .d-mimg svg { width: 74px; height: 74px; border-radius: var(--radius-xs); object-fit: cover; display: block; }
.d-mmeta {
  font-size: var(--font-xs); color: var(--text-tertiary); margin-top: 9px;
  display: flex; justify-content: space-between; gap: 12px;
}

/* 画布 .mmeta 右侧那行点赞人：做成可点的轻按钮，点一下给自己加/撤赞（颜色跟画布一样是 --text-3，
   只靠末尾多一个「我」表示自己赞过，不换色、不加数字） */
.d-like {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 0; border: 0; background: transparent;
  font-family: inherit; font-size: var(--font-xs); color: var(--text-tertiary);
  cursor: pointer; text-align: right;
}

/* 评论组：画布 #circle-detail 里 .cellgrp 紧贴 .moment 下沿（实测间距 0），自身 margin-bottom 16 */
.d-cmtgrp { margin-top: 0; }
.d-cmt { width: 100%; text-align: left; border-bottom: 1px solid var(--row-line); background: transparent; font-family: inherit; }
.d-cmt:last-child { border-bottom: 0; }
/* 画布 .cell .cl：左侧「王悦：」15 号 --text，撑满；.cr：右侧评论 14 号 --text-3 */
.d-cmt__who { flex: 1; min-width: 0; color: var(--text); }
.d-cmt__text {
  flex: none; max-width: none; text-align: right;
  color: var(--text-tertiary); font-size: calc(14px * var(--font-scale));
  white-space: normal; overflow: visible;
}
.d-hint { margin: 16px 2px 12px; }

/* 画布 .nc-input「评论…」：46 高、白底、radius 9、15 号占位 --text-3；与评论组之间就是 cellgrp 的 16 底距 */
.d-compose { display: flex; gap: 8px; margin-top: 0; }
.d-input {
  flex: 1; min-width: 0; height: 46px; padding: 0 14px;
  border: 1px solid var(--row-line); border-radius: 12px;
  background: var(--surface); color: var(--text);
  font-family: inherit; font-size: calc(15px * var(--font-scale)); outline: none;
}
.d-input::placeholder { color: var(--text-tertiary); }
.d-input:focus { border-color: var(--primary); outline: 2px solid var(--primary); outline-offset: 2px; }
.d-send {
  flex: none; padding: 0 18px; border: 0; border-radius: 12px;
  background: var(--primary); color: var(--on-primary);
  font-family: inherit; font-size: calc(15px * var(--font-scale)); font-weight: 600; cursor: pointer;
}
.d-send:disabled { opacity: .45; cursor: default; }

.nc-circle-card { border: 1px solid var(--border); border-radius: 12px; }

/* 批次2视觉接线 */</style>

