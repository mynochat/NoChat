<script setup lang="ts">
// 遇见 · 临时对话（E-F / v1.1）：最后一条消息起 7 天；名片 24h 到期不影响对话。
import NcIcon from '../components/NcIcon.vue'
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { compressImageToBudget } from '../core/image'
import { relay } from '../core/relay'
import { retryMeetMessage, MEET_IMAGE_MAX_BYTES } from '../core/meet'
import type { MeetProfile } from '../core/meet'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const tempPub = computed(() => String(route.params.id || ''))
const profile = ref<MeetProfile | null>(null)
const loading = ref(true)
const draft = ref('')
const busy = ref(false)
const toast = ref('')
const menuOpen = ref(false)
const confirmAction = ref<'' | 'end' | 'forget'>('')
const listEl = ref<HTMLElement | null>(null)
const showEmoji = ref(false)
const imageInput = ref<HTMLInputElement | null>(null)
// MEET-35：图片发送进度（本地压缩 % + 投递中），失败气泡可点「重试」。
const imgPercent = ref(0)
const imgPhase = ref<'' | 'compress' | 'upload'>('')
const retrying = ref('')
const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👎','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

const chat = computed(() => store.meetChats.find(c => c.tempPub === tempPub.value) || null)
const alias = computed(() => chat.value?.alias || profile.value?.alias || t('meet.chat.aliasFallback'))
const avatar = computed(() => chat.value?.avatar || profile.value?.avatar || '')
const expiredProfile = computed(() => !!profile.value && (profile.value.expired || !!profile.value.revoked))
const offline = computed(() => relay.getStatus() === 'offline')
const gone = computed(() => !loading.value && !chat.value && !!profile.value && (profile.value.expired || !!profile.value.revoked))

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}
function timeOf(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
async function scrollBottom() {
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
}

onMounted(async () => {
  await store.meetRefresh()
  profile.value = (await store.meetProfile(tempPub.value)) || null
  await store.meetMarkChatSeen(tempPub.value)
  loading.value = false
  await scrollBottom()
})

function openProfile() {
  router.push({ path: `/meet/u/${tempPub.value}`, query: { from: 'chat' } })
}

async function send() {
  const text = draft.value.trim()
  if (!text || busy.value) return
  busy.value = true
  try {
    const msg = await store.meetSendMessage(tempPub.value, text, { type: 'text' })
    if (!msg) { flash(t('meet.chat.sendFail')); return }
    draft.value = ''
    showEmoji.value = false
    await scrollBottom()
    if (msg.status === 'failed') flash(t('meet.chat.sendFail'))
  } catch { flash(t('meet.chat.sendFail')) }
  finally { busy.value = false }
}

async function sendEmoji(emoji: string) {
  if (busy.value) return
  busy.value = true
  showEmoji.value = false
  try {
    const msg = await store.meetSendMessage(tempPub.value, emoji, { type: 'emoji' })
    if (!msg) { flash(t('meet.chat.sendFail')); return }
    await scrollBottom()
    if (msg.status === 'failed') flash(t('meet.chat.sendFail'))
  } catch { flash(t('meet.chat.sendFail')) }
  finally { busy.value = false }
}

async function onImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || busy.value) return
  busy.value = true
  imgPercent.value = 0
  imgPhase.value = 'compress'
  try {
    // 先按预算自适应压缩（本地，不上传）；压到最小一档仍超预算就明确拒绝，不再发出去必然失败的大包。
    const { dataUrl, mime, overBudget } = await compressImageToBudget(file, {
      maxEdge: 1600, quality: 0.78, budgetBytes: MEET_IMAGE_MAX_BYTES,
      onProgress: p => { imgPercent.value = Math.round(p * 0.7) }
    })
    if (overBudget) { flash('图片太大，压到最小仍超过 10MiB'); return }
    imgPhase.value = 'upload'
    imgPercent.value = 70
    const msg = await store.meetSendMessage(tempPub.value, '', {
      type: 'image', media: { mime, dataUrl },
      onProgress: p => { if (p.phase === 'upload') imgPercent.value = 70 + Math.round(p.percent * 0.3) }
    })
    imgPercent.value = 100
    if (!msg) { flash(t('meet.chat.sendFail')); return }
    await scrollBottom()
    if (msg.status === 'failed') flash('发送失败，可点气泡上的重试')
  } catch { flash(t('meet.chat.sendFail')) }
  finally { busy.value = false; imgPhase.value = ''; imgPercent.value = 0 }
}

