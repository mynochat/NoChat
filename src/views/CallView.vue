<script setup lang="ts">
// 通话 · 语音 / 视频（画布 #chat-voice-call、#chat-video-call，01 篇 S67 / S101）
//
// 画布口径：
//   语音：白底顶栏「语音通话」左返回；中间竖排 118 圆头像 + 名字 19-600 + 「语音通话 · 端到端加密 · 00:08」；
//         底部 104 高操作条，56 圆钮（浅蓝底 --primary-soft / 深字），挂断是红底白字。
//   视频：没有顶栏，整屏是对方画面（深色渐变 + 人像插画），顶部居中名字与「视频通话 · 端到端加密 · 00:12」，
//         右下角 96×132 自己的小画面；底部同一条操作条。
//
// 这一版没有接 WebRTC：不谎报「已接通对方」。计时从进入本页开始走，文案固定带「端到端加密」（S67 要求常显），
// 挂断回到会话页。真正的音视频链路接上后，只需把 startedAt 改成收到 answer 的时刻。
//
// 画布待修项②：视频页顶部那块米色圆斑不要了——本页视频背景里没有圆斑，只有渐变 + 人像。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const convId = computed(() => String(route.params.convId || ''))
const isVideo = computed(() => String(route.query.video || '') === '1')

const peer = computed(() => store.contactList.find(c => c.pubkey === convId.value))
const peerName = computed(() =>
  peer.value ? (peer.value.remark || peer.value.profile?.displayName || t('common.unnamedFriend')) : t('common.unnamedFriend'))
const peerAvatar = computed(() => peer.value?.profile?.avatar || '')

const muted = ref(false)
const speaker = ref(false)
const flipped = ref(false)
const seconds = ref(0)
const toast = ref('')
let timer: number | undefined

const clock = computed(() => {
  const m = String(Math.floor(seconds.value / 60)).padStart(2, '0')
  const s = String(seconds.value % 60).padStart(2, '0')
  return `${m}:${s}`
})

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 2400)
}

function toggleMute() {
  muted.value = !muted.value
  flash(muted.value ? t('call.muted') : t('call.unmuted'))
}
function toggleSpeaker() {
  speaker.value = !speaker.value
  flash(speaker.value ? t('call.speakerOn') : t('call.speakerOff'))
}
function toggleFlip() {
  flipped.value = !flipped.value
  flash(flipped.value ? t('call.flipOn') : t('call.flipOff'))
}

/** 语音 ↔ 视频切换：画布两屏共用同一个通话会话，只换画面形态。 */
function switchMode() {
  router.replace({ path: `/call/${convId.value}`, query: isVideo.value ? {} : { video: '1' } })
}

function hangup() {
  if (timer) { clearInterval(timer); timer = undefined }
  router.replace(`/chat/${convId.value}`)
}

function backToChat() { router.replace(`/chat/${convId.value}`) }

