<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 圈子 · 发圈子（画布 #circle-post，01 篇 S32）
//
// 画布口径：navbar「发圈子」左返回→圈子、右侧三点；表单区一块 120 高的输入块（占位「这一刻的想法…」，
// 文字贴顶）；下面图片 / 表情两个 26 号图标；底部整宽实心「发表」。
//
// 数据口径：core/circle.ts 已落地 1018 索引 + 1019 碎片 + RS(5,8) + E2E 加密后发布；
// 本机 `nochat-circle-posts` 只做「发表后即时回显」缓存，发表必须同时走 core 发布。
// 中继回执只代表「某中继收下」，不谎报「已分发到分发点」。
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { publishCirclePost, circleMediaQ, type CircleMedia, type CircleVisibility } from '../core/circle'
import { getKV, getProfile, setKV } from '../core/db'
import { compressImageToBudget } from '../core/image'
import { readMyProfileSnapshot, saveMyProfileSnapshot } from '../core/profile-cache'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const POSTS_KEY = 'nochat-circle-posts'
// #1047：本机圈子动态（含图片 dataUrl）改存 IndexedDB，避开 localStorage 5MB 配额（大图会 setItem 失败→图片发不出去/刷新后丢图）
const LOCAL_KEY = 'circle-posts-local'
/** 画布口径：文字 + 最多 9 图（3 列 gap 4） */
const MAX_IMAGES = 9

const text = ref('')
interface Pic { src: string; thumb: string; size: number; w: number; h: number; q: string }
const imgs = ref<Pic[]>([])
const locationName = ref('')
const showLocation = ref(false)
const visibility = ref<CircleVisibility>('contacts')
const visibleTo = ref<string[]>([])
const remindTo = ref<string[]>([])
const contacts = computed(() => store.contactList.filter(c => c.pubkey && c.pubkey !== store.myPub))
function contactName(c: (typeof store.contactList)[number]): string {
  return c.remark || c.profile?.displayName || c.pubkey.slice(0, 8)
}
const busy = ref(false)
const compressing = ref('')
const toast = ref('')
const fileInput = ref<HTMLInputElement | null>(null)

const canPublish = computed(() => !!text.value.trim() || imgs.value.length > 0)

// 视频号分享面板「转圈子」：读一次性草稿（标题 + 短链），读完即删，避免下次误带。
onMounted(async () => {
  const snap = await readMyProfileSnapshot()
  if (snap && store.myPub) {
    // 发布页也先读本机快照，网络资料只做后续校正。
    void snap
  }
  try { await store.refresh() } catch { /* 无网也能编辑本机草稿 */ }
  try {
    const raw = sessionStorage.getItem('nochat_circle_draft')
    if (!raw) return
    sessionStorage.removeItem('nochat_circle_draft')
    const draft = JSON.parse(raw) as { text?: unknown }
    if (draft && typeof draft.text === 'string' && draft.text.trim()) text.value = draft.text
  } catch { /* 草稿损坏/无 sessionStorage：忽略 */ }
})

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2600)
}

function back() { router.push('/circle/feed') }

/** 选图：压到长边 1080 的 jpeg dataUrl，单张失败不影响其他张。 */
async function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  const room = MAX_IMAGES - imgs.value.length
  if (room <= 0) { flash(t('circle.post.maxImages', { n: MAX_IMAGES })); return }
  for (const file of files.slice(0, room)) {
    try {
      imgs.value.push(await shrink(file))
    } catch { flash(t('circle.post.imageFail') + '：' + (file.name || '未知文件')) }
  }
  if (files.length > room) flash(t('circle.post.maxImagesExtra', { n: MAX_IMAGES }))
}

const FULL_BUDGET = 360 * 1024
// 9 张图都要把缩略图塞进同一条 160KiB 加密正文，单张缩略图压到 ≤6KiB，避免 9 图时整帖超限。
const THUMB_BUDGET = 6 * 1024

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(file)
  })
}