/** 失败重投：复用当初那份已签名事件，event id 不变，对方不会看到重复气泡。 */
async function retry(msgId: string) {
  if (busy.value || retrying.value) return
  retrying.value = msgId
  try {
    const r = await retryMeetMessage(tempPub.value, msgId)
    await store.meetRefresh()
    if (r === 'sent') flash('已重新发送')
    else if (r === 'missing') flash('这条消息没有待重试记录')
    else flash('还是发不出去，检查一下网络')
    await scrollBottom()
  } catch { flash(t('meet.chat.sendFail')) }
  finally { retrying.value = '' }
}

async function addFriend() {
  menuOpen.value = false
  if (busy.value) return
  busy.value = true
  try {
    const ok = await store.meetAddFriend(tempPub.value, t('meet.hellos.addGreeting'))
    flash(ok ? t('meet.chat.friendSent') : t('meet.chat.sendFail'))
  } catch { flash(t('meet.chat.sendFail')) }
  finally { busy.value = false }
}

async function doConfirm() {
  const action = confirmAction.value
  confirmAction.value = ''
  if (!action) return
  if (action === 'end') await store.meetEndChat(tempPub.value)
  else await store.meetForget(tempPub.value)
  flash(action === 'end' ? t('meet.chat.ended') : t('meet.profile.hidden'))
  setTimeout(() => router.replace('/meet'), 300)
}
</script>

