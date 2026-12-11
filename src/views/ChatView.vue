<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { compressImage } from '../core/image'
import { getProfile } from '../core/db'
import type { Message } from '../core/types'
import { useI18n } from '../i18n/composables/useI18n'
import {
  translateText, makeTranslationRecord, checkNeverTranslate,
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang, type TranslationRecord,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'

const store = useAppStore()
// 翻译偏好来自共享单例（设置在「我 → 设置」里改，这里只读取生效）
const { autoTranslate, targetLang, setAutoTranslate } = useTranslatePrefs()

// ===== 聊天内容翻译（1:1 复刻微信「翻译消息」，基于 09 规格核心层） =====
// 译文只增不改：独立派生记录，不写回 store.messages、不进协议/中继。
type TransView = 'translated' | 'original'
const transRecords = ref<Map<string, TranslationRecord>>(new Map())
const transViews = ref<Map<string, TransView>>(new Map())
const transBusy = ref<Set<string>>(new Set())
const transMenu = ref<{ id: string; x: number; y: number } | null>(null)

/** 翻译一条消息（微信：长按→翻译）。永不翻译命中只提示，不产出译文。 */
async function doTranslate(m: Message) {
  transMenu.value = null
  if (m.type !== 'text' || !m.plaintext) return
  if (checkNeverTranslate(m.plaintext)) { flash(t('chat.trans.neverTranslate')); return }
  if (transBusy.value.has(m.id)) return
  transBusy.value.add(m.id)
  try {
    const allowCloud = localStorage.getItem(CLOUD_CONSENT_KEY) === '1'
    const res = await translateText(m.plaintext, targetLang.value, { allowCloud })
    if (!res.translated) { flash(t('chat.trans.cannot')); return }
    transRecords.value.set(m.id, makeTranslationRecord(m.id, res, targetLang.value, res.detectedFrom))
    transViews.value.set(m.id, 'translated')
    flash(res.engine === 'cloud' ? t('chat.trans.cloud') : t('chat.trans.local'))
  } catch { flash(t('chat.trans.fail')) }
  finally { transBusy.value.delete(m.id) }
}

/** 单条消息切回原文 / 译文。 */
function toggleTransView(m: Message) {
  const cur = transViews.value.get(m.id) || 'original'
  transViews.value.set(m.id, cur === 'translated' ? 'original' : 'translated')
}

/** 长按/右键消息菜单（微信式）。触摸长按 500ms 触发。 */
let pressTimer: number | undefined
function onTouchStart(m: Message, e: TouchEvent) {
  const t = e.touches[0]
  pressTimer = window.setTimeout(() => {
    transMenu.value = { id: m.id, x: t.clientX, y: t.clientY }
  }, 500)
}
function onTouchEnd() { if (pressTimer) { clearTimeout(pressTimer); pressTimer = undefined } }
function onContextMenu(m: Message, e: MouseEvent) {
  e.preventDefault()
  transMenu.value = { id: m.id, x: e.clientX, y: e.clientY }
}
function closeTransMenu() { transMenu.value = null }
function findMessageAndTranslate(msgId: string) {
  closeTransMenu()
  const m = store.messages.find(x => x.id === msgId)
  if (m) void doTranslate(m)
}
async function copyMessage(msgId: string) {
  const m = store.messages.find(x => x.id === msgId)
  if (!m?.plaintext) return
  try {
    await navigator.clipboard.writeText(m.plaintext)
    flash(t('common.copied'))
  } catch { flash(t('chat.copy.fail')) }
}

/** 自动翻译由设置页控制开关；这里在「开启」瞬间做一次批量翻译 + 数据出境确认。 */
async function onAutoTranslateEnabled() {
  if (!autoTranslate.value) return
  for (const m of store.messages) {
    if (m.type === 'text' && m.from !== store.myPub && !transRecords.value.has(m.id)) void doTranslate(m)
  }
}
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const id = computed(() => String(route.params.convId || ''))
const isSelf = computed(() => id.value === store.SELF_CONV)
const fileInput = ref<HTMLInputElement | null>(null)
const directOpen = ref(false)
const directSelected = ref('')
const directState = ref('idle')
const directSending = ref(false)
const directInput = ref<HTMLInputElement | null>(null)
const directStateLabel = computed(() => {
  if (directSending.value) return t('chat.file.transferring')
  return ({ idle: t('chat.file.waitPick'), connecting: t('chat.direct.connecting'), connected: t('chat.direct.connected'), done: t('common.done'), error: t('chat.direct.failed') } as Record<string, string>)[directState.value] || directState.value
})

const draft = ref('')
const showEmoji = ref(false)
const toast = ref('')
const recording = ref(false)
const recordingSeconds = ref(0)
const listEl = ref<HTMLElement | null>(null)
let recorder: MediaRecorder | null = null
let recChunks: Blob[] = []
let recStart = 0
let timer: number | undefined

const EMOJIS = ['😀','😂','🥹','😍','🤔','😎','😭','😡','👍','👎','👏','🙏','💪','❤️','✨','🎉','🔥','🌹','☕','🍺','🐶','🐱','🌈','🚀']

const myProfileData = ref<{ displayName: string; avatar: string } | null>(null)
const peer = computed(() => store.contactList.find(c => c.pubkey === id.value))
const title = computed(() => isSelf.value
  ? t('home.self')
  : (peer.value ? (peer.value.remark || peer.value.profile?.displayName || t('common.unnamedFriend')) : t('common.unnamedFriend')))

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

async function sendHello() { draft.value = t('chat.hello.default'); await sendText() }

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error('读取失败'))
    r.readAsDataURL(blob)
  })
}

