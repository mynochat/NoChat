<script setup lang="ts">
// 扫一扫 · 全屏扫码相机（老板 2026-12-13 定稿口径）
//
// 老板原话：「14-扫一扫 应该是一个全屏扫码相机，其他按钮文字，都不需要。
// 扫到好友的NC二维码，就加好友。扫到PC、平板端的登录码，就让这两端登录，其他没有了。」
//
// 所以这一屏只做三件事，别的一律不做：
//   1) 相机画面铺满全屏（fixed inset:0 + object-fit:cover）：没有标题栏、没有返回键、没有加号、
//      没有说明文字、没有任何按钮。退出只靠系统返回手势 / 返回键。
//   2) 扫到「设备登录码」（#/add-device?s=<32位hex>&x=<base64url>）→ 先关相机 → 跳 /add-device，
//      由 AddDeviceView 走它自己的批准流程（本屏不碰设备逻辑，也不改那个文件）。
//   3) 扫到「好友名片码」（?add= 或 ?c=<名片> 链接、NCADD: 口令、裸 JSON，且带 p.pubkey / p.xpub）→ 发好友请求；
//      成功盖一层对勾 + 一行「已发送好友请求」，1.2s 后返回上一页。
//   4) 其余任何码（WiFi、网址、纯文本、别人家的码）→ 什么都不做，继续扫，不弹窗不报错不留字。
//
// 唯一允许出现的文字：取景提示行 / 相册·手电筒标签 / 相机打不开时的兜底屏（NC-407 / NC-408）/
// 相册识码失败提示，以及上面那一行结果。
// 复用 core/qrScan 的统一扫码能力（BarcodeDetector 快路径 + 内置 jsQR 兜底），不自己写 getUserMedia。
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useQrScanner } from '../core/qrScan'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { looksLikeGroupInviteCode, parseGroupInviteCode } from '../core/group'
import { extractCardFromScan, extractNcFromScan } from '../core/spread'
import { deviceType } from '../core/device'
import jsQR from '../core/vendor/jsQR.esm.js'
import NcIcon from '../components/NcIcon.vue'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()
const route = useRoute()
/** 消费端越权：扫一扫仅手机端可用；PC/平板直接访问时降级为提示，不打开相机 */
const blocked = deviceType() !== 'phone'

/** scan=正常取景；ok=好友请求已发出；fail=码像名片但验签不过 */
type Phase = 'scan' | 'working' | 'ok' | 'fail'

const phase = ref<Phase>('scan')
const videoEl = ref<HTMLVideoElement | null>(null)
/** 一次只处理一个码：正在发请求/正在跳转时忽略后续解码结果 */
const busy = ref(false)
/** 防止相机重启叠加（qrScan 在回调前会自己 stop，继续扫必须重新 start） */
let restarting = false
/** 上一次因验签失败被拒的码：同一个坏码一直举在镜头前时只提示一次，别反复闪 */
let lastFailText = ''
let hold: ReturnType<typeof setTimeout> | null = null
/** 相册识码：选图后本地解码，不依赖相机；失败只提示，不跳转。 */
const albumInput = ref<HTMLInputElement | null>(null)
const albumBusy = ref(false)
const albumTip = ref('')
let albumTipTimer: ReturnType<typeof setTimeout> | null = null

/** 最近一次 getUserMedia 失败抛出的异常名：qrScan 只给 denied/unsupported/failed 三档，细分靠它 */
const camErrorName = ref('')
/** navigator.permissions 查到的 camera 权限态（granted/prompt/denied；查不到留空） */
type CameraPermissionState = '' | 'granted' | 'prompt' | 'denied'
const camPermission = ref<CameraPermissionState>('')
/** 点「去设置里打开」但浏览器不允许直接跳设置时，给用户的平台提示（沿用现有 i18n） */
const settingsTip = ref('')

/** 手电筒：只有当前视频轨声明 torch 能力时才可用；不支持就保持关闭（按钮置灰，不发请求） */
const torchSupported = ref(false)
const torchOn = ref(false)

const { state, start, stop } = useQrScanner({ video: videoEl, onCode, onError: onCamError })

type CamErrorKind = '' | 'denied' | 'unavailable'

/**
 * 相机错误两态（沿用 qrScan 的 state，再结合异常名 + permissions 细分，不另起状态变量）：
 *  - denied（NC-407）：NotAllowedError / SecurityError / Permission 类异常，或 permissions 的 camera 为 denied；
 *  - unavailable（NC-408）：NotFoundError / NotReadableError / OverconstrainedError / 无 mediaDevices（unsupported）。
 * qrScan 未改动：失败时它通过 onError 把原始异常交出来，本屏据此细分。
 */