<template>
  <section class="nc-page nc-page--chat nc-meet-chat">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.push('/meet/hellos')">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <button type="button" class="nc-meet-chat__peer" @click="openProfile">
        <span class="nc-avatar nc-meet-chat__avatar">
          <img v-if="avatar" :src="avatar" :alt="alias" />
          <template v-else>{{ alias.slice(0, 1) }}</template>
        </span>
        <span class="nc-meet-chat__name">{{ alias }}</span>
      </button>
    </header>

    <div class="nc-meet-chat__tip">{{ t('meet.chat.tip') }}</div>
    <div v-if="offline" class="nc-meet-chat__net">{{ t('meet.chat.network') }}</div>
    <div v-if="profile?.revoked" class="nc-meet-chat__status">{{ t('meet.chat.cardRevoked') }}</div>
    <div v-else-if="expiredProfile" class="nc-meet-chat__status nc-meet-chat__expiry">{{ t('meet.chat.cardExpired') }}</div>

    <div v-if="loading" class="nc-meet-chat__loading">
      <span class="nc-spinner"></span>{{ t('common.loading') }}
    </div>

    <div v-else-if="gone" class="nc-meet-chat__gone">
      <p class="nc-meet-chat__expiry">{{ t('meet.chat.expired') }}</p>
      <button class="nc-btn nc-btn--ghost" @click="router.replace('/meet')">{{ t('meet.chat.backSquare') }}</button>
    </div>

    <template v-else>
      <div ref="listEl" class="nc-meet-chat__messages">
        <div v-if="!chat?.messages.length" class="nc-meet-chat__empty">{{ t('meet.chat.empty') }}</div>
        <div
          v-for="m in chat?.messages || []"
          :key="m.id"
          class="nc-meet-bubble"
          :class="m.from === 'me' ? 'is-me' : 'is-them'"
        >
          <span v-if="(m.type || 'text') === 'text'" class="nc-meet-bubble__text">{{ m.text }}</span>
          <span v-else-if="m.type === 'emoji'" class="nc-meet-bubble__emoji">{{ m.text }}</span>
          <span v-else-if="m.type === 'image' && m.media" class="nc-meet-bubble__image">
            <img :src="m.media.dataUrl" :alt="t('meet.chat.imageAlt')" />
          </span>
          <span class="nc-meet-bubble__meta">
            {{ timeOf(m.ts) }}<template v-if="m.status === 'failed'"> · {{ t('meet.chat.failed') }}</template>
            <button
              v-if="m.from === 'me' && m.status === 'failed'"
              type="button"
              class="nc-meet-bubble__retry"
              :disabled="!!retrying"
              @click="retry(m.id)"
            >{{ retrying === m.id ? '重试中…' : '重试' }}</button>
          </span>
        </div>
      </div>

      <div class="nc-meet-chat__compose">
        <div v-if="imgPhase" class="nc-meet-chat__progress">
          <span class="nc-meet-chat__progress-label">{{ imgPhase === 'compress' ? `压缩中 ${imgPercent}%` : `发送中 ${imgPercent}%` }}</span>
          <span class="nc-meet-chat__progress-track"><i :style="{ width: imgPercent + '%' }"></i></span>
        </div>
        <div class="nc-meet-chat__row">
          <button type="button" class="nc-icon-btn" :aria-label="t('aria.emoji')" @click="showEmoji = !showEmoji">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.9 1.1 2.1 1.7 3.5 1.7s2.6-.6 3.5-1.7"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>
          </button>
          <label class="nc-icon-btn nc-u-cursor" :aria-label="t('aria.image')">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg>
            <input ref="imageInput" type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
          </label>
          <input v-model="draft" class="nc-input" maxlength="500" :placeholder="t('meet.chat.placeholder')" @keyup.enter="send" />
          <button class="nc-btn nc-btn--primary" :disabled="busy || !draft.trim()" @click="send">{{ t('meet.chat.send') }}</button>
        </div>
        <div v-if="showEmoji" class="nc-meet-chat__emoji">
          <button v-for="e in EMOJIS" :key="e" type="button" @click="sendEmoji(e)">{{ e }}</button>
        </div>
      </div>
    </template>

    <div v-if="menuOpen" class="nc-meet-menu" @click.self="menuOpen = false">
      <button type="button" class="nc-meet-menu__item" @click="addFriend">{{ t('meet.chat.menuAdd') }}</button>
      <button type="button" class="nc-meet-menu__item" @click="menuOpen = false; confirmAction = 'end'">{{ t('meet.chat.menuEnd') }}</button>
      <button type="button" class="nc-meet-menu__item nc-meet-menu__item--danger" @click="menuOpen = false; confirmAction = 'forget'">{{ t('meet.chat.menuForget') }}</button>
    </div>

    <div v-if="confirmAction" class="nc-modal-scrim" @click.self="confirmAction = ''">
      <div class="nc-modal">
        <p class="nc-modal__text">{{ confirmAction === 'end' ? t('meet.chat.endConfirm') : t('meet.chat.forgetConfirm') }}</p>
        <div class="nc-modal__actions">
          <button class="nc-btn nc-btn--ghost" @click="confirmAction = ''">{{ t('common.cancel') }}</button>
          <button class="nc-btn nc-btn--primary" @click="doConfirm">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>

    <!-- #1093：页眉不放图标；更多菜单入口改为页内右下角悬浮按钮 -->
    <button type="button" class="nc-meet-chat__more" @click="menuOpen = !menuOpen">{{ t('common.more') }}</button>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.nc-meet-chat { position: relative; display: flex; flex-direction: column; }
