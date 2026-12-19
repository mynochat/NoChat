<script setup lang="ts">
// 视频号 · 分享面板：封面 / 标题 / 作者 / 短链 + 复制、转聊天、转圈子、二维码。
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import NcIcon from './NcIcon.vue'
import { makeQr } from '../core/qr'
import type { CircleVideo } from '../core/circle-video'

const props = defineProps<{
  open: boolean
  video: CircleVideo | null
  authorName: string
  authorAvatar: string
}>()
const emit = defineEmits<{ close: []; toast: [msg: string] }>()

const router = useRouter()
const showQr = ref(false)
const qr = ref('')
const busy = ref(false)

const link = computed(() => {
  const v = props.video
  if (!v) return ''
  return `${location.origin}/#/v/${v.author}/${v.q}`
})
const title = computed(() => props.video?.caption?.trim() || '视频号视频')
const initial = computed(() => (props.authorName || '视').slice(0, 1))

watch(() => [props.open, props.video?.q], () => {
  showQr.value = false
  qr.value = ''
})

async function copyLink(): Promise<boolean> {
  if (!link.value) return false
  try {
    await navigator.clipboard.writeText(link.value)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = link.value
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    } catch { return false }
  }
}

async function onCopy() {
  const ok = await copyLink()
  emit('toast', ok ? '链接已复制' : '复制失败，请手动复制')
}

async function toChat() {
  const ok = await copyLink()
  if (!ok) { emit('toast', '复制失败，请手动复制'); return }
  emit('close')
  router.push('/messages')
}

function toCircle() {
  const v = props.video
  if (!v) return
  const draft = {
    kind: 'video',
    text: `${title.value}\n${link.value}`,
    video: { q: v.q, author: v.author, caption: v.caption, url: v.remoteUrl || '' },
    ts: Date.now()
  }
  try { sessionStorage.setItem('nochat_circle_draft', JSON.stringify(draft)) } catch { /* 无 sessionStorage 忽略 */ }
  emit('close')
  router.push('/circle/post')
}

async function makeQrCode() {
  if (showQr.value) { showQr.value = false; return }
  if (!link.value) return
  busy.value = true
  try {
    qr.value = await makeQr(link.value, { width: 220, margin: 4 })
    showQr.value = true
  } catch {
    emit('toast', '二维码生成失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <transition name="sh-fade">
    <div v-if="open" class="sh-scrim" @click.self="emit('close')">
      <section class="sh-sheet" role="dialog" aria-modal="true" aria-label="分享视频">
        <div class="sh-grab" aria-hidden="true"></div>
        <header class="sh-head">
          <span class="sh-head__title">分享</span>
          <button type="button" class="sh-x" aria-label="关闭" @click="emit('close')"><NcIcon name="x" :size="20" /></button>
        </header>

        <div class="sh-preview">
          <span class="sh-cover">
            <video v-if="video?.remoteUrl" :src="video.remoteUrl" muted playsinline preload="metadata"></video>
            <img v-else-if="authorAvatar" :src="authorAvatar" alt="" />
            <template v-else>{{ initial }}</template>
          </span>
          <div class="sh-meta">
            <div class="sh-title">{{ title }}</div>
            <div class="sh-author">@{{ authorName }}</div>
            <div class="sh-link">{{ link }}</div>
          </div>
        </div>

        <div v-if="showQr" class="sh-qr">
          <img v-if="qr" :src="qr" alt="视频二维码" />
          <div class="sh-qr__tip">扫码打开这条视频</div>
          <button type="button" class="sh-qr__close" @click="showQr = false">收起二维码</button>
        </div>

        <div class="sh-actions">
          <button type="button" class="sh-act" @click="onCopy">
            <span class="sh-act__ico"><NcIcon name="copy" :size="22" /></span>
            <span>复制链接</span>
          </button>
          <button type="button" class="sh-act" @click="toChat">
            <span class="sh-act__ico"><NcIcon name="send" :size="22" /></span>
            <span>转聊天</span>
          </button>
          <button type="button" class="sh-act" @click="toCircle">
            <span class="sh-act__ico"><NcIcon name="square-pen" :size="22" /></span>
            <span>转圈子</span>
          </button>
          <button type="button" class="sh-act" :disabled="busy" @click="makeQrCode">
            <span class="sh-act__ico"><NcIcon name="qr-code" :size="22" /></span>
            <span>二维码</span>
          </button>
        </div>

        <button type="button" class="sh-cancel" @click="emit('close')">取消</button>
      </section>
    </div>
  </transition>
</template>

<style scoped>
.sh-scrim { position: fixed; inset: 0; z-index: 70; background: var(--overlay-scrim); display: flex; align-items: flex-end; justify-content: center; }
.sh-sheet {
  width: 100%; max-width: 520px; padding: 6px 16px calc(14px + env(safe-area-inset-bottom));
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px 12px 0 0;
  color: var(--text);
}
.sh-grab { width: 36px; height: 4px; margin: 4px auto 6px; border-radius: 2px; background: var(--border); }
.sh-head { display: flex; align-items: center; justify-content: space-between; height: 36px; }
.sh-head__title { font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.sh-x { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: var(--text-secondary); cursor: pointer; }
.sh-preview { display: flex; gap: 12px; margin-top: 8px; padding: 10px; border: 1px solid var(--row-line); border-radius: 8px; }
.sh-cover { flex: 0 0 78px; width: 78px; height: 104px; border-radius: 8px; overflow: hidden; background: var(--surface-tint); border: 1px solid var(--row-line); color: var(--text-tertiary); font-size: calc(24px * var(--font-scale)); display: inline-flex; align-items: center; justify-content: center; }
.sh-cover video, .sh-cover img { width: 100%; height: 100%; object-fit: cover; display: block; background: #000; }
.sh-meta { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.sh-title { font-size: calc(15px * var(--font-scale)); font-weight: 600; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sh-author { font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.sh-link { margin-top: auto; font-size: calc(11px * var(--font-scale)); color: var(--text-tertiary); word-break: break-all; line-height: 1.4; }
.sh-qr { margin-top: 10px; padding: 12px; border: 1px solid var(--row-line); border-radius: 8px; text-align: center; }
.sh-qr img { width: 180px; height: 180px; display: block; margin: 0 auto; background: var(--qr-bg); }
.sh-qr__tip { margin-top: 4px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.sh-qr__close { margin-top: 6px; border: 0; background: transparent; color: var(--primary); font-size: calc(13px * var(--font-scale)); cursor: pointer; }
.sh-actions { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 14px; }
.sh-act { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 8px 0; border: 1px solid var(--row-line); border-radius: 8px; background: var(--surface); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); cursor: pointer; }
.sh-act:active { background: var(--surface-tint); }
.sh-act__ico { width: 40px; height: 40px; display: inline-flex; align-items: center; justify-content: center; border-radius: 8px; background: var(--surface-tint); color: var(--text); }
.sh-cancel { width: 100%; margin-top: 12px; min-height: 44px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font-size: calc(15px * var(--font-scale)); cursor: pointer; }
.sh-fade-enter-active, .sh-fade-leave-active { transition: opacity .18s ease; }
.sh-fade-enter-from, .sh-fade-leave-to { opacity: 0; }
</style>