const camErrorKind = computed<CamErrorKind>(() => {
  const s = state.value
  if (s === 'denied') return 'denied'
  if (s === 'unsupported') return 'unavailable'
  if (s !== 'failed') return ''
  if (/^(NotAllowed|Permission|Security)/i.test(camErrorName.value)) return 'denied'
  if (camPermission.value === 'denied') return 'denied'
  return 'unavailable'
})
/** 相机不可用（权限被拒 / 无相机或被占用）：取景层让位给兜底屏 */
const camError = computed(() => camErrorKind.value !== '')

/** 查 camera 权限态；浏览器不支持/拒绝查询时返回空串（不抛错、不当成 denied） */
async function refreshCameraPermission(): Promise<CameraPermissionState> {
  try {
    const perms = navigator.permissions
    if (!perms || typeof perms.query !== 'function') {
      camPermission.value = ''
      return ''
    }
    const status = await perms.query({ name: 'camera' } as unknown as PermissionDescriptor)
    const s = status?.state
    camPermission.value = s === 'granted' || s === 'prompt' || s === 'denied' ? s : ''
    return camPermission.value
  } catch {
    camPermission.value = ''
    return ''
  }
}

/** qrScan 在 getUserMedia 失败后回调：记下异常名，并查一次 camera 权限态供两态判定 */
function onCamError(error: unknown) {
  camErrorName.value = String((error as { name?: unknown } | null)?.name || '')
  void refreshCameraPermission()
}

function getCameraTrack(): MediaStreamTrack | null {
  const stream = videoEl.value?.srcObject as MediaStream | null
  return stream?.getVideoTracks?.()[0] ?? null
}

