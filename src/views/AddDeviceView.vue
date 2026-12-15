<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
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
import { deviceType } from '../core/device'
import { fromHex } from '../core/crypto'
import { bytesToPhrase } from '../core/mnemonic'
import { prepareHandoff, waitForHandoffOffer } from '../core/handoff'
import type { HandoffApproval, HandoffOffer } from '../core/handoff'
import { useI18n } from '../i18n/composables/useI18n'
import { VERSION } from '../core/update'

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
// 设计稿 NC-151/NC-337：两端都把 12 词身份码摆到屏幕上，肉眼比对完全一致才接入
const newPhrase = ref<string[]>([])
const oldPhrase = ref<string[]>([])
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
// SP-04：qrScan（含内置 jsQR 47KB）仅在实际需要扫设备码时按需加载，登录码页冷启不拉。
const scanState = ref('idle')
let scanApi: { start: () => void | Promise<void>; stop: () => void } | null = null
let scanLoading: Promise<void> | null = null
async function ensureScanner(): Promise<void> {
  if (scanApi) return
  if (!scanLoading) {
    scanLoading = import('../core/qrScan').then(({ useQrScanner }) => {
      const api = useQrScanner({ video: videoEl, onCode: onScanCode })
      watch(api.state, v => { scanState.value = v }, { immediate: true })
      scanApi = { start: () => api.start(), stop: () => api.stop() }
    })
  }
  await scanLoading
}
async function startScan(): Promise<void> {
  await ensureScanner()
  await scanApi?.start()
}
function stopScan(): void { scanApi?.stop() }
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
  newPhrase.value = []
  oldPhrase.value = []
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
    // SP-04：二维码生成器按需加载，减少 /add-device 首屏依赖
    const { makeQr } = await import('../core/qr')
    qr.value = await makeQr(claim.url, { width: 300, margin: 4 })
    expired.value = false
    role.value = 'new'
    startCountdown(Date.now() + TTL_MS)
    // 0.6.10 修（2026-12-15 跨端 E2E 抓到的 P0）：登录码页本机还没有身份，
    // store.init() 只在「有身份」时才 configureRelay()、startListening() 也没跑过，
    // 于是 relay 从未连接 → 手机批准发出的交接载荷没人订阅，PC 永远停在「等批准」。
    // 这里先把中继配起来并连上（configure 内部即建连）；等 restore 后 init() 会按真实身份重配。
    try { store.configureRelay() } catch { /* 中继配置失败时订阅循环仍会重试 */ }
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
  newPhrase.value = String(offer.phrase || '').split(/\s+/).filter(Boolean)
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
    // 老设备把自己的 12 词身份码也摆出来，供与新设备屏幕逐词比对
    try {
      const id = await getIdentity()
      if (id) oldPhrase.value = bytesToPhrase(fromHex(id.seedHex)).split(/\s+/).filter(Boolean)
    } catch { oldPhrase.value = [] }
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
/** 登录码页的兜底出口：直接输入 12 词身份码（设计稿「输入身份码」） */
function goInput() { router.push('/identity/input') }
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
  // PC/平板欢迎页「扫码 / 出登录码」显式带 role=new：无论本机是否有缓存身份，都显示新设备二维码。
  if (route.query.role === 'new') {
    role.value = 'new'
    await beginClaim()
    return
  }
  // 默认方向：手机上本机已有身份（老设备）→ 打开相机扫对方二维码；
  // 本机还没有身份（新设备 / 无身份的 PC 入口）→ 显示自己的登录码。
  const id = await getIdentity()
  if (id) {
    // 方向铁律（派工裁决⑤ / 全页审查 P0）：PC / 平板是消费端，不承担摄像头扫码动作
    if (deviceType() !== 'phone') {
      router.replace('/devices')
      return
    }
    role.value = 'scan'
    await nextTick()
    void startScan()
  } else {
    role.value = 'new'
    await beginClaim()
  }
})