.nc-meet-chat__more { position: absolute; right: 12px; bottom: calc(118px + var(--safe-bottom, 0px)); z-index: 5; padding: 6px 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text-secondary); font-size: var(--font-xs); font-family: inherit; box-shadow: 0 4px 14px rgba(0, 0, 0, .12); cursor: pointer; }
.nc-meet-chat__peer { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; border: 0; background: transparent; cursor: pointer; }
.nc-meet-chat__avatar { width: 28px; height: 28px; flex: none; border-radius: 8px; overflow: hidden; background: var(--surface-tint); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); }
.nc-meet-chat__avatar img { width: 100%; height: 100%; object-fit: cover; }
.nc-meet-chat__name { font-size: var(--font-sm); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-meet-chat__tip { flex: none; padding: 6px var(--space-4); background: #fff4e5; color: #8a5a00; font-size: var(--font-xs); text-align: center; }
.nc-meet-chat__net { flex: none; padding: 5px var(--space-4); background: var(--danger-soft); color: var(--danger-ink); font-size: var(--font-xs); text-align: center; }
.nc-meet-chat__status { flex: none; padding: 5px var(--space-4); background: var(--surface-tint); color: var(--text-tertiary); font-size: var(--font-xs); text-align: center; }
.nc-meet-chat__expiry { width: 100%; margin: 0; padding: 7px var(--space-4); border-top: 1px solid var(--row-line); border-bottom: 1px solid var(--row-line); border-radius: 0; background: var(--surface-tint); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); line-height: 1.5; text-align: center; }
.nc-meet-chat__loading { display: flex; align-items: center; justify-content: center; gap: var(--space-2); padding: var(--space-8) 0; color: var(--text-tertiary); }
.nc-meet-chat__gone { display: flex; flex-direction: column; align-items: center; gap: var(--space-4); padding: var(--space-8) 0; color: var(--text-secondary); }
.nc-meet-chat__messages { flex: 1; overflow-y: auto; padding: var(--space-4); background: var(--chat-bg); display: flex; flex-direction: column; gap: var(--space-3); }
.nc-meet-chat__empty { margin: auto; color: var(--text-tertiary); font-size: var(--font-sm); }
.nc-meet-bubble { max-width: 78%; display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border-radius: 10px; font-size: var(--font-md); line-height: 1.45; word-break: break-word; }
.nc-meet-bubble.is-me { align-self: flex-end; background: var(--bubble-self); color: var(--bubble-self-ink); }
.nc-meet-bubble.is-them { align-self: flex-start; background: var(--bubble-other); color: var(--bubble-other-ink); border: 1px solid var(--bubble-other-line); }
.nc-meet-bubble__meta { font-size: calc(10px * var(--font-scale)); opacity: .65; align-self: flex-end; display: inline-flex; align-items: center; gap: 6px; }
.nc-meet-bubble__retry { padding: 0 6px; min-height: 18px; border: 1px solid currentColor; border-radius: 4px; background: transparent; color: inherit; font-size: calc(10px * var(--font-scale)); line-height: 16px; cursor: pointer; opacity: .9; }
.nc-meet-bubble__retry:disabled { opacity: .5; cursor: default; }
.nc-meet-bubble__emoji { font-size: calc(36px * var(--font-scale)); line-height: 1.2; }
.nc-meet-bubble__image { max-width: 100%; }
.nc-meet-bubble__image img { display: block; max-width: min(240px, 100%); max-height: 240px; border-radius: 8px; object-fit: cover; }
.nc-meet-chat__compose { flex: none; padding: var(--space-2) var(--space-3); border-top: 1px solid var(--row-line); background: var(--surface); }
.nc-meet-chat__progress { display: flex; align-items: center; gap: var(--space-2); padding: 2px 0 var(--space-2); }
.nc-meet-chat__progress-label { flex: none; color: var(--text-tertiary); font-size: var(--font-xs); }
.nc-meet-chat__progress-track { flex: 1; height: 3px; border-radius: 2px; background: var(--surface-tint); overflow: hidden; }
.nc-meet-chat__progress-track i { display: block; height: 100%; background: var(--primary); transition: width .15s linear; }
.nc-meet-chat__row { display: flex; align-items: center; gap: var(--space-2); }
.nc-meet-chat__row .nc-input { flex: 1; min-width: 0; }
.nc-meet-chat__emoji { display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px; margin-top: var(--space-2); padding: var(--space-2); border: 1px solid var(--row-line); border-radius: var(--radius-sm); background: var(--surface-tint); }
.nc-meet-chat__emoji button { min-height: 36px; border: 0; border-radius: var(--radius-sm); background: transparent; font-size: calc(20px * var(--font-scale)); cursor: pointer; }
.nc-meet-chat__emoji button:active { background: var(--surface); }
.nc-meet-menu { position: fixed; bottom: 158px; right: 12px; z-index: 240; min-width: 160px; padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
.nc-meet-menu__item { width: 100%; padding: 10px 12px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text); font-size: var(--font-sm); text-align: left; cursor: pointer; }
.nc-meet-menu__item:hover { background: var(--surface-tint); }
.nc-meet-menu__item--danger { color: var(--danger); }
</style>