/** 从当前视频轨的 getCapabilities() 判断是否支持 torch（iOS Safari 等不暴露就视为不支持） */
function refreshTorchSupport() {
  const track = getCameraTrack()
  const caps = track && typeof track.getCapabilities === 'function'
    ? (track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
    : null
  const supported = !!caps?.torch
  torchSupported.value = supported
  if (!supported) torchOn.value = false
}

async function toggleTorch() {
  const track = getCameraTrack()
  if (!track || !torchSupported.value) return
  const next = !torchOn.value
  try {
    await track.applyConstraints({ advanced: [{ torch: next }] } as unknown as MediaTrackConstraints)
    torchOn.value = next
  } catch {
    // 设备中途收回能力 / 不支持该约束：退回关闭，不弹错
    torchSupported.value = false
    torchOn.value = false
  }
}

/** 相机从 starting → scanning 时刷新手电筒能力；离开取景就复位 */
watch(state, (s) => {
  if (s === 'scanning') {
    refreshTorchSupport()
    startEnhancedDecode()
    return
  }
  stopEnhancedDecode()
  torchSupported.value = false
  torchOn.value = false
  if (s === 'failed') void refreshCameraPermission()
})

/**
 * 「去设置里打开」：网页没有直接跳系统/浏览器设置的通用 API，写死 URL 只会是死链。
 *  - 权限还能再问（prompt）：直接重走 getUserMedia，把浏览器权限弹窗调出来；
 *  - 已被拒（denied）或查不到 permissions：给平台提示（沿用现有 i18n 文案），请用户自己到设置里开。
 */
async function openSettings() {
  const perm = await refreshCameraPermission()
  if (perm === 'prompt') {
    settingsTip.value = ''
    retry()
    return
  }
  settingsTip.value = t('friend.scan.noCamera')
}
/** 只有真在扫的时候才画扫描线，别在相机没开时假装在扫 */
const lineVisible = computed(
  () => phase.value === 'scan' && !albumBusy.value && (state.value === 'starting' || state.value === 'scanning')
)

function clearHold() {
  if (hold) { clearTimeout(hold); hold = null }
}

/**
 * 记一笔「已发出的申请」：FriendProfileView 靠 `nochat-sent-requests` 显示「等待对方验证」，
 * 扫码加好友和输入NC号加好友必须写同一本账，否则同一个人两种入口看到的状态不一样。
 * 存不下不影响主流程。
 */
const SENT_KEY = 'nochat-sent-requests'
function rememberSent(pubkey: string, name: string) {
  try {
    const raw = localStorage.getItem(SENT_KEY)
    const map = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    map[pubkey] = { ts: Date.now(), name }
    localStorage.setItem(SENT_KEY, JSON.stringify(map))
  } catch { /* 存不下不影响加好友 */ }
}

/** 退出：优先回上一页；直接深链进来没有上一页时落到消息页，别把用户卡在全屏相机里 */
function leave() {
  const back = (window.history.state as { back?: string } | null)?.back
  if (back) router.back()
  else void router.replace('/messages')
}

/**
 * 从扫到的文本里取出 s / x（与 AddDeviceView.parseClaim 同一口径）：
 * 兼容 `https://…/#/add-device?s=..&x=..`、`#/add-device?s=..&x=..`、裸 `?s=..&x=..`。
 * s = 32 位 hex（sessionId），x = base64url 无填充公钥（≥20 字符）。
 */
function parseClaim(raw: string): { s: string; x: string } | null {
  const text = String(raw || '').trim()
  if (!text) return null
  const qs = text.includes('?') ? text.slice(text.indexOf('?') + 1).split('#')[0] : text
  let params: URLSearchParams
  try { params = new URLSearchParams(qs) } catch { return null }
  const s = (params.get('s') || '').trim()
  const x = (params.get('x') || '').trim()
  if (!/^[0-9a-f]{32}$/i.test(s) || !/^[A-Za-z0-9_-]{20,}$/.test(x)) return null
  return { s, x }
}

/**
 * 只做形状判断：名片必须是 { p: { pubkey, xpub, … } }。
 * 形状不对 = 别人家的码 / 网址 / 文本 → 静默继续扫（老板要求：其他什么都没有）。
 * 形状对但签名验不过 → 交给 store 抛错，那一层才提示「不是有效的NC二维码」。
 */
function isCardShape(json: string): boolean {
  try {
    const obj = JSON.parse(json) as { p?: { pubkey?: unknown; xpub?: unknown } }
    const p = obj?.p
    return typeof p?.pubkey === 'string' && p.pubkey.length > 0
      && typeof p?.xpub === 'string' && p.xpub.length > 0
  } catch { return false }
}

/**
 * 继续取景。qrScan 在把码交给 onCode 之前会自己 stop()（省电 + 防重复解码），
 * 所以「没结果」之后必须重新 start() 才继续扫；这里加锁，避免相机被并发重启。
 */
async function resume() {
  if (restarting) return
  restarting = true
  // 每次重新请求相机前清掉上一轮的失败细分与设置提示，避免旧异常名/旧权限态误判新一轮
  camErrorName.value = ''
  camPermission.value = ''
  settingsTip.value = ''
  try { await start() } finally { restarting = false }
}

/** 兜底屏点整屏 / 点底部「点屏幕重试」：重新 getUserMedia（正常取景时不做任何事） */
function retry() {
  if (!camError.value) return
  settingsTip.value = ''
  void resume()
}

function clearAlbumTip() {
  if (albumTipTimer) { clearTimeout(albumTipTimer); albumTipTimer = null }
  albumTip.value = ''
}

function flashAlbumTip(msg: string) {
  clearAlbumTip()
  albumTip.value = msg
  albumTipTimer = setTimeout(() => { albumTip.value = ''; albumTipTimer = null }, 2400)
}

function pickAlbum() {
  if (albumBusy.value) return
  settingsTip.value = ''
  albumInput.value?.click()
}

async function loadAlbumImage(file: File): Promise<{
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}> {
  const create = (globalThis as { createImageBitmap?: (blob: Blob) => Promise<ImageBitmap> }).createImageBitmap
  if (typeof create === 'function') {
    try {
      const bitmap = await create(file)
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => { try { bitmap.close() } catch { /* 已释放 */ } }
      }
    } catch { /* 老浏览器 / 格式不支持，走 Image 兜底 */ }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('image decode failed'))
      img.src = url
    })
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(url)
    }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

