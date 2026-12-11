<script setup lang="ts">
// 添加设备（唯一入口，方案 §1.2 路径 B / §2.3）
//
// 单页双角色，用 query 区分：
//   无 query              → 发起页：新设备出码 + 180s 倒计时 + 「输入身份码」兜底
//   ?s=<session>&x=<xPub> → 批准页：已登录的一端核对 6 位核验码 + 身份指纹后再授权
//
// 方向铁律：**新设备永远出码，其它端永远扫**。不再有"谁是老设备谁是新的"。
//
// 安全铁律（04 篇 §6.5 S-6.5-1..4）：
//   - 扫到 ≠ 授权。两端都必须把 6 位核验码（SAS）与身份指纹（公钥前 6 位）摆到屏幕上，
//     用户肉眼比对一致并勾选后，才允许接入。
//   - 没有 SAS 的旧版载荷一律拒绝（拒绝静默恢复）；exp 过期或超出上限一律拒收。
//   - 同一 sessionId 只成功一次，成功即 cancel 并关订阅。
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { restoreFromPhrase } from '../core/identity'
import { getIdentity } from '../core/db'
import { fromHex } from '../core/crypto'
import { bytesToPhrase } from '../core/mnemonic'
import { makeQr } from '../core/qr'
import { prepareHandoff, waitForHandoffOffer } from '../core/handoff'
import { useQrScanner } from '../core/qrScan'
import type { HandoffApproval, HandoffOffer } from '../core/handoff'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()
// 译文含 <strong>/<br />：按标记切段插值，禁 v-html
const countdownText = computed(() => t('device.qr.countdown', { time: countdown.value }).split(/<\/?strong>/))
const footParts = computed(() => t('device.new.foot').split(/<br \/>/))

// 3 分钟：国内网络给足时间（core 侧 TTL 已同步提到 180s）
const TTL_MS = 180000

type Role = 'init' | 'scan' | 'new' | 'approve' | 'verify' | 'done' | 'error'
const role = ref<Role>('init')
const msg = ref('')
const detail = ref('')
const qr = ref('')
const busy = ref(false)
const remaining = ref(0)
const expired = ref(false)

// 6 位核验码（SAS）、身份指纹（公钥前 6 hex）、用户勾选
const sas = ref('')
const fingerprint = ref('')
const agreeMatch = ref(false)
// 新设备收到的、已通过 core 全套校验的载荷。等用户勾选后再落库（不自动接受）。
const pendingOffer = ref<HandoffOffer | null>(null)
// 老设备的待批准句柄（prepareHandoff 的副产品，approve 是闭包）
const approval = ref<HandoffApproval | null>(null)
// 「正在给哪台设备授权」的发起时间（S-6.5-3 不能一键无感批准）
const openedAt = ref('')

// 默认方向：已登录的一端打开相机扫对方设备显示的二维码，扫到后走老设备批准流程。
// 「我是新设备→显示我的二维码」保留为第二方向，不默认进入。
const videoEl = ref<HTMLVideoElement | null>(null)
const scanMsg = ref('')
const manualOpen = ref(false)
const manualClaim = ref('')
const { state: scanState, start: startScan, stop: stopScan } = useQrScanner({
  video: videoEl,
  onCode: onScanCode
})
const scanHint = computed(() => {
  if (scanState.value === 'denied') return t('pair.cam.denied')
  if (scanState.value === 'unsupported') return t('pair.cam.noCamera')
  if (scanState.value === 'failed') return t('pair.cam.failed')
  return scanMsg.value
})

let cancelWait: (() => void) | null = null
let tick: ReturnType<typeof setInterval> | null = null
let deadline = 0

