<script setup lang="ts">
// 视频号 · 公开视频评论抽屉：明文评论（core/circle.ts::listPublicVideoComments）。
import { computed, nextTick, ref, watch } from 'vue'
import NcIcon from './NcIcon.vue'
import { useAppStore } from '../stores/app'
import { addPublicVideoComment, listPublicVideoComments, type PublicVideoComment } from '../core/circle'

const props = defineProps<{ open: boolean; q: string }>()
const emit = defineEmits<{ close: []; updated: [count: number]; toast: [msg: string] }>()

const store = useAppStore()
const list = ref<PublicVideoComment[]>([])
const loading = ref(false)
const text = ref('')
const sending = ref(false)
const toast = ref('')
const input = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const dragY = ref(0)

let flashTimer: ReturnType<typeof setTimeout> | null = null
let startY = 0
const dragging = ref(false)

const count = computed(() => list.value.length)

function flash(msg: string) {
  toast.value = msg
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2200)
}

function nameOf(pub: string): string {
  if (pub === store.myPub) return '我'
  const c = store.contactList.find(x => x.pubkey === pub)
  return (c && (c.remark || c.profile?.displayName)) || pub.slice(0, 8)
}
function avatarOf(pub: string): string {
  return store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}
function timeOf(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return hm
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
}

async function load() {
  if (!props.q) { list.value = []; return }
  loading.value = true
  try { list.value = await listPublicVideoComments(props.q) }
  finally {
    loading.value = false
    emit('updated', list.value.length)
  }
}

watch(() => [props.open, props.q], async ([open]) => {
  dragY.value = 0
  if (!open) { text.value = ''; return }
  await load()
  await nextTick()
  input.value?.focus()
})

async function send() {
  if (sending.value) return
  const body = text.value.trim()
  if (!body) { flash('说点什么吧'); return }
  sending.value = true
  try {
    const ev = await addPublicVideoComment(props.q, body)
    if (!ev) { flash('发送失败，请稍后重试'); return }
    text.value = ''
    await load()
    await nextTick()
    if (listEl.value) listEl.value.scrollTop = 0
  } finally { sending.value = false }
}

function onDown(e: PointerEvent) {
  startY = e.clientY
  dragging.value = true
  ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
}
function onMove(e: PointerEvent) {
  if (!dragging.value) return
  dragY.value = Math.max(0, e.clientY - startY)
}
function onUp() {
  if (!dragging.value) return
  dragging.value = false
  if (dragY.value > 90) emit('close')
  dragY.value = 0
}
</script>

<template>
  <transition name="vc-fade">
    <div v-if="open" class="vc-scrim" @click.self="emit('close')">
      <section
        class="vc-sheet"
        :class="{ 'is-dragging': dragging }"
        :style="{ transform: `translateY(${dragY}px)` }"
        role="dialog" aria-modal="true" aria-label="评论"
      >
        <div class="vc-grab" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp">
          <span aria-hidden="true"></span>
        </div>
        <header class="vc-head">
          <span class="vc-title">{{ count }} 条评论</span>
          <button type="button" class="vc-x" aria-label="关闭" @click="emit('close')"><NcIcon name="x" :size="20" /></button>
        </header>

        <div ref="listEl" class="vc-list">
          <div v-if="loading" class="vc-empty">评论加载中…</div>
          <div v-else-if="!list.length" class="vc-empty">还没有评论，来说两句</div>
          <template v-else>
          <article v-for="c in list" :key="c.id" class="vc-row">
            <span class="vc-avatar">
              <img v-if="avatarOf(c.from)" :src="avatarOf(c.from)" alt="" />
              <template v-else>{{ nameOf(c.from).slice(0, 1) }}</template>
            </span>
            <div class="vc-body">
              <div class="vc-meta"><span class="vc-name">{{ nameOf(c.from) }}</span><span class="vc-time">{{ timeOf(c.ts) }}</span></div>
              <p class="vc-text">{{ c.text }}</p>
            </div>
          </article>
          </template>
        </div>

        <div class="vc-compose">
          <input
            ref="input" v-model="text" class="vc-input" type="text" maxlength="500"
            placeholder="说点什么…" enterkeyhint="send" @keyup.enter="send"
          />
          <button type="button" class="vc-send" :disabled="sending || !text.trim()" @click="send">发送</button>
        </div>
        <div v-if="toast" class="vc-toast">{{ toast }}</div>
      </section>
    </div>
  </transition>
</template>

<style scoped>
.vc-scrim { position: fixed; inset: 0; z-index: 75; background: var(--overlay-scrim); display: flex; align-items: flex-end; justify-content: center; }
.vc-sheet {
  width: 100%; max-width: 520px; height: 62vh; min-height: 45vh; max-height: 70vh;
  display: flex; flex-direction: column;
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px 12px 0 0;
  color: var(--text); transition: transform .18s ease;
}
.vc-sheet.is-dragging { transition: none; }
.vc-grab { flex: none; padding: 6px 0 4px; display: flex; justify-content: center; touch-action: none; cursor: grab; }
.vc-grab span { width: 36px; height: 4px; border-radius: 2px; background: var(--border); }
.vc-head { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 12px 8px 16px; }
.vc-title { font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.vc-x { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: var(--text-secondary); cursor: pointer; }
.vc-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 4px 16px 8px; }
.vc-empty { padding: 48px 0; text-align: center; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale)); }
.vc-row { display: flex; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--row-line); }
.vc-row:last-child { border-bottom: 0; }
.vc-avatar { flex: 0 0 34px; width: 34px; height: 34px; border-radius: 8px; overflow: hidden; background: var(--surface-tint); color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); display: inline-flex; align-items: center; justify-content: center; }
.vc-avatar img { width: 100%; height: 100%; object-fit: cover; }
.vc-body { flex: 1 1 auto; min-width: 0; }
.vc-meta { display: flex; align-items: baseline; gap: 8px; }
.vc-name { font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text); }
.vc-time { font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); }
.vc-text { margin: 4px 0 0; font-size: calc(14px * var(--font-scale)); line-height: 1.5; color: var(--text); white-space: pre-wrap; word-break: break-word; }
.vc-compose { flex: none; display: flex; gap: 8px; padding: 10px 16px calc(10px + env(safe-area-inset-bottom)); border-top: 1px solid var(--row-line); background: var(--surface); }
.vc-input { flex: 1 1 auto; min-width: 0; height: 40px; padding: 0 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); color: var(--text); font-size: calc(14px * var(--font-scale)); outline: none; }
.vc-input:focus { border-color: var(--primary); }
.vc-send { flex: 0 0 auto; min-width: 60px; height: 40px; border: 0; border-radius: 8px; background: var(--primary); color: var(--on-primary); font-size: calc(14px * var(--font-scale)); font-weight: 600; cursor: pointer; }
.vc-send:disabled { opacity: .4; cursor: default; }
.vc-toast { position: absolute; left: 50%; bottom: 78px; transform: translateX(-50%); padding: 8px 14px; border-radius: 8px; background: var(--toast-bg); color: var(--toast-ink); font-size: calc(13px * var(--font-scale)); white-space: nowrap; }
.vc-sheet { position: relative; }
.vc-fade-enter-active, .vc-fade-leave-active { transition: opacity .18s ease; }
.vc-fade-enter-from, .vc-fade-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .vc-sheet { transition: none; } }
</style>