/** 多尺度 + canvas 二值化/放大重试：先原图试，再按亮度阈值二值化后重解。 */
function decodeFrameWithFallback(ctx: CanvasRenderingContext2D, w: number, h: number): string {
  try {
    const frame = ctx.getImageData(0, 0, w, h)
    const direct = jsQR(frame.data, w, h, { inversionAttempts: 'attemptBoth' })
    if (direct?.data) return String(direct.data)

    const len = w * h
    const gray = new Uint8ClampedArray(len)
    const hist = new Uint32Array(256)
    let min = 255, max = 0, sum = 0
    for (let i = 0; i < len; i++) {
      const o = i * 4
      const v = Math.round(frame.data[o] * 0.299 + frame.data[o + 1] * 0.587 + frame.data[o + 2] * 0.114)
      gray[i] = v; hist[v]++; sum += v
      if (v < min) min = v
      if (v > max) max = v
    }
    // Otsu 自适应阈值：弱光/反光的码用固定 128 二值化常常整片糊掉
    let weightBg = 0, sumBg = 0, best = 0, threshold = 128
    for (let t = 0; t < 256; t++) {
      weightBg += hist[t]
      if (!weightBg) continue
      const weightFg = len - weightBg
      if (!weightFg) break
      sumBg += t * hist[t]
      const meanBg = sumBg / weightBg
      const meanFg = (sum - sumBg) / weightFg
      const between = weightBg * weightFg * (meanBg - meanFg) * (meanBg - meanFg)
      if (between > best) { best = between; threshold = t }
    }
    const range = Math.max(1, max - min)
    const binary = new Uint8ClampedArray(len * 4)
    for (let i = 0; i < len; i++) {
      const stretched = Math.round((gray[i] - min) * 255 / range)
      const v = stretched < threshold ? 0 : 255
      const o = i * 4
      binary[o] = v; binary[o + 1] = v; binary[o + 2] = v; binary[o + 3] = 255
    }
    return String(jsQR(binary, w, h, { inversionAttempts: 'attemptBoth' })?.data || '')
  } catch { return '' }
}

/** 同一张图按多个缩放比例重画再解；mult > 1 就是放大重试，小码/远摄码靠这一轮救回。 */
function decodeWithScales(source: CanvasImageSource, width: number, height: number, longEdge: number, scales: number[]): string {
  if (!width || !height) return ''
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return ''
  const base = Math.min(1, longEdge / Math.max(width, height))
  for (const mult of scales) {
    const scale = base * mult
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    if (w * h > 2500000) continue
    canvas.width = w; canvas.height = h
    ctx.clearRect(0, 0, w, h)
    try { ctx.drawImage(source, 0, 0, w, h) } catch { continue }
    const text = decodeFrameWithFallback(ctx, w, h)
    if (text) return text
  }
  return ''
}

/** 相册识码：多尺度 + 二值化放大重试，长边先控到 1280 防止手机内存峰值。 */
async function decodeQrFromImage(file: File): Promise<string> {
  const image = await loadAlbumImage(file)
  try {
    return decodeWithScales(image.source, image.width, image.height, 1280, [0.75, 1, 1.5, 2])
  } finally {
    image.release()
  }
}

/** 相机取景也走同一套多尺度/二值化兜底，补 qrScan 单尺度 jsQR 的漏识别。 */
let enhanceRaf = 0
let enhanceLast = 0
let enhanceBusy = false
function decodeEnhancedFrame() {
  if (enhanceBusy || state.value !== 'scanning' || phase.value !== 'scan' || albumBusy.value || busy.value) return
  const v = videoEl.value
  if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return
  enhanceBusy = true
  try {
    const text = decodeWithScales(v, v.videoWidth, v.videoHeight, 960, [0.75, 1, 1.5])
    if (text) void onCode(text)
  } catch { /* 单帧失败继续取景 */ } finally { enhanceBusy = false }
}
function enhancedTick(ts: number) {
  if (state.value !== 'scanning') { enhanceRaf = 0; return }
  enhanceRaf = requestAnimationFrame(enhancedTick)
  if (ts - enhanceLast < 350) return
  enhanceLast = ts
  decodeEnhancedFrame()
}
function startEnhancedDecode() {
  if (enhanceRaf) return
  enhanceLast = 0
  enhanceRaf = requestAnimationFrame(enhancedTick)
}
function stopEnhancedDecode() {
  if (enhanceRaf) cancelAnimationFrame(enhanceRaf)
  enhanceRaf = 0
}

async function onAlbumFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0] || null
  input.value = ''
  if (!file || albumBusy.value) return
  albumBusy.value = true
  clearAlbumTip()
  // 先停相机，避免相册解码和相机抽帧同时抢 CPU / 同时交码。
  stop()
  try {
    const text = await decodeQrFromImage(file)
    if (!text) {
      flashAlbumTip(t('friend.result.failLong'))
      void resume()
      return
    }
    await onCode(text)
  } catch {
    flashAlbumTip(t('friend.result.failLong'))
    void resume()
  } finally {
    albumBusy.value = false
  }
}

