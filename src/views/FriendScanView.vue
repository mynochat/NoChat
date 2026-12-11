<script setup lang="ts">
// 扫一扫（画布 #friend-scan，01 篇 S17）
// 画布口径：navbar「扫一扫」+ 右上加号 → 280×280 取景框（2px 品牌色描边、radius 14、margin 60 auto）
// → 框里一枚二维码示意图 + 一条扫描线 → 提示「把朋友的身份二维码放进框里」
// → 两个描边按钮「扫到好友码」「扫不到码」。
// 真机走 getUserMedia + BarcodeDetector；不给相机就退回手动输入NC号，别留死路（S17）。
import { ref, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useQrScanner } from '../core/qrScan'
import { parseCard } from '../core/friend'
import type { Profile } from '../core/types'
import FriendScanResultView from './FriendScanResultView.vue'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t, locale } = useI18n()

type ResultState = 'ok' | 'fail'

const result = ref<ResultState | null>(null)
const peer = ref<Profile | null>(null)
const peerNC = ref('')
const failReason = ref('')

// 名片里不带NC号（见 core/types 的 Profile），号码存在本机号码表里；查得到就显示，查不到就不显示
function lookupNC(pub: string): string {
  try {
    const raw = localStorage.getItem('nochat-nc-map')
    const map = raw ? JSON.parse(raw) as Record<string, string> : {}
    return map[pub] || ''
  } catch { return '' }
}

const videoEl = ref<HTMLVideoElement | null>(null)
// 先请求相机权限，再选解码器：BarcodeDetector 缺失（iOS Safari）也能打开相机，
// 由本地 jsQR 兜底；权限被拒/相机占用/无相机 API 的状态直接驱动提示与手动输入入口。
const { state, start, stop } = useQrScanner({ video: videoEl, onCode })

// 扫到的内容先验签：签名对不上就是被改过的码，按「不是名片码」处理
async function onCode(text: string) {
  if (result.value) return
  try {
    const p = await parseCard(text)
    stop()
    peer.value = p
    peerNC.value = lookupNC(p.pubkey)
    failReason.value = ''
    result.value = 'ok'
  } catch {
    stop()
    failReason.value = 'tampered'
    result.value = 'fail'
  }
}


// 「扫不到码」：不是名片码 / 太模糊 / 被改过，共用一张失败页，文案不同（S19）
function manualFail() {
  stop()
  failReason.value = 'unreadable'
  result.value = 'fail'
}

function retry() {
  result.value = null
  peer.value = null
  peerNC.value = ''
  failReason.value = ''
  state.value = 'idle'
}

function backToInput() { router.push('/add-friend/no') }

onMounted(() => { /* 让用户主动点「扫到好友码」才开相机，避免一进页面就弹授权 */ })
onUnmounted(stop)
</script>