// 同组件复用：SPA 内 query 变化不重跑 onMounted，这里显式响应（真实扫码是全新加载，走不到这，但保险）
watch(() => route.query.role, async (r) => {
  if (r === 'new' && role.value !== 'new') {
    stopScan()
    role.value = 'new'
    await beginClaim()
  }
})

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
    if (id && deviceType() === 'phone') {
      role.value = 'scan'
      await nextTick()
      void startScan()
    } else if (id) {
      role.value = 'new'
      await beginClaim()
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
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ role === 'new' || role === 'init' ? '登录码' : t('device.title') }}</span>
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
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="showMyQr">显示登录码</button>
        </div>
      </template>

      <!-- ========== 发起页：新设备出登录码（批1 设计稿 NC-331/332 等待扫描 / NC-339/340 已过期） ========== -->
      <template v-else-if="role === 'new' || role === 'init'">
        <div class="nc-card nc-u-center nc-login-code">
          <template v-if="expired">
            <h2 class="nc-dev-lead">登录码已过期</h2>
            <div class="nc-login-code__expired">
              <div class="nc-dev-expired__title nc-login-code__expired-tag">已过期</div>
              <p class="nc-dev-expired__desc">出于安全，过期码不可再用，请重新生成。</p>
            </div>
            <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="restart">重新生成登录码</button>
            <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-2" @click="goInput">输入身份码</button>
            <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="back">← 换一种接入方式</button>
          </template>
          <template v-else>
            <h2 class="nc-dev-lead">登录码</h2>
            <p class="nc-hint nc-u-hint-flush">请用手机上的 NoChat 扫一扫扫描下方登录码</p>

            <div class="nc-qr nc-u-mt-3">
              <img v-if="qr" :src="qr" alt="登录码二维码，请用手机 NoChat 扫一扫" />
              <div v-else class="nc-login-code__loading">···</div>
            </div>
            <div class="nc-login-code__time" role="timer" aria-live="off">{{ countdown }}</div>
            <p class="nc-hint nc-u-hint-flush">登录码 3 分钟内有效 · 仅限单次使用</p>
            <p class="nc-login-code__safe">白底黑码 · 静区≥4模块 · 请用 NoChat 扫一扫</p>

            <div class="nc-login-code__steps">
              <div class="nc-login-code__steps-title">手机上确认，才会接入</div>
              <ol>
                <li>手机打开 NoChat 扫一扫，扫描登录码</li>
                <li>手机确认请求并显示 12 词身份码</li>
                <li>电脑上核对两端 12 词一致，点「接入」；不一致就取消</li>
              </ol>
              <p class="nc-login-code__warn">扫到登录码 ≠ 授权，手机上确认才生效</p>
            </div>

            <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-3" @click="goInput">输入身份码</button>
            <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" :disabled="busy" @click="restart">重新生成登录码（旧码作废）</button>
            <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="back">← 换一种接入方式</button>
          </template>
        </div>

        <p class="nc-dev-foot">
          {{ footParts[0] }}<br />
          {{ footParts[1] }}
        </p>
      </template>

      <!-- ========== 新设备：收到载荷后，核对两端 12 词身份码是否一致（NC-151/152） ========== -->
      <template v-else-if="role === 'verify'">
        <div class="nc-card">
          <h2 class="nc-dev-lead">已发出请求，等待旧设备确认</h2>
          <p class="nc-hint nc-u-hint-flush">旧设备上会出现同样的 12 词身份码</p>

          <div class="nc-dev-phrase" aria-label="12 词身份码">
            <div v-for="(w, i) in newPhrase" :key="i" class="nc-dev-phrase__w">{{ w }}</div>
          </div>
          <p class="nc-dev-phrase__cap">12 词身份码 · 两端必须完全一致</p>

          <div class="nc-sas" :class="{ 'nc-sas--dead': expired }" aria-label="核验码">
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
              <span class="nc-cell__label">仍有效</span>
              <span class="nc-cell__value" :class="{ 'nc-warn': expired }">{{ countdown }}</span>
            </div>
          </div>

          <div class="nc-dev-next">
            <div class="nc-dev-next__title">接下来</div>
            <ul>
              <li>两端的 12 词身份码必须一模一样</li>
              <li>任何一项不对，就点取消</li>
              <li>请不要关闭这台设备</li>
            </ul>
          </div>

          <p class="nc-dev-aside">等待旧设备确认后自动启用</p>

          <label class="nc-check nc-check--strong">
            <input type="checkbox" v-model="agreeMatch" :disabled="expired" />
            我已核对两端的 12 词身份码完全一致
          </label>

          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" :disabled="!canMatch" @click="confirmMatch">
            {{ expired ? t('device.sas.expiredAction') : '一致，接入此设备' }}
          </button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="rejectMatch">不一致，取消操作</button>

          <p class="nc-dev-foot">
            扫码不等于授权。只有 12 词身份码一致，才会把身份交给新设备。
          </p>
        </div>
      </template>

      <!-- ========== 批准页：已登录的一端核对后授权 ========== -->
      <template v-else-if="role === 'approve'">
        <div class="nc-card nc-dev-approve">
          <h2 class="nc-dev-lead">批准这台新设备</h2>
          <p class="nc-hint nc-u-hint-flush nc-u-mb-4">{{ t('device.approve.lead') }}</p>

          <div class="nc-dev-brand">
            <p>分布式中继 无官方服务器</p>
            <p>数据存本地 安全自己决定</p>
            <p>永远不封号 去中心化设计</p>
            <p>人人可维护 代码永远开源</p>
          </div>

          <div class="nc-dev-phrase" aria-label="12 词身份码">
            <div v-for="(w, i) in oldPhrase" :key="i" class="nc-dev-phrase__w">{{ w }}</div>
          </div>
          <p class="nc-dev-phrase__cap">12 词身份码 · 两端必须完全一致</p>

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

          <div class="nc-dev-next">
            <div class="nc-dev-next__title">核对屏幕上的 12 词身份码是否一致</div>
            <ul>
              <li>确认身份码与目标设备一致</li>
              <li>任何索要身份码的人都是骗子</li>
              <li>12 词身份码只在本机校验</li>
            </ul>
          </div>

          <label class="nc-check nc-check--strong">
            <input type="checkbox" v-model="agreeMatch" :disabled="expired" />
            我已核对上述信息，确认是本人操作
          </label>

          <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" :disabled="!canApprove" @click="confirmApprove">
            {{ expired ? t('device.sas.expiredAction') : busy ? t('device.approve.busy') : '添加' }}
          </button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="router.replace('/messages')">
            不是我的设备
          </button>

          <p class="nc-dev-foot">{{ VERSION }} · 开源客户端 · 无账号体系</p>
        </div>
      </template>

      <!-- ========== 完成 / 出错 ========== -->
      <template v-else-if="role === 'done'">
        <div class="nc-invite">
          <div class="nc-invite__ok">
            <NcIcon name="check" :size="18" />
          </div>
          <div class="nc-invite__name">{{ msg }}</div>
          <p v-if="detail" class="nc-hint">{{ detail }}</p>
        </div>
      </template>

      <template v-else-if="role === 'error'">
        <div class="nc-invite">
          <div class="nc-invite__ok nc-u-danger"><NcIcon name="x" :size="34" /></div>
          <div class="nc-invite__name">{{ t('device.error.title') }}</div>
          <p class="nc-hint nc-warn">{{ msg }}</p>
          <p v-if="detail" class="nc-hint">{{ detail }}</p>
          <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-5" @click="restart">{{ t('device.error.retry') }}</button>
          <button class="nc-btn nc-btn--ghost nc-btn--block nc-u-mt-2" @click="goInput">{{ t('identity.import.manual') }}</button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.nc-login-code { padding-bottom: 18px; }