async function onCode(raw: string) {
  if (busy.value || phase.value !== 'scan') return
  const text = String(raw || '').trim()
  if (!text) return

  // ① 设备登录码（PC / 平板出的码）：让那一端登录
  const claim = parseClaim(text)
  if (claim) {
    busy.value = true
    phase.value = 'working'
    stop()
    try {
      await router.replace({ path: '/add-device', query: { s: claim.s, x: claim.x } })
    } catch {
      busy.value = false
      void resume()
    }
    return
  }

  // ② 群二维码：解析群 id / 邀请 token / 有效期 / 审批人，进入入群申请。
  //    码里不要部署域名；有效期由 GroupView 的 requestGroupJoin 再做一次服务端侧校验。
  if (looksLikeGroupInviteCode(text)) {
    const invite = parseGroupInviteCode(text)
    if (invite) {
      busy.value = true
      phase.value = 'working'
      stop()
      try {
        const query: Record<string, string> = {
          join: '1', t: invite.token, x: String(invite.expiresAtSec), o: invite.owner
        }
        if (invite.ownerXpub) query.ox = invite.ownerXpub
        await router.replace({ path: `/group/${invite.gid}`, query })
      } catch {
        busy.value = false
        void resume()
      }
      return
    }
    // 群码格式对但过期/损坏：提示一次，不静默当普通文本
    clearHold()
    phase.value = 'fail'
    hold = setTimeout(() => { phase.value = 'scan'; busy.value = false; void resume() }, 1600)
    return
  }

  // ②b NC号短码：先向转话站解析签名名片，再发好友请求。
  const shortNc = extractNcFromScan(text)
  if (shortNc) {
    busy.value = true
    phase.value = 'working'
    stop()
    try {
      const peer = await store.addByNCNumber(shortNc)
      rememberSent(peer.pubkey, peer.displayName || '')
      phase.value = 'ok'
      clearHold()
      hold = setTimeout(leave, 1200)
    } catch {
      clearHold()
      lastFailText = text
      phase.value = 'fail'
      hold = setTimeout(() => { phase.value = 'scan'; busy.value = false; void resume() }, 1600)
    }
    return
  }

  // ③ 好友名片码：加好友（store 内部会 parseCard 验签，本屏不重复实现验签）
  const card = extractCardFromScan(text)
  if (card && isCardShape(card)) {
    busy.value = true
    phase.value = 'working'
    stop()
    try {
      const peer = await store.sendFriendRequest(card, '')
      rememberSent(peer.pubkey, peer.displayName || '')
      phase.value = 'ok'
      clearHold()
      hold = setTimeout(leave, 1200)
    } catch {
      // 码长得像名片但签名对不上：说一句，然后继续扫（不退出、不弹窗）。
      // 同一个坏码一直举在镜头前时只提示第一次，之后直接接着扫，别每 1.6s 闪一遍。
      clearHold()
      if (text === lastFailText) {
        busy.value = false
        void resume()
        return
      }
      lastFailText = text
      phase.value = 'fail'
      hold = setTimeout(() => {
        phase.value = 'scan'
        busy.value = false
        void resume()
      }, 1600)
    }
    return
  }

  // ④ 其他任何码：静默继续（不提示、不弹窗、不留字），重新开相机接着扫
  lastFailText = ''
  void resume()
}

onMounted(async () => {
  if (blocked) return
  // 0.8.22：外部转交入口 —— AddDeviceView 扫到好友码时带 ?code=（encodeURIComponent 原文）跳过来，
  // App.vue 的扫码落地判断对系统相机扫好友码也用同一参数。只处理一次，防重复投递。
  const code = String(route.query.code || '')
  if (code) {
    try { await router.replace({ path: route.path, query: { ...route.query, code: undefined } }) } catch { /* 清参数失败不拦 */ }
    await onCode(code)
    return
  }
  void resume()
})
onUnmounted(() => {
  clearHold()
  clearAlbumTip()
  stop()
})
</script>