const countdown = computed(() => {
  const s = Math.max(0, Math.ceil(remaining.value / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

// 三三分组：6 位拆成 3 + 3，方便两端逐位读（04 篇 §6.5）
const sasParts = computed<[string, string]>(() => [sas.value.slice(0, 3), sas.value.slice(3, 6)])

// 批准页：老设备（已登录的一端）扫进来
const sessionId = computed(() => String(route.query.s || '').trim())
const newX = computed(() => String(route.query.x || '').trim())
const isApprove = computed(() => !!sessionId.value && !!newX.value)

// 双确认：核验码 + 指纹都摆出来了、没过期、用户勾了"一致"
const canMatch = computed(() => !!sas.value && !!fingerprint.value && !expired.value && agreeMatch.value && !busy.value)
const canApprove = computed(() => !!approval.value && canMatch.value)

function stopTick() {
  if (tick) { clearInterval(tick); tick = null }
}

function startCountdown(until: number) {
  deadline = until
  remaining.value = Math.max(0, deadline - Date.now())
  stopTick()
  tick = setInterval(() => {
    remaining.value = Math.max(0, deadline - Date.now())
    if (remaining.value > 0) return
    stopTick()
    expired.value = true
    if (role.value === 'new') { cancelWait?.(); cancelWait = null }
    if (role.value === 'verify') { cancelWait?.(); cancelWait = null; pendingOffer.value = null }
  }, 250)
}

function hhmmss(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function resetVerify() {
  sas.value = ''
  fingerprint.value = ''
  agreeMatch.value = false
  pendingOffer.value = null
}

/** 从扫到的文本里取出 s / x（兼容 #/add-device?s=..&x=.. 与 ?s=..&x=..） */
function parseClaim(raw: string): { s: string; x: string } | null {
  const text = String(raw || '').trim()
  if (!text) return null
  const qs = text.includes('?') ? text.slice(text.indexOf('?') + 1).split('#')[0] : text
  const params = new URLSearchParams(qs)
  const s = (params.get('s') || '').trim()
  const x = (params.get('x') || '').trim()
  if (!/^[0-9a-f]{32}$/i.test(s) || !/^[A-Za-z0-9_-]{20,}$/.test(x)) return null
  return { s, x }
}

/** 扫到对方二维码：不是设备码就提示重扫；是设备码就走老设备批准流程 */
function onScanCode(raw: string) {
  const parsed = parseClaim(raw)
  if (!parsed) {
    scanMsg.value = t('pair.cam.wrongCode')
    void startScan()
    return
  }
  scanMsg.value = ''
  void beginApprove(parsed.s, parsed.x)
}

function submitManual() {
  const parsed = parseClaim(manualClaim.value)
  if (!parsed) { scanMsg.value = t('pair.manual.notFound'); return }
  stopScan()
  scanMsg.value = ''
  void beginApprove(parsed.s, parsed.x)
}

/** 第二方向：我是新设备 → 关掉相机，改成显示我的二维码 */
async function showMyQr() {
  stopScan()
  cancelWait?.(); cancelWait = null
  stopTick()
  expired.value = false
  role.value = 'new'
  await beginClaim()
}

/** 从「我的二维码」回落到默认扫码方向 */
async function backToScan() {
  cancelWait?.(); cancelWait = null
  stopTick()
  expired.value = false
  role.value = 'scan'
  // 取景框是 v-if 渲染的，必须等 DOM 挂上 <video> 再开相机，否则拿不到 video 元素。
  await nextTick()
  void startScan()
}

// 二维码失效后点「换一张」：重新出码
async function restart() {
  expired.value = false
  qr.value = ''
  role.value = 'new'
  await beginClaim()
}

// ── 新设备：出码，并把收到的载荷先摆给用户看（不自动接受） ─────────────
async function beginClaim() {
  try {
    resetVerify()
    approval.value = null
    const claim = await store.addDeviceClaim()
    qr.value = await makeQr(claim.url, { width: 300, margin: 2 })
    expired.value = false
    role.value = 'new'
    startCountdown(Date.now() + TTL_MS)
    cancelWait?.()
    cancelWait = waitForHandoffOffer(
      claim.sessionId,
      claim.xSeedHex,
      // check 只负责"接不接受"，永远返回 false：真正的接受在用户勾选后的 confirmMatch 里。
      onOffer,
      () => { /* 不会走到：onOffer 永不返回 true */ },
      TTL_MS
    )
  } catch (e) {
    role.value = 'error'
    msg.value = e instanceof Error ? e.message : t('device.qr.genFail')
    detail.value = t('device.qr.genFailHint')
  }
}

/** core 已验签/解密过的载荷；这里再守一遍 SAS、指纹、exp 三道门（04 §6.5）。 */
function onOffer(offer: HandoffOffer): boolean {
  if (role.value === 'done') return false
  // 旧版载荷（v1/v2）没有 SAS 可对，攻击者最容易伪造 → 一律拒绝，绝不静默恢复。
  if (offer.legacy || offer.verified !== true) {
    msg.value = t('device.offer.legacyReject')
    detail.value = t('device.offer.legacyWhy')
    return false
  }
  if (!/^\d{6}$/.test(offer.sas) || !/^[0-9a-f]{6}$/.test(offer.fingerprint)) {
    msg.value = t('device.offer.formatReject')
    detail.value = t('device.offer.regenHint')
    return false
  }
  const now = Date.now()
  // S-6.5-4：过期拒收；超长 exp 也拒收（防事后补投）
  if (!offer.exp || now > offer.exp || offer.exp > now + TTL_MS) {
    msg.value = t('device.offer.expiredReject')
    detail.value = t('device.offer.regenHint')
    return false
  }
  // 同一个载荷可能被中继重复投递：别把用户已经勾好的状态冲掉
  const prev = pendingOffer.value
  if (prev && prev.sas === offer.sas && prev.fingerprint === offer.fingerprint) return false
  if (expired.value) return false
  pendingOffer.value = offer
  sas.value = offer.sas
  fingerprint.value = offer.fingerprint.toLowerCase()
  agreeMatch.value = false
  msg.value = ''
  detail.value = ''
  role.value = 'verify'
  startCountdown(offer.exp)
  return false
}

/** 新设备：用户确认两边的核验码/指纹一致后，才真正落库。 */
async function confirmMatch() {
  const offer = pendingOffer.value
  if (!offer || !canMatch.value) return
  if (Date.now() > offer.exp) { expired.value = true; stopTick(); return }
  cancelWait?.(); cancelWait = null
  stopTick()
  busy.value = true
  role.value = 'done'
  msg.value = t('device.claim.syncing')
  try {
    await restoreFromPhrase(offer.phrase)
    await store.init()
    sessionStorage.setItem('nochat_face_bypass', '1')
    store.startListening()
    const backup = await store.restoreBackup()
    const n = backup?.contacts ?? (Array.isArray(offer.meta?.deviceList) ? offer.meta.deviceList.length : 0)
    detail.value = n ? t('device.claim.contactsSynced', { n }) : t('device.claim.autoFill')
    sessionStorage.setItem('nochat_pair_notice', detail.value)
    await new Promise(r => setTimeout(r, 800))
    router.replace('/messages')
  } catch (e) {
    role.value = 'error'
    msg.value = e instanceof Error ? e.message : t('device.claim.restoreFail')
    detail.value = t('device.claim.manualHint')
  } finally {
    busy.value = false
  }
}

/** 新设备：用户看到对不上 → 明确拒绝，不留任何东西。 */
function rejectMatch() {
  cancelWait?.(); cancelWait = null
  stopTick()
  resetVerify()
  role.value = 'error'
  msg.value = t('device.reject.done')
  detail.value = t('device.reject.hint')
}

// ── 老设备：先算核验码/指纹摆出来，用户确认后才批准 ───────────────────
async function beginApprove(s = sessionId.value, x = newX.value) {
  role.value = 'approve'
  busy.value = true
  msg.value = ''
  detail.value = ''
  resetVerify()
  approval.value = null
  try {
    const prep = await prepareHandoff(s, x)
    if (!prep) {
      role.value = 'error'
      msg.value = t('device.sas.computeFail')
      detail.value = t('device.sas.computeFailNoId')
      return
    }
    approval.value = prep
    sas.value = prep.sas
    fingerprint.value = prep.fingerprint
    agreeMatch.value = false
    expired.value = false
    openedAt.value = hhmmss()
    startCountdown(prep.exp)
  } catch {
    role.value = 'error'
    msg.value = t('device.sas.computeFail')
    detail.value = t('device.sas.computeFailNet')
  } finally {
    busy.value = false
  }
}

// 批准页：「添加」
async function confirmApprove() {
  const prep = approval.value
  if (!prep || !canApprove.value) return
  busy.value = true
  msg.value = ''
  try {
    const id = await getIdentity()
    if (!id) throw new Error('no identity')
    const phrase = bytesToPhrase(fromHex(id.seedHex))
    const ok = await prep.approve(phrase)
    if (!ok) throw new Error('relay offline')
    stopTick()
    role.value = 'done'
    msg.value = t('device.approve.sending')
    // 3 秒自动关闭（方案 §1.2 B3）
    setTimeout(() => router.replace('/messages'), 3000)
  } catch {
    role.value = 'error'
    msg.value = t('device.approve.fail')
    detail.value = t('device.approve.failHint')
  } finally {
    busy.value = false
  }
}

function goRecovery() { router.push('/recovery') }
function back() {
  if (window.history.length > 1) router.back()
  else router.replace(store.myPub ? '/devices' : '/')
}

onMounted(async () => {
  if (isApprove.value) {
    const id = await getIdentity()
    if (!id) {
      role.value = 'error'
      msg.value = t('device.noIdentity')
      detail.value = t('device.noIdentityHint')
      return
    }
    await beginApprove()
    return
  }
  // 默认方向：本机已有身份（老设备）→ 打开相机扫对方二维码；
  // 本机还没有身份（新设备 / 无身份的 PC 入口）→ 显示自己的二维码。
  const id = await getIdentity()
  if (id) {
    role.value = 'scan'
    await nextTick()
    void startScan()
  } else {
    role.value = 'new'
    await beginClaim()
  }
})

// 同组件复用：SPA 内 query 变化不重跑 onMounted，这里显式响应（真实扫码是全新加载，走不到这，但保险）
watch(isApprove, async (yes) => {
  cancelWait?.(); cancelWait = null
  stopTick()
  expired.value = false
  resetVerify()
  approval.value = null
  if (yes) {
    const id = await getIdentity()
    if (!id) {
      role.value = 'error'
      msg.value = t('device.noIdentity')
      detail.value = t('device.noIdentityHint')
      return
    }
    await beginApprove()
  } else {
    const id = await getIdentity()
    if (id) {
      role.value = 'scan'
      await nextTick()
      void startScan()
    } else {
      role.value = 'new'
      await beginClaim()
    }
  }
})

onUnmounted(() => { cancelWait?.(); stopTick(); stopScan() })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header">
      <button class="nc-icon-btn" aria-label="返回" @click="back">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="nc-header__title">{{ t('device.title') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <!-- ========== 默认：老设备打开相机扫对方二维码 ========== -->
      <template v-if="role === 'scan'">
        <div class="nc-card">
          <div class="nc-dev-scan-frame">
            <video v-show="scanState === 'scanning'" ref="videoEl" class="nc-dev-scan-video" playsinline muted></video>
            <svg v-if="scanState !== 'scanning'" class="nc-dev-scan-ghost" viewBox="0 0 100 100" aria-hidden="true">
              <rect x="8" y="8" width="30" height="30" rx="3" fill="currentColor" />
              <rect x="62" y="8" width="30" height="30" rx="3" fill="currentColor" />
              <rect x="8" y="62" width="30" height="30" rx="3" fill="currentColor" />
              <rect x="46" y="46" width="8" height="8" fill="currentColor" />
              <rect x="62" y="62" width="8" height="8" fill="currentColor" />
              <rect x="78" y="78" width="14" height="14" fill="currentColor" />
            </svg>
            <div v-if="scanState !== 'denied' && scanState !== 'unsupported' && scanState !== 'failed'" class="nc-dev-scan-line"></div>
          </div>

          <p class="nc-scan__tip">{{ scanState === 'starting' ? t('pair.cam.starting') : t('pair.cam.align') }}</p>
          <p v-if="scanHint" class="nc-hint nc-warn">{{ scanHint }}</p>

          <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-2" @click="startScan">{{ t('pair.cam.retry') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="manualOpen = !manualOpen">
            {{ manualOpen ? t('pair.manual.hide') : t('pair.manual.show') }}
          </button>
          <div v-if="manualOpen">
            <textarea v-model="manualClaim" class="nc-textarea" rows="3" :placeholder="t('pair.manual.placeholder')"></textarea>
            <button class="nc-btn nc-btn--secondary nc-btn--block" @click="submitManual">{{ t('pair.manual.submit') }}</button>
          </div>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="showMyQr">{{ t('device.new.lead') }}</button>
        </div>
      </template>

      <!-- ========== 发起页：新设备出码 ========== -->
      <template v-else-if="role === 'new' || role === 'init'">
        <div class="nc-card nc-u-center">
          <h2 class="nc-dev-lead">{{ t('device.new.lead') }}</h2>
          <p class="nc-hint nc-u-hint-flush nc-u-mb-4">{{ t('device.new.noScanHint') }}</p>

          <div class="nc-qr nc-u-mt-2">
            <img v-if="qr && !expired" :src="qr" alt="添加设备的二维码" />
            <div v-else-if="expired" class="nc-dev-expired">
              <div class="nc-dev-expired__title">{{ t('device.qr.expiredTitle') }}</div>
              <p class="nc-dev-expired__desc">{{ t('device.qr.expiredDesc') }}</p>
            </div>
            <div v-else class="nc-dev-expired"><div class="nc-dev-expired__title nc-pair__spin">···</div></div>
          </div>

          <p v-if="!expired && qr" class="nc-dev-count">{{ countdownText[0] }}<strong>{{ countdownText[1] }}</strong>{{ countdownText[2] }}</p>

          <button v-if="expired" class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="restart">
            {{ t('device.qr.refresh') }}
          </button>
          <button v-else class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-4" @click="goRecovery">
            {{ t('identity.import.manual') }}
          </button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="backToScan">{{ t('friend.scan.title') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="back">{{ t('common.back') }}</button>
        </div>

        <p class="nc-dev-foot">
          {{ footParts[0] }}<br />
          {{ footParts[1] }}
        </p>
      </template>

      <!-- ========== 新设备：收到载荷后，双确认（核验码 + 指纹） ========== -->
      <template v-else-if="role === 'verify'">
        <div class="nc-card">
          <h2 class="nc-dev-lead">{{ t('device.verify.title') }}</h2>
          <p class="nc-hint nc-u-hint-flush nc-u-mb-4">
            {{ t('device.verify.lead') }}
          </p>

          <div class="nc-sas" :class="{ 'nc-sas--dead': expired }">
            <span class="nc-sas__part">{{ sasParts[0] }}</span>
            <span class="nc-sas__gap">·</span>
            <span class="nc-sas__part">{{ sasParts[1] }}</span>
          </div>

          <p v-if="expired" class="nc-hint nc-warn">{{ t('device.verify.expired') }}</p>

          <div class="nc-cells">
            <div class="nc-cell">
              <span class="nc-cell__label">{{ t('device.fingerprint.label') }}</span>
              <span class="nc-cell__value">{{ fingerprint || '—' }}</span>
            </div>
            <div class="nc-cell">
              <span class="nc-cell__label">{{ t('device.valid.label') }}</span>
              <span class="nc-cell__value" :class="{ 'nc-warn': expired }">{{ countdown }}</span>
            </div>
          </div>

          <label class="nc-check nc-check--strong">
            <input type="checkbox" v-model="agreeMatch" :disabled="expired" />
            {{ t('device.agree.check') }}
          </label>

          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" :disabled="!canMatch" @click="confirmMatch">
            {{ expired ? t('device.sas.expiredAction') : t('device.verify.confirm') }}
          </button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="rejectMatch">{{ t('device.verify.cancel') }}</button>

          <p class="nc-dev-foot">
            {{ t('device.verify.foot') }}
          </p>
        </div>
      </template>

      <!-- ========== 批准页：已登录的一端核对后授权 ========== -->
      <template v-else-if="role === 'approve'">
        <div class="nc-card">
          <h2 class="nc-dev-lead">{{ t('device.approve.title') }}</h2>
          <p class="nc-hint nc-u-hint-flush nc-u-mb-4">
            {{ t('device.approve.lead') }}
          </p>

          <div class="nc-sas" :class="{ 'nc-sas--dead': expired }">
            <span class="nc-sas__part">{{ sasParts[0] }}</span>
            <span class="nc-sas__gap">·</span>
            <span class="nc-sas__part">{{ sasParts[1] }}</span>
          </div>

          <p v-if="expired" class="nc-hint nc-warn">{{ t('device.approve.expired') }}</p>

          <div class="nc-cells">
            <div class="nc-cell">
              <span class="nc-cell__label">{{ t('device.approve.targetLabel') }}</span>
              <span class="nc-cell__value">{{ t('device.approve.targetValue') }}</span>
            </div>
            <div class="nc-cell">
              <span class="nc-cell__label">{{ t('device.approve.timeLabel') }}</span>
              <span class="nc-cell__value">{{ openedAt || '—' }}</span>
            </div>
            <div class="nc-cell">
              <span class="nc-cell__label">{{ t('device.fingerprint.label') }}</span>
              <span class="nc-cell__value">{{ fingerprint || '—' }}</span>
            </div>
            <div class="nc-cell">
              <span class="nc-cell__label">{{ t('device.valid.label') }}</span>
              <span class="nc-cell__value" :class="{ 'nc-warn': expired }">{{ countdown }}</span>
            </div>
          </div>

          <ul class="nc-dev-points">
            <li>{{ t('device.approve.point1') }}</li>
            <li>{{ t('device.approve.point2') }}</li>
            <li>{{ t('device.approve.point3') }}</li>
          </ul>

          <label class="nc-check nc-check--strong">
            <input type="checkbox" v-model="agreeMatch" :disabled="expired" />
            {{ t('device.agree.check') }}
          </label>

          <p class="nc-dev-aside">{{ t('device.approve.aside') }}</p>

          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" :disabled="!canApprove" @click="confirmApprove">
            {{ expired ? t('device.sas.expiredAction') : busy ? t('device.approve.busy') : t('device.approve.confirm') }}
          </button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="router.replace('/messages')">
            {{ t('device.approve.notMine') }}
          </button>
        </div>
      </template>

      <!-- ========== 完成 / 出错 ========== -->
      <template v-else-if="role === 'done'">
        <div class="nc-invite">
          <div class="nc-invite__ok">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
          </div>
          <div class="nc-invite__name">{{ msg }}</div>
          <p v-if="detail" class="nc-hint">{{ detail }}</p>
        </div>
      </template>

      <template v-else-if="role === 'error'">
        <div class="nc-invite">
          <div class="nc-invite__ok nc-u-danger">×</div>
          <div class="nc-invite__name">{{ t('device.error.title') }}</div>
          <p class="nc-hint nc-warn">{{ msg }}</p>
          <p v-if="detail" class="nc-hint">{{ detail }}</p>
          <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-5" @click="restart">{{ t('device.error.retry') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="goRecovery">{{ t('identity.import.manual') }}</button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
/* 默认扫码方向：取景框 280×280，与 FriendScanView 同口径 */
.nc-dev-scan-frame {
  position: relative; width: 280px; height: 280px; margin: 6px auto 12px;
  border: 2px solid var(--primary); border-radius: 14px; overflow: hidden;
  display: flex; align-items: center; justify-content: center; background: var(--bg);
}
.nc-dev-scan-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.nc-dev-scan-ghost { width: 140px; height: 140px; color: var(--text-tertiary); opacity: .32; }
.nc-dev-scan-line {
  position: absolute; left: 20px; right: 20px; top: 50%; height: 2px;
  background: var(--primary); box-shadow: 0 0 8px var(--primary);
  animation: nc-dev-scan-sweep 2.4s ease-in-out infinite;
}
@keyframes nc-dev-scan-sweep { 0%, 100% { transform: translateY(-96px); } 50% { transform: translateY(96px); } }
@media (prefers-reduced-motion: reduce) { .nc-dev-scan-line { animation: none; } }
.nc-scan__tip {
  margin: 0 16px 20px; font-size: 13px; text-align: center; color: var(--text-secondary);
}

/* 6 位核验码：等宽数字、大号、品牌色底（口径同 PairView 的 pr__sas） */
.nc-sas {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  margin: 18px auto 12px; padding: 16px 12px; max-width: 360px;
  background: var(--primary-soft); border: 1px solid var(--brand-line);
  border-radius: 14px;
}
.nc-sas--dead { opacity: .5; }
.nc-sas__part {
  font-size: 34px; font-weight: 800; letter-spacing: .16em;
  color: var(--primary-deep); font-variant-numeric: tabular-nums;
}
.nc-sas__gap { font-size: 26px; font-weight: 700; color: var(--brand-line); }

/* 指纹 / 有效期两行 */
.nc-cells { margin: 0 auto 4px; max-width: 360px; }
.nc-cell {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  min-height: 44px; padding: 0 14px; border-bottom: 1px solid var(--row-line);
  font-size: 14px;
}
.nc-cell:last-child { border-bottom: 0; }
.nc-cell__label { color: var(--text-secondary); flex: none; }
.nc-cell__value {
  color: var(--text); font-variant-numeric: tabular-nums;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
</style>