async function scrollBottom() {
  await nextTick()
  if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
}

async function sendText() {
  const text = draft.value.trim()
  if (!text) return
  draft.value = ''
  showEmoji.value = false
  try { await store.send(id.value, { type: 'text', text }) } catch { flash(t('chat.send.failed')); draft.value = text }
  scrollBottom()
}

async function sendEmoji(e: string) {
  showEmoji.value = false
  try { await store.send(id.value, { type: 'emoji', text: e }) } catch { flash(t('chat.send.failed')) }
  scrollBottom()
}

async function onImage(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const { dataUrl, mime } = await compressImage(file)
    await store.send(id.value, { type: 'image', media: { mime, dataUrl } })
  } catch { flash(t('chat.image.failed')) }
  scrollBottom()
}

async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  let ok = 0
  for (const file of files) {
    try {
      const dataUrl = await blobToDataUrl(file)
      // store.send 的类型声明还没跟上 core 的 file 消息，运行时已支持
      await store.send(id.value, {
        type: 'file',
        media: { mime: file.type || 'application/octet-stream', dataUrl, fileName: file.name }
      } as unknown as Parameters<typeof store.send>[1])
      ok++
    } catch { /* 单个文件失败不影响其他文件 */ }
  }
  flash(ok ? (isSelf.value ? t('chat.file.selfDone', { n: ok }) : t('chat.file.sent', { n: ok })) : t('chat.file.failed'))
  scrollBottom()
}

function openFilePicker() { fileInput.value?.click() }

function openDirect() {
  directOpen.value = true
  directSelected.value = ''
  directState.value = 'idle'
  directSending.value = false
  store.resetDirect()
  void store.refresh()
}

async function pickDirectFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  if (!directSelected.value) { flash(t('chat.direct.pickDevice')); return }
  directSending.value = true
  let ok = 0
  for (const file of files) {
    try { await store.directSendFile(file, directSelected.value); ok++ }
    catch { /* 单个失败不影响其余 */ }
  }
  directSending.value = false
  flash(ok ? t('chat.direct.done', { n: ok }) : t('chat.direct.fail'))
}

function deviceName(d: { type: string; name: string }) { return d.name || (d.type === 'phone' ? t('grant.device.phone') : d.type === 'tablet' ? t('grant.device.tablet') : t('grant.device.desktop')) }