<template>
  <div v-if="blocked" class="nc-scan nc-scan--blocked" role="alert">
    <div class="nc-scan__fallback-body">
      <p class="nc-scan__fallback-title">请在手机上操作</p>
      <p class="nc-scan__fallback-desc">扫一扫只支持手机端；电脑和平板不能扫码，请在手机上操作。</p>
      <button type="button" class="nc-scan__cta" @click="router.back()">返回</button>
    </div>
  </div>
  <!-- 全屏相机：fixed inset:0 盖住整个视口（含底部 tabbar），z-index 高于现有最高层 80 -->
  <div v-else class="nc-scan" :class="{ 'nc-scan--fallback': camError }" @click="retry">
    <video ref="videoEl" class="nc-scan__video" playsinline muted></video>

    <!-- 相册输入始终在 DOM 里：取景态与 NC-407 / NC-408 两个兜底态共用同一个 input，不依赖相机 -->
    <input ref="albumInput" class="nc-scan__file" type="file" accept="image/*" @change="onAlbumFile" />

    <!-- 取景态（NC-409）：提示行 + 208×208 四角框 + 扫描线 + 底部相册 / 手电筒 -->
    <template v-if="phase === 'scan' && !camError">
      <div class="nc-scan__view">
        <p class="nc-scan__hint">{{ t('scan.frame.hint') }}</p>
        <div class="nc-scan__frame" aria-hidden="true">
          <span class="nc-scan__corner nc-scan__corner--tl"></span>
          <span class="nc-scan__corner nc-scan__corner--tr"></span>
          <span class="nc-scan__corner nc-scan__corner--bl"></span>
          <span class="nc-scan__corner nc-scan__corner--br"></span>
          <div v-if="lineVisible" class="nc-scan__line"></div>
        </div>
      </div>

      <p v-if="albumTip" class="nc-scan__album-tip" role="status">{{ albumTip }}</p>

      <div class="nc-scan__tools" @click.stop>
        <button
          type="button"
          class="nc-scan__tool"
          :disabled="albumBusy"
          :aria-label="t('scan.frame.album')"
          :aria-busy="albumBusy ? 'true' : undefined"
          @click.stop="pickAlbum"
        >
          <NcIcon name="image" :size="20" />
          <span class="nc-scan__tool-label">{{ t('scan.frame.album') }}</span>
        </button>
        <button
          type="button"
          class="nc-scan__tool"
          :class="{ 'is-on': torchOn }"
          :disabled="!torchSupported"
          :aria-label="t('scan.frame.torch')"
          :aria-pressed="torchSupported ? (torchOn ? 'true' : 'false') : undefined"
          @click.stop="toggleTorch"
        >
          <NcIcon name="sun" :size="20" />
          <span class="nc-scan__tool-label">{{ t('scan.frame.torch') }}</span>
        </button>
      </div>
    </template>

    <!-- NC-407 相机权限被拒 / NC-408 无相机或被占用：深色相机底，标题 + 说明 + 主按钮 + 点屏幕重试 -->
    <div v-else-if="phase === 'scan' && camError" class="nc-scan__fallback" role="alert">
      <div class="nc-scan__fallback-body">
        <p class="nc-scan__fallback-title">
          {{ camErrorKind === 'denied' ? t('scan.cam.denied') : t('scan.cam.unavailable') }}
        </p>
        <p class="nc-scan__fallback-desc">
          {{ camErrorKind === 'denied' ? t('scan.cam.deniedDesc') : t('scan.cam.unavailableDesc') }}
        </p>
        <p class="nc-scan__fallback-alt">
          {{ camErrorKind === 'denied' ? t('scan.cam.deniedAlt') : t('scan.cam.unavailableAlt') }}
        </p>
        <p v-if="settingsTip" class="nc-scan__fallback-tip" role="status">{{ settingsTip }}</p>
        <div class="nc-scan__fallback-actions" @click.stop>
          <button
            v-if="camErrorKind === 'denied'"
            type="button"
            class="nc-scan__cta"
            @click.stop="openSettings"
          >
            {{ t('scan.cam.deniedCta') }}
          </button>
          <button
            type="button"
            class="nc-scan__cta"
            :class="{ 'nc-scan__cta--ghost': camErrorKind === 'denied' }"
            :disabled="albumBusy"
            :aria-busy="albumBusy ? 'true' : undefined"
            @click.stop="pickAlbum"
          >
            {{ t('scan.cam.album') }}
          </button>
        </div>
        <p v-if="albumTip" class="nc-scan__album-tip" role="status">{{ albumTip }}</p>
      </div>
      <button type="button" class="nc-scan__retry" @click.stop="retry">
        {{ t('scan.cam.tapRetry') }}
      </button>
    </div>

    <!-- 已识别到码，立即反馈； NC 号解析/好友请求需要等中继，不能让用户以为没反应 -->
    <div v-if="phase === 'working'" class="nc-scan__done nc-scan__done--working" role="status">
      <span class="nc-scan__spinner" aria-hidden="true"></span>
      <p class="nc-scan__tip">{{ t('friend.scan.working') }}</p>
    </div>

    <!-- 好友请求已发出：对勾 + 一行字，1.2s 后自动返回 -->
    <div v-else-if="phase === 'ok'" class="nc-scan__done">
      <NcIcon name="check" :size="2" class="nc-scan__ico nc-scan__ico--ok" />
      <p class="nc-scan__tip">{{ t('friend.scan.sent') }}</p>
    </div>

    <!-- 码像名片但验签不过：一行字，1.6s 后自动回到取景继续扫 -->
    <div v-else-if="phase === 'fail'" class="nc-scan__done">
      <NcIcon name="x" :size="2" class="nc-scan__ico nc-scan__ico--err" />
      <p class="nc-scan__tip">{{ t('friend.scan.invalid') }}</p>
    </div>
  </div>