onMounted(async () => {
  timer = window.setInterval(() => { seconds.value++ }, 1000)
  try { await store.refresh() } catch { /* 离线也能看到名字 */ }
})
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <section class="call" :class="{ 'call--video': isVideo }">
    <!-- 语音：画布 .navbar.dark（白底、居中标题、左返回） -->
    <header v-if="!isVideo" class="call__nav">
      <button class="call__back" :aria-label="t('aria.back')" @click="backToChat">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>
      </button>
      <span class="call__ttl">{{ t('call.voice') }}</span>
      <span class="call__act" />
    </header>

    <div class="call__screen">
      <!-- 视频：画布 .call-video（渐变 + 人像全画在 SVG 里，CSS 不写裸色） -->
      <template v-if="isVideo">
        <svg class="call__remote" viewBox="0 0 390 844" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="vcSky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#3a5170" />
              <stop offset="0.58" stop-color="#1d2b41" />
              <stop offset="1" stop-color="#0c1420" />
            </linearGradient>
            <radialGradient id="vcRoom" cx="0.26" cy="0.14" r="0.9">
              <stop offset="0" stop-color="#8aa4c8" stop-opacity=".32" />
              <stop offset="1" stop-color="#8aa4c8" stop-opacity="0" />
            </radialGradient>
          </defs>
          <rect width="390" height="844" fill="url(#vcSky)" />
          <rect width="390" height="844" fill="url(#vcRoom)" />
          <path d="M0 606h390" stroke="#16233a" stroke-width="3" />
          <ellipse cx="195" cy="884" rx="232" ry="290" fill="#22364f" />
          <rect x="179" y="540" width="32" height="66" rx="14" fill="#d7a884" />
          <circle cx="195" cy="498" r="62" fill="#eccfab" />
          <path d="M133 498Q133 416 195 416Q257 416 257 498Q257 458 244 452Q220 440 195 440Q170 440 146 452Q133 458 133 498Z" fill="#2b303b" />
        </svg>

        <div class="call__head">
          <div class="call__name call__name--onvideo">{{ peerName }}</div>
          <div class="call__sub call__sub--onvideo">{{ t('call.video') }} · {{ t('about.e2ee') }} · {{ clock }}</div>
        </div>

        <div class="call__self">
          <img v-if="peerAvatar" :src="peerAvatar" alt="" />
          <svg v-else viewBox="0 0 96 132" preserveAspectRatio="none" aria-hidden="true">
            <rect width="96" height="132" fill="#1b2740" />
            <circle cx="48" cy="54" r="20" fill="#f0c9a4" />
            <path d="M26 52Q26 28 48 28Q70 28 70 52Q64 38 48 38Q32 38 26 52Z" fill="#2f2a26" />
            <ellipse cx="48" cy="132" rx="34" ry="46" fill="#2b3a56" />
          </svg>
        </div>
      </template>

      <!-- 语音：竖排居中，头像 118 圆 -->
      <template v-else>
        <span class="call__avatar">
          <img v-if="peerAvatar" :src="peerAvatar" alt="" />
          <svg v-else viewBox="0 0 96 96" aria-hidden="true">
            <rect width="96" height="96" fill="#cfdcec" />
            <circle cx="48" cy="40" r="21" fill="#f3c9a2" />
            <path d="M26 38Q26 15 48 15Q70 15 70 38Q64 24 48 24Q32 24 26 38Z" fill="#33312f" />
            <ellipse cx="48" cy="97" rx="34" ry="30" fill="#5f7391" />
          </svg>
        </span>
        <div class="call__name">{{ peerName }}</div>
        <div class="call__sub">{{ t('call.voice') }} · {{ t('about.e2ee') }} · {{ clock }}</div>
      </template>
    </div>

    <!-- 画布 .call-acts：104 高、上边框、56 圆钮、gap 26 -->
    <div class="call__acts">
      <button class="call__btn" :class="{ 'call__btn--on': muted }" :aria-label="muted ? t('call.unmute') : t('call.mute')" @click="toggleMute">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="9" rx="3"/><path d="M5 10v4a7 7 0 0 0 14 0v-4"/><path d="M12 17v3"/><path v-if="muted" d="M4 4l16 16"/></svg>
      </button>

      <button class="call__btn call__btn--hang" :aria-label="t('call.hangup')" @click="hangup">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 10c6-5 12-5 18 0v4l-5-1-1-3c-2-1-4-1-6 0l-1 3-5 1z"/></svg>
      </button>

      <button
        v-if="!isVideo"
        class="call__btn"
        :class="{ 'call__btn--on': speaker }"
        :aria-label="speaker ? t('call.speakerOff') : t('call.speaker')"
        @click="toggleSpeaker"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 9h3l4-4v14l-4-4H4z"/><path d="M16 9a4 4 0 0 1 0 6"/></svg>
      </button>

      <button
        v-else
        class="call__btn"
        :class="{ 'call__btn--on': flipped }"
        :aria-label="flipped ? t('call.front') : t('call.flip')"
        @click="toggleFlip"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><path d="M9.5 12.5a3 3 0 0 1 5 0"/><path d="M14.5 15.5a3 3 0 0 1-5 0"/></svg>
      </button>

      <!-- 画布两屏之间可互切（S67 的第四钮「切视频」，视频侧镜像为「切语音」） -->
      <button class="call__btn" :aria-label="isVideo ? t('call.toVoice') : t('call.toVideo')" @click="switchMode">
        <svg v-if="!isVideo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.2"/></svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 9h3l4-4v14l-4-4H4z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M19 15a5 5 0 0 0 0-6"/></svg>
      </button>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 整屏：上顶栏 / 中画面 / 下操作条，铺满 bare shell */