<template>
  <section class="nc-page nc-page--form">
    <!-- 结果页：识别成功 / 没识别到，共用一张页面，只换图标和文案 -->
    <FriendScanResultView
      v-if="result"
      :state="result"
      :profile="peer"
      :nc="peerNC"
      :reason="failReason"
      @retry="retry"
      @back="backToInput"
    />

    <template v-else>
      <header class="nc-header nc-header--center">
        <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
        </button>
        <span class="nc-header__title">{{ t('friend.scan.title') }}</span>
        <button class="nc-icon-btn" aria-label="按NC号加好友" @click="backToInput">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
        </button>
      </header>

      <div class="nc-page__body nc-page__scroll">
        <!-- 画布 .scan-frame：280×280、2px --brand 描边、radius 14、margin 60 auto -->
        <div class="nc-scan__frame">
          <video v-show="state === 'scanning'" ref="videoEl" class="nc-scan__video" playsinline muted></video>

          <!-- 未开相机时的二维码示意图（画布同款装饰块） -->
          <svg v-if="state !== 'scanning'" class="nc-scan__ghost" viewBox="0 0 200 200" aria-hidden="true">
            <rect width="200" height="200" fill="var(--bg)" />
            <g fill="var(--text-tertiary)" opacity=".38">
              <rect x="24" y="24" width="44" height="44" rx="4" />
              <rect x="36" y="36" width="20" height="20" rx="2" fill="var(--surface)" />
              <rect x="132" y="24" width="44" height="44" rx="4" />
              <rect x="144" y="36" width="20" height="20" rx="2" fill="var(--surface)" />
              <rect x="24" y="132" width="44" height="44" rx="4" />
              <rect x="36" y="144" width="20" height="20" rx="2" fill="var(--surface)" />
              <rect x="86" y="26" width="10" height="10" /><rect x="106" y="26" width="10" height="10" />
              <rect x="86" y="46" width="10" height="10" /><rect x="106" y="46" width="10" height="10" />
              <rect x="26" y="86" width="10" height="10" /><rect x="46" y="86" width="10" height="10" />
              <rect x="66" y="86" width="10" height="10" /><rect x="86" y="86" width="10" height="10" />
              <rect x="106" y="86" width="10" height="10" /><rect x="126" y="86" width="10" height="10" />
              <rect x="146" y="86" width="10" height="10" /><rect x="166" y="86" width="10" height="10" />
              <rect x="86" y="106" width="10" height="10" /><rect x="126" y="106" width="10" height="10" />
              <rect x="166" y="106" width="10" height="10" />
              <rect x="86" y="126" width="10" height="10" /><rect x="106" y="126" width="10" height="10" />
              <rect x="146" y="126" width="10" height="10" /><rect x="166" y="126" width="10" height="10" />
              <rect x="86" y="146" width="10" height="10" /><rect x="126" y="146" width="10" height="10" />
              <rect x="86" y="166" width="10" height="10" /><rect x="106" y="166" width="10" height="10" />
              <rect x="146" y="166" width="10" height="10" />
            </g>
          </svg>

          <!-- 扫描线：画布 .scan-line，left/right 20、高 2、品牌色 + 微光 -->
          <div v-if="state !== 'denied' && state !== 'unsupported' && state !== 'failed'" class="nc-scan__line"></div>
        </div>

        <p class="nc-scan__tip">{{ t('friend.scan.hint') }}</p>

        <p v-if="state === 'denied'" class="nc-hint nc-warn nc-u-mx-4">{{ t('friend.scan.noCamera') }}</p>
        <p v-else-if="state === 'unsupported'" class="nc-hint nc-warn nc-u-mx-4">{{ t('friend.scan.unsupported') }}</p>
        <p v-else-if="state === 'failed'" class="nc-hint nc-warn nc-u-mx-4">{{ t('identity.scan.cameraBusy') }}</p>

        <div class="nc-scan__acts">
          <button class="nc-btn nc-btn--secondary nc-btn--block" :disabled="state === 'starting'" @click="start">
            {{ state === 'scanning' ? t('friend.scan.scanning') : state === 'starting' ? t('identity.scan.openingCamera') : (state === 'denied' || state === 'failed') ? t('pair.cam.retry') : t('friend.scan.found') }}
          </button>
          <button class="nc-btn nc-btn--secondary nc-btn--block" @click="manualFail">{{ t('friend.scan.notFound') }}</button>
        </div>

        <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="backToInput">{{ t('friend.scan.byNC') }}</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
/* 画布 .scan-frame：280×280、2px 品牌色描边、radius 14、margin 60 auto */
.nc-scan__frame {
  position: relative;
  width: 280px;
  height: 280px;
  margin: 60px auto;
  border: 2px solid var(--primary);
  border-radius: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--bg);
}
.nc-scan__ghost { width: 200px; height: 200px; border-radius: var(--radius-sm); }
.nc-scan__video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }

/* 画布 .scan-line */
.nc-scan__line {
  position: absolute;
  left: 20px;
  right: 20px;
  top: 50%;
  height: 2px;
  background: var(--primary);
  box-shadow: 0 0 8px var(--primary);
  animation: nc-scan-sweep 2.4s ease-in-out infinite;
}
@keyframes nc-scan-sweep {
  0%, 100% { transform: translateY(-96px); }
  50% { transform: translateY(96px); }
}
@media (prefers-reduced-motion: reduce) {
  .nc-scan__line { animation: none; }
}

/* 画布 .scan-tip：13 号 --text-2、margin-bottom 20 */
.nc-scan__tip {
  margin: 0 16px 20px;
  font-size: 13px;
  text-align: center;
  color: var(--text-secondary);
}

.nc-scan__acts { display: flex; flex-direction: column; gap: 10px; padding: 0 16px; }
</style>