</template>

<style scoped>
/* 全屏铺满：脱离 .nc-shell__detail 的文档流，盖住 tabbar / 顶部栏。
   相机底色永远是黑的，与主题无关，所以这一层的文字统一用白色（不跟 --text 走）。 */
.nc-scan {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: #000;
  -webkit-tap-highlight-color: transparent;
}

.nc-scan__video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  background: #000;
}

/* 兜底态底层也换成设计稿的深色相机底，避免圆角/滚动处透出纯黑 */
.nc-scan--fallback { background: #12161B; }

/* 取景层（NC-409 · 390×844 基准）：整块水平居中 + 距顶 286px（390 宽 → x91），取景框 208×208 */
.nc-scan__view {
  position: absolute;
  left: 50%;
  /* 390×844 基准：距顶 286px；矮屏按 33.9vh 收缩，避免取景框压到底部工具条 */
  top: 286px;
  top: clamp(160px, 33.9vh, 286px);
  z-index: 2;
  width: 208px;
  height: 208px;
  transform: translateX(-50%);
  pointer-events: none;
}

/* 提示行：取景框上方 18px，不遮挡框 */
.nc-scan__hint {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 18px);
  width: max-content;
  max-width: min(78vw, 320px);
  margin: 0;
  transform: translateX(-50%);
  color: #fff;
  font-size: var(--font-sm);
  line-height: 1.5;
  text-align: center;
  text-shadow: 0 1px 4px rgba(0, 0, 0, .82);
}

/* 取景框：208×208，无边框无底色，只有四角白线 */
.nc-scan__frame {
  position: relative;
  width: 208px;
  height: 208px;
}

/* 角标：每角一条 30 长 3 粗的白色边角线 */
.nc-scan__corner {
  position: absolute;
  width: 30px;
  height: 30px;
  border: 3px solid #fff;
}
.nc-scan__corner--tl { top: 0; left: 0; border-right: 0; border-bottom: 0; }
.nc-scan__corner--tr { top: 0; right: 0; border-left: 0; border-bottom: 0; }
.nc-scan__corner--bl { bottom: 0; left: 0; border-right: 0; border-top: 0; }
.nc-scan__corner--br { bottom: 0; right: 0; border-left: 0; border-top: 0; }

/* 扫描线：194×2（框内左右各留 7px），静态落在距框顶 98px（390 宽 → x98 y384 相对画布）；
   用 transform 上下平移，减少重排 */