.nc-login-code__time { margin-top: 10px; font-size: 22px; font-weight: 700; line-height: 1.2; color: var(--text); font-variant-numeric: tabular-nums; }
.nc-login-code__safe { margin: 10px 0 0; font-size: 11px; line-height: 1.6; color: var(--text-tertiary); }
.nc-login-code__loading { display: flex; align-items: center; justify-content: center; width: 224px; height: 224px; margin: 0 auto; color: var(--text-tertiary); font-size: 20px; }
.nc-login-code__steps { margin-top: 14px; padding: 12px 14px; border-radius: 10px; background: var(--bg-subtle, #f5f6f8); text-align: left; }
.nc-login-code__steps-title { font-size: 13px; font-weight: 600; color: var(--text); margin-bottom: 4px; }
.nc-login-code__steps ol { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.8; color: var(--text-secondary); }
.nc-login-code__warn { margin: 6px 0 0; font-size: 11px; color: var(--text-tertiary); }
.nc-login-code__expired { margin-top: 16px; padding: 18px 14px; border-radius: 12px; background: var(--bg-subtle, #f5f6f8); }
.nc-login-code__expired-tag { color: var(--danger); }
.nc-dev-phrase { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 14px 0 6px; }
.nc-dev-phrase__w { min-height: 34px; padding: 0 4px; border-radius: 8px; background: var(--bg-subtle, #f2f3f5); color: var(--text); display: flex; align-items: center; justify-content: center; font-size: 13px; }
.nc-dev-phrase__cap { margin: 0 0 14px; text-align: center; font-size: 12px; color: var(--text-tertiary); }
.nc-dev-next { margin: 12px 0 0; padding: 12px 14px; border-radius: 10px; background: var(--bg-subtle, #f5f6f8); }
.nc-dev-next__title { font-size: 13px; font-weight: 600; color: var(--text); margin-bottom: 4px; }
.nc-dev-next ul { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.8; color: var(--text-secondary); }
.nc-dev-brand { margin: 0 0 12px; font-size: 12px; line-height: 1.8; color: var(--text-secondary); }
.nc-dev-brand p { margin: 0; }

/* 默认扫码方向：取景框 280×280，与 FriendScanView 同口径 */
.nc-dev-scan-frame {
  position: relative; width: 280px; height: 280px; margin: 6px auto 12px;
  border: 2px solid var(--primary); border-radius: 12px; overflow: hidden;
  display: flex; align-items: center; justify-content: center; background: var(--bg);
}
.nc-dev-scan-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.nc-dev-scan-ghost { width: 140px; height: 140px; color: var(--text-tertiary); opacity: .32; }
.nc-dev-scan-line {
  position: absolute; left: 20px; right: 20px; top: 50%; height: 2px;
  background: var(--primary);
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
  border-radius: 12px;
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

/* UI 接线批次3：顶栏 / 列表 / 按钮统一走设计 Token */
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: 17px; font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; font-size: 12px; color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: 15px; }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { color: var(--text-secondary); font-size: 13px; }
.nc-choice { display: block; width: 100%; min-height: 46px; margin-top: 8px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); color: var(--text); font-size: 16px; font-weight: 600; text-align: center; cursor: pointer; font-family: inherit; }
.nc-choice--on { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: 16px; font-weight: 600; }
.nc-dev-lead { font-size: 20px; font-weight: 600; color: var(--text); }
.nc-hint { font-size: 13px; line-height: 1.7; color: var(--text-secondary); }
.nc-input, .nc-textarea { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
.nc-sheet { border-radius: 12px; border: 1px solid var(--border); }

.nc-dev-scan-frame { border-radius: 12px; }
.nc-sas { border-radius: 12px; }
.nc-invite__ok { border-radius: 999px; }
</style>