.call {
  height: 100%; display: flex; flex-direction: column;
  background: var(--surface); color: var(--text);
}

/* 画布 .navbar.dark：白底、下边框、居中 17 号标题 */
.call__nav {
  flex: 0 0 auto; position: relative;
  min-height: 50px; display: flex; align-items: center; justify-content: center;
  padding: var(--safe-top) 14px 0;
  background: var(--surface);
  border-bottom: 1px solid var(--row-line);
  color: var(--text);
}
.call__ttl { font-size: 17px; font-weight: 600; }
.call__back {
  position: absolute; left: 4px; bottom: 3px;
  width: var(--tap-target); height: var(--tap-target);
  display: flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: var(--text); cursor: pointer;
}
.call__act { position: absolute; right: 14px; }

/* 画布 .call-screen */
.call__screen {
  flex: 1; min-height: 0; position: relative; overflow: hidden;
  background: var(--primary-wash);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  color: var(--text);
}

/* 画布 .call-avatar */
.call__avatar {
  width: 118px; height: 118px; border-radius: 50%; overflow: hidden;
  margin: 0 auto 18px; border: 2px solid var(--border);
  background: var(--primary-soft); display: block;
}
.call__avatar img, .call__avatar svg { width: 100%; height: 100%; object-fit: cover; display: block; }

.call__name { font-size: 19px; font-weight: 600; }
.call__sub { font-size: var(--font-xs); color: var(--text-secondary); }

/* 画布 .call-video / .call-head / .call-self */
.call__remote { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.call__head {
  position: absolute; left: 0; right: 0; top: calc(18px + var(--safe-top));
  text-align: center; color: var(--on-brand);
}
.call__name--onvideo { color: var(--on-brand); }
.call__sub--onvideo { color: var(--on-brand-soft); margin-top: 6px; }
.call__self {
  position: absolute; right: 14px; bottom: 16px;
  width: 96px; height: 132px; border-radius: 10px; overflow: hidden;
  border: 1px solid var(--on-brand-soft);
  /* 自己的小画面永远是深底（相机预览位），用 toast 那套深色玻璃，不跟随主题变白 */
  background: var(--toast-bg);
}
.call__self img, .call__self svg { width: 100%; height: 100%; object-fit: cover; display: block; }

/* 画布 .call-acts */
.call__acts {
  flex: 0 0 104px; height: 104px;
  display: flex; align-items: center; justify-content: center; gap: 26px;
  background: var(--surface);
  border-top: 1px solid var(--row-line);
  padding-bottom: var(--safe-bottom);
}
.call__btn {
  width: 56px; height: 56px; flex: none;
  display: flex; align-items: center; justify-content: center;
  border: 0; border-radius: 50%;
  background: var(--primary-soft); color: var(--text);
  cursor: pointer;
}
.call__btn svg { width: 24px; height: 24px; }
.call__btn--on { background: var(--primary); color: var(--on-primary); }
.call__btn--hang { background: var(--danger); color: var(--on-danger); }

/* 视频屏整屏是深色画面，操作条压暗一档，避免白条太抢眼（画布同为白条，这里只调边框） */
.call--video .call__acts { border-top-color: var(--border); }
</style>