.nc-scan__line {
  position: absolute;
  left: 7px;
  right: 7px;
  top: 98px;
  height: 2px;
  border-radius: 1px;
  background: var(--primary, #2f6fed);
  box-shadow: 0 0 8px rgba(47, 111, 237, .7);
  animation: nc-scan-sweep 2.2s ease-in-out infinite;
}
@keyframes nc-scan-sweep {
  0%, 100% { transform: translateY(-90px); }
  50% { transform: translateY(90px); }
}
@media (prefers-reduced-motion: reduce) {
  /* 静态位置就是画布坐标 y384，不假装在扫 */
  .nc-scan__line { animation: none; }
}

/* 底部工具条：相册在左 40、手电筒在右 40，距底 80（390×844 → y720） */
.nc-scan__tools {
  position: absolute;
  left: 40px;
  right: 40px;
  bottom: calc(80px + var(--safe-bottom));
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

/* 44×44 命中区：白色图标 + 图标下方文字标签 */
.nc-scan__tool {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 14px;
  background: rgba(0, 0, 0, .38);
  color: #fff;
  -webkit-tap-highlight-color: transparent;
}
.nc-scan__tool:disabled { opacity: .38; }
.nc-scan__tool.is-on { background: rgba(255, 255, 255, .24); }
.nc-scan__tool-label {
  font-size: calc(10px * var(--font-scale));
  font-weight: 500;
  line-height: 1.1;
  white-space: nowrap;
}

/* 相册输入：不可见，但保留 file 选择能力（两态共用） */
.nc-scan__file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }

/* 相册识码失败提示：取景态在工具条上方一行；兜底态回到按钮下方（见文件末尾覆盖） */
.nc-scan__album-tip {
  position: absolute;
  left: 50%;
  bottom: calc(140px + var(--safe-bottom));
  z-index: 3;
  max-width: min(84vw, 340px);
  margin: 0;
  padding: 8px 14px;
  transform: translateX(-50%);
  border-radius: 999px;
  background: rgba(0, 0, 0, .62);
  color: #fff;
  font-size: var(--font-sm);
  line-height: 1.4;
  text-align: center;
}

/* NC-407 / NC-408 兜底屏：深色相机底 #12161B，白字，主按钮 + 点屏幕重试 */
.nc-scan__fallback {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 32px 28px calc(96px + var(--safe-bottom));
  background: #12161B;
  color: #fff;
  text-align: center;
}
.nc-scan__fallback-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 320px;
}
.nc-scan__fallback-title {
  margin: 0;
  color: #fff;
  font-size: calc(20px * var(--font-scale));
  font-weight: 600;
  line-height: 1.35;
}
.nc-scan__fallback-desc {
  margin: 12px 0 0;
  color: rgba(255, 255, 255, .76);
  font-size: calc(14px * var(--font-scale));
  line-height: 1.7;
}
.nc-scan__fallback-alt {
  margin: 8px 0 0;
  color: rgba(255, 255, 255, .52);
  font-size: calc(13px * var(--font-scale));
  line-height: 1.6;
}
.nc-scan__fallback-tip {
  margin: 12px 0 0;
  color: rgba(255, 255, 255, .76);
  font-size: calc(13px * var(--font-scale));
  line-height: 1.6;
}
.nc-scan__fallback-actions {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 12px;
  width: 100%;
  max-width: 240px;
  margin-top: 28px;
}
.nc-scan__cta {
  height: 48px;
  padding: 0 20px;
  border: 0;
  border-radius: 999px;
  background: var(--primary, #2f6fed);
  color: #fff;
  font-size: var(--font-md);
  font-weight: 600;
  line-height: 1;
  -webkit-tap-highlight-color: transparent;
}
.nc-scan__cta:disabled { opacity: .6; }
.nc-scan__cta--ghost {
  border: 1px solid rgba(255, 255, 255, .32);
  background: transparent;
}
.nc-scan__retry {
  position: absolute;
  left: 50%;
  bottom: calc(40px + var(--safe-bottom));
  margin: 0;
  padding: 10px 18px;
  transform: translateX(-50%);
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, .62);
  font-size: var(--font-sm);
  line-height: 1.4;
  -webkit-tap-highlight-color: transparent;
}
.nc-scan__fallback .nc-scan__album-tip {
  position: static;
  margin-top: 14px;
  transform: none;
}
/* 结果层：压暗整屏，居中图标 + 一行字 */
.nc-scan__done {
  position: absolute;
  inset: 0;
  z-index: 7;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  background: rgba(0, 0, 0, .66);
  animation: nc-scan-fade .16s ease-out;
}
@keyframes nc-scan-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.nc-scan__ico { width: 72px; height: 72px; }
.nc-scan__ico--ok { color: var(--success); }
.nc-scan__ico--err { color: var(--danger); }

.nc-scan__tip {
  margin: 0;
  padding: 0 24px;
  color: #fff;
  font-size: var(--font-md);
  font-weight: 600;
  text-align: center;
}

.nc-scan-view { background: #000; color: #fff; }

/* 批次2视觉接线 */.nc-scan__done--working { gap: 18px; }
.nc-scan__spinner {
  width: 54px; height: 54px; border-radius: 50%;
  border: 4px solid rgba(255,255,255,.25); border-top-color: #fff;
  animation: nc-scan-spin .8s linear infinite;
}
@keyframes nc-scan-spin { to { transform: rotate(360deg); } }
</style>