/** 自动压缩工具：原图压到长边 1080 / ≤360KiB，缩略图压到长边 360 / ≤6KiB；解码失败时保留原图预览，至少不吞图。 */
async function shrink(file: File): Promise<Pic> {
  // 某些手机相册返回的 File.type 为空串：不再用 MIME 直接拒绝，交给图片解码判断。
  const looksImage = !file.type || /^image\//i.test(file.type) || /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(file.name || '')
  if (!looksImage) throw new Error('非图片文件')
  compressing.value = file.name || '图片'
  try {
    const full = await compressImageToBudget(file, {
      maxEdge: 1080, minEdge: 480, quality: 0.78, budgetBytes: FULL_BUDGET
    })
    const thumb = await compressImageToBudget(file, {
      maxEdge: 360, minEdge: 96, quality: 0.58, budgetBytes: THUMB_BUDGET
    })
    if (!full.dataUrl.startsWith('data:image/')) throw new Error('压缩失败')
    const thumbUrl = thumb.dataUrl.startsWith('data:image/') ? thumb.dataUrl : full.dataUrl
    return {
      src: full.dataUrl,
      thumb: thumbUrl,
      size: full.bytes, w: full.width || 1080, h: full.height || 1080,
      q: await circleMediaQ(full.dataUrl)
    }
  } catch (err) {
    // 浏览器解不了（如部分 Android 的 HEIC）时退到原始 dataURL：先让预览与其他功能可用，不静默丢图。
    const raw = await readAsDataUrl(file)
    if (!raw.startsWith('data:image/')) throw err
    return { src: raw, thumb: raw, size: raw.length, w: 0, h: 0, q: await circleMediaQ(raw) }
  } finally {
    compressing.value = ''
  }
}

function removeImg(i: number) { imgs.value.splice(i, 1) }