function fileSize(dataUrl: string): string {
  const b64 = (dataUrl || '').split(',')[1] || ''
  const bytes = Math.max(0, Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0))
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function toggleRecord() {
  if (recording.value) { recorder?.stop(); return }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    flash(t('chat.record.unsupported')); return
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    recChunks = []
    recorder = new MediaRecorder(stream)
    recorder.ondataavailable = ev => { if (ev.data.size > 0) recChunks.push(ev.data) }
    recorder.onstop = async () => {
      if (timer) window.clearInterval(timer)
      stream.getTracks().forEach(t => t.stop())
      recording.value = false
      const durationMs = Math.max(1000, Date.now() - recStart)
      const blob = new Blob(recChunks, { type: recorder?.mimeType || 'audio/webm' })
      if (!blob.size) return
      try {
        const dataUrl = await blobToDataUrl(blob)
        await store.send(id.value, { type: 'voice', media: { mime: blob.type || 'audio/webm', dataUrl, durationMs } })
      } catch { flash(t('chat.voice.failed')) }
      scrollBottom()
    }
    recStart = Date.now()
    recordingSeconds.value = 0
    recorder.start()
    recording.value = true
    timer = window.setInterval(() => (recordingSeconds.value = Math.floor((Date.now() - recStart) / 1000)), 500)
  } catch { flash(t('chat.mic.denied')) }
}

function playVoice(m: Message) {
  if (!m.media?.dataUrl) return
  const a = new Audio(m.media.dataUrl)
  a.play().catch(() => flash(t('chat.play.failed')))
}

function voiceLabel(m: Message): string {
  const s = Math.max(1, Math.round((m.media?.durationMs || 1000) / 1000))
  return t('time.seconds', { n: s })
}

