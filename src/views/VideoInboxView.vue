<script setup lang="ts">
// 视频号互动消息：赞与收藏 / 评论与@ / 新增关注 三段 Tab。
// 数据只来自本机 video-inbox；回复走公开评论协议，并把本机回执写回列表，失败可重试。
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import NcIcon from '../components/NcIcon.vue'
import { useAppStore } from '../stores/app'
import { addPublicVideoComment } from '../core/circle'
import {
  addVideoInboxItem, groupVideoInbox, listVideoInbox, markVideoInboxRead, type VideoInboxItem
} from '../core/video-inbox'
import { useI18n } from '../i18n/composables/useI18n'

type InboxTab = 'likes' | 'comments' | 'follows'
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()
const items = ref<VideoInboxItem[]>([])
const tab = ref<InboxTab>('likes')
const replyTo = ref<VideoInboxItem | null>(null)
const replyText = ref('')
const busy = ref(false)
const error = ref('')

const groups = computed(() => groupVideoInbox(items.value))
const shown = computed(() => groups.value[tab.value])
const emptyText = computed(() => tab.value === 'likes'
  ? '还没有人赞或收藏你的视频'
  : tab.value === 'comments' ? '还没有评论和 @' : '还没有新增关注')

function fromName(it: VideoInboxItem): string {
  return it.fromName || it.fromPub.slice(0, 8)
}
function actionText(it: VideoInboxItem): string {
  switch (it.kind) {
    case 'like': return '赞了你的视频'
    case 'favorite': return '收藏了你的视频'
    case 'mention': return '在评论中 @了你'
    case 'comment': return '评论了你的视频'
    case 'follow': return '关注了你'
  }
}
function timeText(ts: number): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}月${d.getDate()}日`
}
function openItem(it: VideoInboxItem): void {
  if (it.q) router.push(`/v?q=${encodeURIComponent(it.q)}`)
  else router.push(`/v/${it.fromPub}`)
}
function startReply(it: VideoInboxItem): void {
  if (!it.q) return
  replyTo.value = it
  replyText.value = ''
  error.value = ''
}
async function sendReply(): Promise<void> {
  const target = replyTo.value
  const text = replyText.value.trim()
  if (!target?.q || !text || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const ev = await addPublicVideoComment(target.q, text)
    if (!ev) throw new Error('reply failed')
    await addVideoInboxItem({
      kind: 'comment',
      fromPub: store.myPub,
      fromName: '我',
      q: target.q,
      text: `回复 @${fromName(target)}：${text}`,
      ts: Date.now()
    })
    items.value = await listVideoInbox()
    replyTo.value = null
    replyText.value = ''
  } catch {
    error.value = '回复没发出，请重试'
  } finally { busy.value = false }
}

onMounted(async () => {
  items.value = await listVideoInbox()
  await markVideoInboxRead()
})
</script>

<template>
  <section class="nc-page nc-page--form vi-root">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.push('/v')"><NcIcon name="arrow-left" :size="20" /></button>
      <span class="nc-header__title">{{ t('video.feed.inbox') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <nav class="vi-tabs" aria-label="互动分类">
      <button type="button" :class="{ 'is-on': tab === 'likes' }" @click="tab = 'likes'">赞与收藏</button>
      <button type="button" :class="{ 'is-on': tab === 'comments' }" @click="tab = 'comments'">评论与@</button>
      <button type="button" :class="{ 'is-on': tab === 'follows' }" @click="tab = 'follows'">新增关注</button>
    </nav>

    <div class="nc-page__body nc-page__scroll vi-body">
      <p v-if="!shown.length" class="vi-empty">{{ emptyText }}</p>
      <article v-for="it in shown" :key="it.id" class="vi-item" @click="openItem(it)">
        <span class="vi-ico">
          <NcIcon :name="it.kind === 'follow' ? 'user-plus' : it.kind === 'comment' || it.kind === 'mention' ? 'message-square' : 'heart'" :size="18" />
        </span>
        <span class="vi-main">
          <b>{{ fromName(it) }}</b>
          <span>{{ actionText(it) }}</span>
          <em v-if="it.text">{{ it.text }}</em>
        </span>
        <span class="vi-time">{{ timeText(it.ts) }}</span>
        <button v-if="it.q && (tab === 'comments' || tab === 'likes')" type="button" class="vi-reply" @click.stop="startReply(it)">回复</button>
      </article>
      <p class="vi-tip">互动只存在本机；已读游标保存在本机。</p>
    </div>

    <div v-if="replyTo" class="vi-scrim" @click.self="replyTo = null">
      <section class="vi-replybox" role="dialog" aria-modal="true" aria-label="回复">
        <header><b>回复 @{{ fromName(replyTo) }}</b><button type="button" aria-label="关闭" @click="replyTo = null"><NcIcon name="x" :size="18" /></button></header>
        <textarea v-model="replyText" rows="3" maxlength="1000" placeholder="写下你的回复"></textarea>
        <p v-if="error" class="vi-error">{{ error }}</p>
        <footer>
          <button type="button" @click="replyTo = null">{{ t('common.cancel') }}</button>
          <button type="button" class="vi-send" :disabled="!replyText.trim() || busy" @click="sendReply">发送</button>
        </footer>
      </section>
    </div>
  </section>
</template>

<style scoped>
.vi-root { background: var(--bg); }
.vi-tabs { display: flex; border-bottom: 1px solid var(--row-line); background: var(--surface); }
.vi-tabs button { flex: 1; min-height: 44px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale)); }
.vi-tabs button.is-on { border-bottom-color: var(--primary); color: var(--text); font-weight: 600; }
.vi-body { padding: 0 16px calc(20px + var(--safe-bottom)); }
.vi-empty { padding: 56px 0; text-align: center; color: var(--text-tertiary); font-size: calc(13px * var(--font-scale)); }
.vi-item { display: flex; align-items: flex-start; gap: 10px; min-height: 64px; padding: 10px 0; border-bottom: 1px solid var(--row-line); cursor: pointer; }
.vi-ico { flex: none; width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--primary-soft); color: var(--primary); }
.vi-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: calc(13px * var(--font-scale)); color: var(--text-secondary); }
.vi-main b { color: var(--text); font-weight: 600; }
.vi-main em { color: var(--text-tertiary); font-style: normal; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vi-time { flex: none; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); }
.vi-reply { flex: none; min-height: 30px; padding: 0 10px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); }
.vi-tip { margin: 18px 0 0; color: var(--text-tertiary); font-size: calc(12px * var(--font-scale)); line-height: 1.6; }
.vi-scrim { position: fixed; inset: 0; z-index: 70; display: flex; align-items: flex-end; justify-content: center; background: var(--overlay-scrim); }
.vi-replybox { width: 100%; max-width: 480px; padding: 12px 16px calc(16px + var(--safe-bottom)); border-radius: var(--radius-md) var(--radius-md) 0 0; background: var(--surface); }
.vi-replybox header { display: flex; align-items: center; justify-content: space-between; min-height: 40px; }
.vi-replybox header button { border: 0; background: transparent; color: var(--text-tertiary); }
.vi-replybox textarea { width: 100%; box-sizing: border-box; margin-top: 8px; padding: 10px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface-tint); color: var(--text); font: inherit; }
.vi-replybox footer { display: flex; gap: 8px; margin-top: 10px; }
.vi-replybox footer button { flex: 1; min-height: 40px; border: 1px solid var(--border); border-radius: var(--radius-xs); background: var(--surface); color: var(--text-secondary); }
.vi-replybox footer .vi-send { border-color: var(--primary); background: var(--primary); color: var(--on-primary); }
.vi-error { margin: 6px 0 0; color: var(--danger-ink); font-size: calc(12px * var(--font-scale)); }
</style>