async function readLocalList(): Promise<unknown[]> {
  try {
    const kv = await getKV<unknown[]>(LOCAL_KEY)
    if (Array.isArray(kv)) return kv
  } catch { /* 读 IndexedDB 失败时回落旧 localStorage */ }
  try {
    const raw = localStorage.getItem(POSTS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}

/** 存进本机列表（IndexedDB）：新动态排在最前，owner 记自己的 pubkey（['o', author]）。 */
async function saveMine(
  body: string, pics: string[], q = '',
  meta: { media?: CircleMedia[]; locationName?: string; visibility?: CircleVisibility; visibleTo?: string[]; remindTo?: string[] } = {}
) {
  const list = await readLocalList()
  let name = '我'
  let art = ''
  const snap = await readMyProfileSnapshot()
  if (snap) {
    name = (snap.displayName || '').trim() || '我'
    art = snap.avatar
  }
  if (store.myPub) {
    try {
      const prof = await getProfile(store.myPub)
      name = (prof?.displayName || '').trim() || name
      art = prof?.avatar || art
      if (prof) await saveMyProfileSnapshot({ displayName: name, avatar: art, bio: prof.bio || '' })
    } catch { /* 读不到资料就用本机快照 / 默认「我」 */ }
  }
  const coarse = (meta.locationName || '').trim().slice(0, 40)
  const post = {
    id: `mine-${Date.now().toString(36)}`,
    q,
    owner: store.myPub,
    name,
    art,
    text: body,
    imgs: pics.map((src, i) => ({ src, art: meta.media?.[i]?.blobQ || '' })),
    media: meta.media,
    location: coarse ? { lat: 0, lng: 0, name: coarse } : undefined,
    visibility: meta.visibility || 'contacts',
    visibleTo: meta.visibleTo,
    remindTo: meta.remindTo,
    time: t('time.justNow'),
    likes: [],
    comments: []
  }
  // 老缓存可能含大图 dataUrl：只规范 src，绝不能把 blobQ 哈希写进 img.src；media 元数据保留，
  // 否则缩略图丢失后无法再按 blobQ 回解原图。
  const compact = list.slice(0, 29).map((p: any) => ({
    ...p,
    imgs: Array.isArray(p.imgs) ? p.imgs.map((im: any, idx: number) => {
      const src = typeof im?.src === 'string' && im.src.startsWith('data:image/')
        ? im.src
        : (typeof p?.media?.[idx]?.thumb === 'string' && p.media[idx].thumb.startsWith('data:image/') ? p.media[idx].thumb : '')
      return { ...im, src }
    }) : [],
    media: Array.isArray(p.media) ? p.media : undefined
  }))
  const nextList = [post, ...compact].slice(0, 30)
  try {
    await setKV(LOCAL_KEY, nextList)
    try { localStorage.removeItem(POSTS_KEY) } catch { /* 迁移旧缓存 */ }
  } catch {
    // 极端设备：IndexedDB 写失败时退到 localStorage，只存缩略图和小列表。
    try {
      localStorage.setItem(POSTS_KEY, JSON.stringify(nextList.slice(0, 20)))
    } catch {
      flash(t('circle.post.saveFail'))
      return false
    }
  }
  return true
}

async function publish() {
  // 画布那颗「发表」永远是满色主按钮（不做置灰），所以空内容点了给提示而不是变灰
  if (busy.value) return
  if (!canPublish.value) { flash(t('circle.post.empty')); return }
  busy.value = true
  const body = text.value.trim()
  // 本机展示帖只存缩略图；原图由 circle-media 分片保存，避免 9 张大 dataUrl 把 IndexedDB 写爆。
  const pics = imgs.value.map(x => x.thumb || x.src)
  const media: CircleMedia[] = imgs.value.map(x => ({
    kind: 'image', mime: 'image/jpeg', size: x.size, w: x.w, h: x.h, blobQ: x.q, key: '', thumb: x.thumb
  }))
  const originals: Record<string, string> = {}
  for (const x of imgs.value) originals[x.q] = x.src
  const coarse = locationName.value.trim().slice(0, 40)
  let q = ''
  try {
    const result = await publishCirclePost({
      text: body, media, originals,
      location: coarse ? { lat: 0, lng: 0, name: coarse } : undefined,
      visibility: visibility.value,
      visibleTo: visibleTo.value,
      remindTo: remindTo.value
    })
    if (result.ack.status === 'failed') {
      // 失败：core 已回滚本机动态/分片/钥匙；本页绝不能保存本地展示帖或假装成功跳转
      flash('发布失败，请检查网络后重试')
      return
    }
    q = result.q || ''
  } catch {
    flash('发布失败，请检查网络后重试')
    return
  } finally {
    busy.value = false
  }
  // #1057：本机展示帖带上 core 的 q，之后才能修改/删除（tombstone 1022）
  const ok = await saveMine(body, pics, q, {
    media, locationName: coarse, visibility: visibility.value,
    visibleTo: visibleTo.value, remindTo: remindTo.value
  })
  if (ok) router.replace('/circle/feed')
}
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ t('circle.newPost') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll p-body">
      <!-- 画布 .nc-input：120 高、文字贴顶（padding-top 12） -->
      <textarea
        v-model="text"
        class="p-input"
        :placeholder="t('circle.postPlaceholder')"
        maxlength="2000"
        aria-label="这一刻的想法"
      />

      <div v-if="imgs.length" class="p-grid">
        <span v-for="(im, i) in imgs" :key="i" class="p-thumb">
          <img :src="im.thumb || im.src" alt="" />
          <button class="p-thumb__del" aria-label="移除这张" @click="removeImg(i)"><NcIcon name="x" :size="18" /></button>
        </span>
      </div>

      <div class="p-options">
        <button type="button" class="p-option" aria-label="所在位置" @click="showLocation = !showLocation">
          <NcIcon name="location" :size="18" />
          <span>所在位置</span>
          <em v-if="locationName">{{ locationName }}</em>
        </button>
        <input v-if="showLocation" v-model="locationName" class="p-location" maxlength="40" aria-label="输入区县" placeholder="只写区县，例如：海淀区" />

        <label class="p-option p-option--select">
          <span>谁可以看</span>
          <select v-model="visibility" class="p-select" aria-label="谁可以看">
            <option value="contacts">通讯录朋友</option>
            <option value="onlyMe">仅自己</option>
            <option v-if="contacts.length" value="selected">部分可见</option>
          </select>
        </label>
        <div v-if="visibility === 'selected' && contacts.length" class="p-people">
          <label v-for="c in contacts" :key="c.pubkey" class="p-person">
            <input v-model="visibleTo" type="checkbox" :value="c.pubkey" />
            <span>{{ contactName(c) }}</span>
          </label>
        </div>
        <div v-if="contacts.length" class="p-option p-option--remind">
          <span>提醒谁看</span>
          <div class="p-people">
            <label v-for="c in contacts" :key="c.pubkey" class="p-person">
              <input v-model="remindTo" type="checkbox" :value="c.pubkey" />
              <span>{{ contactName(c) }}</span>
            </label>
          </div>
        </div>
      </div>

      <div class="p-tools">
        <button class="p-tool" aria-label="加图片" @click="fileInput?.click()">
          <NcIcon name="image" :size="26"  />
        </button>
        <span v-if="imgs.length" class="p-count">{{ imgs.length }}/{{ MAX_IMAGES }}</span>
        <input ref="fileInput" type="file" accept="image/*" multiple class="nc-u-hidden" @change="onPick" />
        <span v-if="compressing" class="p-compress">{{ compressing }} · 压缩中…</span>
      </div>

      <button class="p-submit" @click="publish">{{ t('circle.publish') }}</button>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.p-body { padding: 16px; }

/* 画布 .nc-input{height:120;align-items:flex-start;padding-top:12} */
.p-input {
  display: block; width: 100%; height: 120px; resize: none;
  padding: 12px 14px 0; margin: 0 0 12px;
  border: 1px solid var(--row-line); border-radius: 12px;
  background: var(--surface); color: var(--text);
  font-family: inherit; font-size: calc(15px * var(--font-scale)); line-height: 1.6;
  outline: none;
}
.p-input::placeholder { color: var(--text-tertiary); }
.p-input:focus { border-color: var(--primary); outline: 2px solid var(--primary); outline-offset: 2px; }

/* 九宫格：3 列 gap 4，与列表页同一口径 */
.p-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin-bottom: 16px; }
.p-thumb { position: relative; display: block; }
.p-compress { margin-left: 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.p-thumb img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-xs); display: block; }
.p-thumb__del {
  position: absolute; top: -6px; right: -6px;
  width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%;
  background: var(--toast-bg); color: var(--toast-ink);
  font-size: calc(14px * var(--font-scale)); line-height: 1; cursor: pointer;
}

