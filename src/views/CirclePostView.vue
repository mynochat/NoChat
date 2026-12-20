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
import { publishCirclePost } from '../core/circle'
import { getKV, getProfile, setKV } from '../core/db'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const POSTS_KEY = 'nochat-circle-posts'
// #1047：本机圈子动态（含图片 dataUrl）改存 IndexedDB，避开 localStorage 5MB 配额（大图会 setItem 失败→图片发不出去/刷新后丢图）
const LOCAL_KEY = 'circle-posts-local'
/** 画布口径：文字 + 最多 9 图（3 列 gap 4） */
const MAX_IMAGES = 9

const text = ref('')
interface Pic { src: string; size: number; w: number; h: number }
const imgs = ref<Pic[]>([])
const busy = ref(false)
const toast = ref('')
const fileInput = ref<HTMLInputElement | null>(null)

const canPublish = computed(() => !!text.value.trim() || imgs.value.length > 0)

// 视频号分享面板「转圈子」：读一次性草稿（标题 + 短链），读完即删，避免下次误带。
onMounted(() => {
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
    } catch { flash(t('circle.post.imageFail')) }
  }
  if (files.length > room) flash(t('circle.post.maxImagesExtra', { n: MAX_IMAGES }))
}

/** dataURL 解码后的真实字节数（用于压缩目标和 media.size，不能用字符长度冒充）。 */
function dataUrlBytes(dataUrl: string): number {
  const i = dataUrl.indexOf(',')
  const b64 = i >= 0 ? dataUrl.slice(i + 1) : dataUrl
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad)
}

/** 任意尺寸图片 → 长边 ≤1080、体积尽量 ≤360KiB 的 JPEG；解码失败抛错，不静默吞掉。 */
function shrink(file: File): Promise<Pic> {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) { reject(new Error('非图片文件')); return }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取失败'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('解码失败'))
      img.onload = () => {
        try {
          const MAX_EDGE = 1080
          const TARGET_BYTES = 360 * 1024
          const srcW = Math.max(1, img.naturalWidth || img.width)
          const srcH = Math.max(1, img.naturalHeight || img.height)
          const baseScale = Math.min(1, MAX_EDGE / Math.max(srcW, srcH))
          let w = Math.max(1, Math.round(srcW * baseScale))
          let h = Math.max(1, Math.round(srcH * baseScale))
          let quality = 0.84
          let best = ''
          let bestW = w
          let bestH = h
          for (let attempt = 0; attempt < 9; attempt++) {
            const canvas = document.createElement('canvas')
            canvas.width = w; canvas.height = h
            const ctx = canvas.getContext('2d')
            if (!ctx) { reject(new Error('画布不可用')); return }
            // JPEG 无透明通道：先铺白底，避免 PNG 透明区变黑
            ctx.fillStyle = '#ffffff'
            ctx.fillRect(0, 0, w, h)
            ctx.drawImage(img, 0, 0, w, h)
            const out = canvas.toDataURL('image/jpeg', quality)
            if (!out.startsWith('data:image/')) { reject(new Error('压缩失败')); return }
            best = out; bestW = w; bestH = h
            if (dataUrlBytes(out) <= TARGET_BYTES) break
            if (quality > 0.56) quality = Math.max(0.5, quality - 0.12)
            else { w = Math.max(1, Math.round(w * 0.82)); h = Math.max(1, Math.round(h * 0.82)) }
            if (Math.max(w, h) <= 160) break
          }
          resolve({ src: best, size: dataUrlBytes(best), w: bestW, h: bestH })
        } catch {
          reject(new Error('压缩失败'))
        }
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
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
async function saveMine(body: string, pics: string[], q = '') {
  const list = await readLocalList()
  let name = '我'
  let art = ''
  if (store.myPub) {
    try {
      const prof = await getProfile(store.myPub)
      name = (prof?.displayName || '').trim() || '我'
      art = prof?.avatar || ''
    } catch { /* 读不到资料就用默认「我」 */ }
  }
  const post = {
    id: `mine-${Date.now().toString(36)}`,
    q,
    owner: store.myPub,
    name,
    art,
    text: body,
    imgs: pics.map(src => ({ src })),
    time: t('time.justNow'),
    likes: [],
    comments: []
  }
  try {
    await setKV(LOCAL_KEY, [post, ...list].slice(0, 100))
    try { localStorage.removeItem(POSTS_KEY) } catch { /* 迁移旧缓存 */ }
  } catch { flash(t('circle.post.saveFail')); return false }
  return true
}

async function publish() {
  // 画布那颗「发表」永远是满色主按钮（不做置灰），所以空内容点了给提示而不是变灰
  if (busy.value) return
  if (!canPublish.value) { flash(t('circle.post.empty')); return }
  busy.value = true
  const body = text.value.trim()
  const pics = imgs.value.map(x => x.src)
  const media = imgs.value.map(x => ({
    kind: 'image' as const, mime: 'image/jpeg', size: x.size, w: x.w, h: x.h, blobQ: '', key: ''
  }))
  let q = ''
  try {
    const result = await publishCirclePost({ text: body, media })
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
  const ok = await saveMine(body, pics, q)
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
          <img :src="im.src" alt="" />
          <button class="p-thumb__del" aria-label="移除这张" @click="removeImg(i)"><NcIcon name="x" :size="18" /></button>
        </span>
      </div>

      <div class="p-tools">
        <button class="p-tool" aria-label="加图片" @click="fileInput?.click()">
          <NcIcon name="image" :size="26"  />
        </button>
        <span v-if="imgs.length" class="p-count">{{ imgs.length }}/{{ MAX_IMAGES }}</span>
        <input ref="fileInput" type="file" accept="image/*" multiple class="nc-u-hidden" @change="onPick" />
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
.p-thumb img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-xs); display: block; }
.p-thumb__del {
  position: absolute; top: -6px; right: -6px;
  width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%;
  background: var(--toast-bg); color: var(--toast-ink);
  font-size: calc(14px * var(--font-scale)); line-height: 1; cursor: pointer;
}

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