function timeLabel(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 画布 .chat-time：消息区顶部居中一条「今天 09:18」，不是每条消息都挂时间 */
const chatTimeLabel = computed(() => {
  const first = store.messages[0]
  if (!first) return ''
  const d = new Date(first.ts)
  const now = new Date()
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const yest = new Date(now.getTime() - 86400000)
  const isYest = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = sameDay ? t('time.today') : isYest ? t('time.yesterday') : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

watch(() => store.messages.length, scrollBottom)
watch(() => store.messages.map(m => m.id).join(','), scrollBottom)
// 设置页打开自动翻译后，本聊天页对已有消息补一次翻译
watch(autoTranslate, (on) => { if (on) void onAutoTranslateEnabled() })

onMounted(async () => {
  if (autoTranslate.value) void onAutoTranslateEnabled()
  store.onDirectState((s) => { directState.value = s })
  if (isSelf.value) void store.refresh()
  try {
    const p = await getProfile(store.myPub)
    myProfileData.value = { displayName: p?.displayName || '', avatar: p?.avatar || '' }
  } catch { /* 还没资料 */ }
  await store.loadMessages(id.value)
  scrollBottom()
})
onUnmounted(() => {
  if (timer) window.clearInterval(timer)
  if (recorder?.state === 'recording') recorder.stop()
  store.resetDirect()
})
</script>

<template>
  <section class="nc-page nc-page--chat">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="nc-header__title">{{ title }}</span>
      <button v-if="isSelf && store.directAvailable" class="nc-direct-entry" @click="openDirect">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7Z"/></svg>
        {{ t('chat.direct.title') }}
      </button>
    </header>

    <div ref="listEl" class="nc-chat__messages">
      <div v-if="chatTimeLabel" class="nc-chat__time">{{ chatTimeLabel }}</div>
      <div v-if="!store.messages.length" class="nc-empty nc-empty--guide">
        <div class="nc-empty__icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
        </div>
        <div v-if="isSelf" class="nc-empty__title">{{ t('chat.self.onlyYou') }}</div>
        <div v-else class="nc-empty__title">{{ t('chat.empty.title') }}</div>
        <p v-if="isSelf" class="nc-empty__desc" v-html="t('chat.self.fileHint')"></p>
        <p v-else class="nc-empty__desc" v-html="t('chat.self.startHint')"></p>
        <button v-if="isSelf" class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="openFilePicker">
          <svg class="nc-btn__ic" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.6 12.3 20.7a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/></svg>
          {{ t('chat.tryFile') }}
        </button>
        <p v-if="isSelf && !store.directAvailable" class="nc-hint nc-u-mt-2">{{ t('chat.direct.unsupported') }}</p>
        <button v-if="!isSelf" class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="sendHello">
          <svg class="nc-btn__ic" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>
          {{ t('chat.sayHello') }}
        </button>
        <button v-if="!isSelf" class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="router.push('/add-friend')">{{ t('chat.goAddFriend') }}</button>
      </div>
      <div v-for="m in store.messages" :key="m.id" class="nc-msg" :class="{ 'nc-msg--self': m.from === store.myPub }"
        @contextmenu="onContextMenu(m, $event)" @touchstart.passive="onTouchStart(m, $event)"
        @touchend.passive="onTouchEnd" @touchcancel.passive="onTouchEnd">
        <span class="nc-avatar nc-avatar--sm">
          <img v-if="m.from === store.myPub && myProfileData?.avatar" :src="myProfileData.avatar" alt="" />
          <img v-else-if="m.from !== store.myPub && peer?.profile?.avatar" :src="peer.profile.avatar" alt="" />
          <template v-else>{{ m.from === store.myPub ? (myProfileData?.displayName || t('me.title')).slice(0, 1) : title.slice(0, 1) }}</template>
        </span>
        <div class="nc-msg__body">
          <!-- 画布 .mname：只有对方的消息显示名字；自己的气泡不挂名字（时间在顶部 chat-time） -->
          <div v-if="m.from !== store.myPub" class="nc-msg__sender">{{ title }}</div>
          <!-- text（长按可翻译，1:1 微信：气泡内译文细线分隔 + 原文/译文切换） -->
          <div v-if="m.type === 'text'" class="nc-bubble">
            <div>{{ m.plaintext }}</div>
            <template v-if="transRecords.has(m.id) && transViews.get(m.id) !== 'original'">
              <div class="nc-bubble__trans">
                <div class="nc-bubble__trans-text">{{ transRecords.get(m.id)!.text }}</div>
                <div class="nc-bubble__trans-toggle">
                  <button class="is-on">{{ t('chat.trans.label') }}</button>
                  <button @click.stop="transViews.set(m.id, 'original')">{{ t('chat.trans.original') }}</button>
                </div>
              </div>
            </template>
            <button v-else-if="transRecords.has(m.id)" class="nc-bubble__show-trans" @click.stop="transViews.set(m.id, 'translated')">{{ t('chat.trans.show') }}</button>
          </div>
          <!-- emoji -->
          <div v-else-if="m.type === 'emoji'" class="nc-bubble nc-bubble--emoji">{{ m.plaintext }}</div>
          <!-- image -->
          <div v-else-if="m.type === 'image'" class="nc-bubble nc-bubble--image">
            <img v-if="m.media?.dataUrl" :src="m.media.dataUrl" :alt="t('group.chat.imageAlt')" />
            <span v-else>{{ t('chat.image.placeholder') }}</span>
          </div>
          <!-- file -->
          <a v-else-if="m.type === 'file' && m.media?.dataUrl" class="nc-bubble nc-file"
            :href="m.media.dataUrl" :download="m.media.fileName || t('chat.file.defaultName')">
            <span class="nc-file__icon">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>
            </span>
            <span class="nc-file__body">
              <span class="nc-file__name">{{ m.media.fileName || t('chat.file.defaultName') }}</span>
              <span class="nc-file__size">{{ fileSize(m.media.dataUrl) }} · {{ t('chat.file.tapSave') }}</span>
            </span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v3h16v-3"/></svg>
          </a>
          <div v-else-if="m.type === 'file'" class="nc-bubble">{{ m.media?.fileName || t('chat.file.placeholder') }}</div>
          <!-- voice -->
          <button v-else-if="m.type === 'voice'" class="nc-bubble nc-voice" @click="playVoice(m)">
            <span class="nc-voice__play">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            </span>
            <span>{{ voiceLabel(m) }}</span>
          </button>
          <div v-else class="nc-bubble">{{ m.plaintext || t('chat.msg.placeholder') }}</div>
        </div>
      </div>
    </div>

    <div class="nc-compose">
      <div v-if="recording" class="nc-compose__recording">{{ t('chat.recording.hint', { n: recordingSeconds }) }}</div>
      <div class="nc-compose__row">
        <button class="nc-icon-btn" :aria-label="t('aria.emoji')" @click="showEmoji = !showEmoji">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c.9 1.1 2.1 1.7 3.5 1.7s2.6-.6 3.5-1.7"/><path d="M9 9.5h.01M15 9.5h.01"/></svg>
        </button>
        <label class="nc-icon-btn nc-u-cursor" :aria-label="t('aria.image')">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/></svg>
          <input type="file" accept="image/*" class="nc-u-hidden" @change="onImage" />
        </label>
        <label class="nc-icon-btn nc-u-cursor" :aria-label="t('aria.file')">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.6 12.3 20.7a5 5 0 0 1-7.1-7.1l9.2-9.2a3.3 3.3 0 1 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l8.5-8.5"/></svg>
          <input ref="fileInput" type="file" multiple class="nc-u-hidden" @change="onFiles" />
        </label>
        <button class="nc-icon-btn" :class="{ 'nc-u-danger': recording }" :aria-label="t('aria.voice')" @click="toggleRecord">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>
        </button>
        <textarea v-model="draft" class="nc-compose__input" rows="1" :placeholder="t('chat.input.placeholder')"
          @keydown.enter.exact.prevent="sendText" />
        <button class="nc-btn nc-btn--primary nc-btn--sm" :disabled="!draft.trim()" @click="sendText">{{ t('chat.send') }}</button>
      </div>
      <div v-if="showEmoji" class="nc-emoji-panel">
        <button v-for="e in EMOJIS" :key="e" @click="sendEmoji(e)">{{ e }}</button>
      </div>
    </div>
    <!-- 直连传文件：同一 WiFi 下设备间直连，不经服务器 -->
    <div v-if="directOpen" class="nc-overlay" @click.self="directOpen = false">
      <div class="nc-sheet">
        <div class="nc-sheet__title">{{ t('chat.direct.title') }}</div>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">{{ t('chat.direct.desc') }}</p>

        <div v-if="!store.deviceList.length" class="nc-empty nc-empty--guide">
          <div class="nc-empty__title">{{ t('chat.direct.noDevice') }}</div>
          <p class="nc-empty__desc">{{ t('chat.direct.addDeviceHint') }}</p>
        </div>
        <template v-else>
          <div class="nc-direct-devices">
            <button v-for="d in store.deviceList" :key="d.id" class="nc-direct-device"
              :class="{ 'nc-direct-device--on': directSelected === d.id }" @click="directSelected = d.id">
              <span class="nc-device__icon">
                <svg v-if="d.type === 'phone'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>
                <svg v-else-if="d.type === 'tablet'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="4" y="2" width="16" height="20" rx="3"/><path d="M11 18h2"/></svg>
                <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>
              </span>
              <span class="nc-direct-device__name">{{ deviceName(d) }}</span>
              <svg v-if="directSelected === d.id" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m5 13 4 4L19 7"/></svg>
            </button>
          </div>
          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-3" :disabled="!directSelected || directSending" @click="directInput?.click()">
            {{ t('chat.pickFiles') }}
          </button>
          <input ref="directInput" type="file" multiple class="nc-u-hidden" @change="pickDirectFiles" />
          <p class="nc-hint nc-u-hint-flush nc-u-mt-3">{{ t('chat.status.label') }}{{ directStateLabel }}</p>
        </template>
        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-3" @click="directOpen = false">{{ t('common.close') }}</button>
      </div>
    </div>

    <!-- 长按/右键消息菜单（微信式：复制 / 翻译） -->
    <div v-if="transMenu" class="nc-trans-menu-overlay" @click="closeTransMenu" @contextmenu.prevent="closeTransMenu">
      <div class="nc-trans-menu" :style="{ left: transMenu.x + 'px', top: transMenu.y + 'px' }" @click.stop>
        <button @click="copyMessage(transMenu.id); closeTransMenu()">{{ t('common.copy') }}</button>
        <button class="nc-trans-menu__hi" @click="findMessageAndTranslate(transMenu!.id)">{{ t('chat.trans.short') }}</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>