.p-options { margin: 0 0 16px; border: 1px solid var(--row-line); border-radius: 12px; background: var(--surface); overflow: hidden; }
.p-option { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; padding: 0 12px; border: 0; border-bottom: 1px solid var(--row-line); background: transparent; color: var(--text); font-family: inherit; font-size: calc(14px * var(--font-scale)); text-align: left; cursor: pointer; }
.p-option--select, .p-option--remind { cursor: default; }
.p-option em { margin-left: auto; font-style: normal; color: var(--text-tertiary); max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.p-location { width: 100%; height: 42px; padding: 0 12px; border: 0; border-bottom: 1px solid var(--row-line); background: var(--surface-tint); color: var(--text); font-family: inherit; font-size: calc(14px * var(--font-scale)); outline: none; }
.p-select { margin-left: auto; border: 0; background: transparent; color: var(--text-secondary); font-family: inherit; font-size: calc(14px * var(--font-scale)); outline: none; }
.p-people { display: flex; flex-wrap: wrap; gap: 6px 12px; padding: 10px 12px; border-bottom: 1px solid var(--row-line); }
.p-person { display: inline-flex; align-items: center; gap: 5px; font-size: calc(13px * var(--font-scale)); color: var(--text-secondary); }
.p-person input { accent-color: var(--primary); }

/* 画布：两个 26 号图标，gap 14，颜色 --text-2 */
.p-tools { display: flex; align-items: center; gap: 14px; margin-bottom: 16px; color: var(--text-secondary); }
.p-tool {
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; background: transparent;
  color: inherit; cursor: pointer;
}
.p-count { margin-left: auto; font-size: var(--font-xs); color: var(--text-tertiary); }

/* 画布 .btn-solid：整宽、--primary、白字、radius 10、padding 14、16-600 */
.p-submit {
  width: 100%; padding: 14px; border: 0; border-radius: 12px;
  background: var(--primary); color: var(--on-primary);
  font-family: inherit; font-size: var(--font-md); font-weight: 600;
  cursor: pointer; transition: opacity .15s ease;
}

.nc-post-editor { border-radius: 8px; }

/* 批次2视觉接线 */</style>
