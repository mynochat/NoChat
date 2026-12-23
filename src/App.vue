<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from './stores/app'
import { setRecoveryConfirmed } from './core/db'
import { installAudioUnlock, startRingtone, stopRingtone } from './core/sound'
import { DESKTOP_REAUTH_FLAG, isDesktopShellRuntime, markDesktopActive, shouldRequireDesktopReauth } from './core/desktop-reauth'
import { applyTheme, watchSystemTheme } from './core/theme'
import { applyFontScale } from './core/font-size'
import { deviceType } from './core/device'
import { correctEntryAfterInit, isStandaloneShell } from './router'
import { scanLandingRedirect } from './core/scan-landing'
import { readIdentityHint } from './core/db'
import { DEFAULT_ORIGIN, LEGACY_ORIGIN } from './core/config'
import { useI18n } from './i18n/composables/useI18n'
import type { IncomingCall } from './core/call'
import NcIcon from './components/NcIcon.vue'

// P2-A：全局轻提示事件与低版本 iPhone 浅色入口阈值（iOS 16 以下）。
const TOAST_EVENT = 'nochat:toast'
const LEGACY_IOS_MAJOR = 16
const LIGHT_ENTRY_PATHS = ['/identity', '/install', '/add-device', '/recovery']

// 首屏只挂载启动壳；三端布局壳在进入后异步加载，避免阻塞首帧。
const AppMainLayout = defineAsyncComponent(() => import('./layouts/AppMainLayout.vue'))

// 通话/版本播报不是首屏必需，进入后按需动态加载。
type CallApi = typeof import('./core/call')
let callApi: CallApi | null = null
let callRuntimePromise: Promise<void> | null = null
let disposeCallkeep: (() => void) | null = null

const store = useAppStore()
const router = useRouter()
const route = useRoute()
const { t } = useI18n()

/** 桌面安装版预加载桥（Electron 注入；浏览器里为 undefined）。 */
type DesktopBridge = {
  platform?: string
  deviceInfo?: { name?: string; platform?: string; arch?: string; version?: string }
  notify?: (payload: { body: string; path: string }) => void
  setCallActive?: (active: boolean) => void
  onNotificationClick?: (cb: (payload: { path?: string }) => void) => () => void
}
function desktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { nochatDesktop?: DesktopBridge }).nochatDesktop
}
let offDesktopNotify: (() => void) | null = null
let pushAutoTimer: number | null = null
let onPushOnline: (() => void) | null = null
let onPushVisible: (() => void) | null = null
// 手机 = 身份唯一源头；tablet/desktop = 消费者（手机扫码添加设备）
const isPhone = deviceType() === 'phone'
// 扫码加好友：?add=<名片> 在「品牌页 → 安装 PWA → 首次打开」链路里要活下来。
// sessionStorage 只管当前标签页；localStorage 给安装后的首次启动兜底，消费一次即清除。
const PENDING_ADD_KEY = 'nochat:pending-add'
function stashPendingAdd(v: string) {
  if (!v) return
  try { sessionStorage.setItem(PENDING_ADD_KEY, v) } catch { /* ignore */ }
  try { localStorage.setItem(PENDING_ADD_KEY, v) } catch { /* ignore */ }
}
function takePendingAdd(): string {
  let v = ''
  try { v = sessionStorage.getItem(PENDING_ADD_KEY) || '' } catch { /* ignore */ }
  if (!v) { try { v = localStorage.getItem(PENDING_ADD_KEY) || '' } catch { /* ignore */ } }
  try { sessionStorage.removeItem(PENDING_ADD_KEY) } catch { /* ignore */ }
  try { localStorage.removeItem(PENDING_ADD_KEY) } catch { /* ignore */ }
  return v
}
// 首屏 logo 用矢量 SVG（gzip 12.8KB）：一次加载全尺寸复用、任意缩放不失真，
// 替代原来 nc-round-ui.png(27KB)+nc-round-v5.png(175KB) 两个位图各下各的。
// 老板反馈「扫码打开/加到桌面后 logo 要加载很久」——矢量只下一份且更小，彻底解决。
// manifest 安装图标仍保留 PNG（iOS/安卓加桌面强制要位图，SVG 会丢图标），不走页面加载路径。
const logoSrc = (window as any).__NC_LOGO__ || (import.meta.env.BASE_URL + 'nc-logo-vector.svg')
// Fork 治理：非官方域名显示社区镜像提示（不改功能，只做诚实告知）。
const mirrorNotice = ref(false)
try {
  const host = location.host
  const official = [DEFAULT_ORIGIN, LEGACY_ORIGIN].some(u => { try { return new URL(u).host === host } catch { return false } })
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || location.protocol === 'file:'
  if (!official && !local && !sessionStorage.getItem('nochat-mirror-notice-dismissed')) mirrorNotice.value = true
} catch { /* 无 location 环境忽略 */ }
function dismissMirrorNotice() {
  mirrorNotice.value = false
  try { sessionStorage.setItem('nochat-mirror-notice-dismissed', '1') } catch { /* noop */ }
}
function isLegacyIOS(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  if (!/(iPhone|iPad|iPod)/i.test(ua)) return false
  const m = ua.match(/OS\s+(\d+)[_.]\d+/i)
  return !!m && Number(m[1]) < LEGACY_IOS_MAJOR
}
function isLightEntry(path: string): boolean {
  return LIGHT_ENTRY_PATHS.some(p => path === p || path.startsWith(p + '/'))
}
function syncLegacyIOSLight(path = route.path): void {
  if (typeof document === 'undefined') return
  const force = isLegacyIOS() && isLightEntry(path)
  document.documentElement.dataset.ncForceLight = force ? 'true' : 'false'
}

const booting = ref(true)
const phrase = ref('')
const confirmed = ref(false)
const showPhrase = ref(false)
const copied = ref(false)
const error = ref('')
// 身份码页的教程默认折叠：12 词教程不再整屏铺开（方案 §1.2 A2）
const tutorialOpen = ref(false)

// 直连收到文件时的全局轻提示
const globalToast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null
let lastToastText = ''
let lastToastAt = 0
let bannerTimer: ReturnType<typeof setTimeout> | null = null
async function openBanner() {
  const b = store.banner
  if (!b) return
  store.clearBanner()
  // 通知目标已删除/已过期：回到对应列表，不白屏。
  if (b.path.startsWith('/intro/')) {
    const id = b.path.split('/')[2] || ''
    if (!store.intros.some(x => x.id === id)) {
      router.push('/requests?tab=intros')
      showGlobalToast(t('notify.gone'))
      return
    }
  }
  if (b.path.startsWith('/meet/chat/')) {
    const pub = b.path.split('/')[3] || ''
    if (!store.meetChats.some(x => x.tempPub === pub)) {
      router.push('/meet/hellos')
      showGlobalToast(t('notify.gone'))
      return
    }
  }
  router.push(b.path)
}
// v1.1：前台顶部横幅；同页不提醒，3 秒自动消失。
watch(() => store.banner, b => {
  if (!b) return
  if (route.path === b.path || (b.path.startsWith('/meet/chat/') && route.path === b.path)) {
    showGlobalToast(b.text)
    store.clearBanner()
    return
  }
  if (bannerTimer) clearTimeout(bannerTimer)
  bannerTimer = setTimeout(() => store.clearBanner(), 3000)
})
function showGlobalToast(msg: string, duration = 3000) {
  if (!msg) return
  const now = Date.now()
  if (msg === lastToastText && now - lastToastAt < 1000) return
  lastToastText = msg
  lastToastAt = now
  globalToast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { if (globalToast.value === msg) globalToast.value = '' }, duration)
}
function onGlobalToast(e: Event) {
  const detail = (e as CustomEvent<string | { message?: string }>).detail
  const msg = typeof detail === 'string' ? detail : detail?.message || ''
  showGlobalToast(msg)
}

// 通话来电浮层：收到 CALL_SIGNAL offer 时弹出，用户决定接听/拒接
const incoming = ref<IncomingCall | null>(null)
const incomingBusy = ref(false)
const incomingName = computed(() => {
  if (!incoming.value) return ''
  const c = store.contactList.find(x => x.pubkey === incoming.value!.fromPub)
  return c ? (c.remark || c.profile?.displayName || '未知联系人') : '未知联系人'
})
const incomingRingingTimer: { id?: number } = {}
let stopIncomingRing: (() => void) | null = null
// 通知桌面壳当前是否在通话/来电中：自动更新只会在托盘隐藏且非通话时静默重启。
watch(
  [() => route.path, incoming],
  ([path, call]) => {
    const onCallRoute = path === '/call' || path.startsWith('/call/')
    const callActive = onCallRoute || !!call
    desktopBridge()?.setCallActive?.(callActive)
    try { document.documentElement.dataset.nochatCallActive = callActive ? '1' : '0' } catch { /* noop */ }
  },
  { immediate: true }
)
function clearRinging() {
  if (incomingRingingTimer.id) { clearTimeout(incomingRingingTimer.id); incomingRingingTimer.id = undefined }
  stopIncomingRing?.(); stopIncomingRing = null
  stopRingtone()
}
async function doAcceptCall() {
  if (incomingBusy.value || !incoming.value) return
  incomingBusy.value = true
  clearRinging()
  const fromPub = incoming.value.fromPub
  const video = incoming.value.video
  const ok = await (callApi ? callApi.acceptIncoming() : false)
  incoming.value = null
  incomingBusy.value = false
  if (ok) router.replace({ path: `/call/${fromPub}`, query: video ? { video: '1', incoming: '1' } : { incoming: '1' } })
  else showGlobalToast('无法接听：麦克风权限或转话站不可用')
}
function doRejectCall() {
  clearRinging()
  callApi?.rejectIncoming()
  incoming.value = null
}
/** 对方在来电界面挂断/拒接：清浮层并提示 */
function onCallEnded() {
  if (incoming.value) {
    incoming.value = null
    clearRinging()
    showGlobalToast('对方已取消通话')
  }
}

const phraseWords = computed(() => (phrase.value ? phrase.value.split(/\s+/).filter(Boolean) : []))

let stopBeacon: (() => void) | null = null
let stopThemeWatch: (() => void) | null = null
let offIncoming: (() => void) | null = null
let offCallEnded: (() => void) | null = null
let desktopActivityTimer: number | null = null
let removeDesktopActivityListeners: (() => void) | null = null

function installDesktopActivityTracking(): void {
  if (!isDesktopShellRuntime()) return
  const mark = () => {
    try { if (sessionStorage.getItem(DESKTOP_REAUTH_FLAG) === '1') return } catch { /* ignore */ }
    markDesktopActive()
  }
  window.addEventListener('beforeunload', mark)
  window.addEventListener('pagehide', mark)
  window.addEventListener('pageshow', mark)
  document.addEventListener('visibilitychange', mark)
  desktopActivityTimer = window.setInterval(mark, 60_000)
  removeDesktopActivityListeners = () => {
    window.removeEventListener('beforeunload', mark)
    window.removeEventListener('pagehide', mark)
    window.removeEventListener('pageshow', mark)
    document.removeEventListener('visibilitychange', mark)
  }
}

async function ensureCallRuntime(): Promise<void> {
  if (callRuntimePromise) return callRuntimePromise
  callRuntimePromise = (async () => {
    const [call, callkeep] = await Promise.all([import('./core/call'), import('./core/callkeep')])
    callApi = call
    const binding = await callkeep.bindCallkeepActions({
      onAnswered: async () => {
        const ok = await call.acceptIncoming()
        if (ok) router.replace({ path: '/call/' + (incoming.value?.fromPub || ''), query: incoming.value?.video ? { video: '1', incoming: '1' } : { incoming: '1' } })
      },
      onRejected: () => { call.rejectIncoming() },
    })
    disposeCallkeep = () => binding.dispose()
    offIncoming = call.onIncoming((c) => {
      if (call.getState() === 'connecting' || call.getState() === 'connected') return
      incoming.value = c
      clearRinging()
      stopIncomingRing = startRingtone(c.video ? 'video' : 'voice')
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        try {
          desktopBridge()?.notify?.({
            body: c.video ? '你有一条 NoChat 视频通话邀请' : '你有一条 NoChat 语音通话邀请',
            path: '/messages'
          })
        } catch { /* 通知失败不阻断来电浮层 */ }
      }
      incomingRingingTimer.id = window.setTimeout(() => {
        if (incoming.value?.sid === c.sid) { clearRinging(); call.rejectIncoming(); incoming.value = null }
      }, 30000)
    })
    offCallEnded = call.onEnded(onCallEnded)
    window.setTimeout(() => { try { call.prewarmIce() } catch { /* 预热失败不影响通话 */ } }, 350)
  })()
  return callRuntimePromise
}

const tutorial = [
  { title: '关于身份码', body: '这 12 个词是你的 NoChat 身份凭证。更换设备或重装应用时，用它恢复身份。' },
  { title: '保存方式', body: '请抄写在纸上，或离线保存在本机相册。请勿仅凭记忆，也不要复制后不保存就关闭页面。' },
  { title: '遗失后果', body: '身份码遗失后，该身份的通讯录将无法恢复，任何人都无法代为找回。' },
  { title: '更换设备', body: '在新设备选择「添加这台设备」，扫描旧设备显示的二维码；旧设备不在身边时，选择「输入身份码」并填入这 12 个词。身份与通讯录将自动恢复，聊天记录不会转移。' },
  { title: '安全须知', body: '请勿将身份码告知他人、发送至群聊或上传至网盘。' }
]

// 主壳导航与布局交给 AppMainLayout（phone/tablet/pc 三套壳共用一份页面逻辑）。

// 恢复/添加设备这些页面在没有身份时也要能独立渲染，不能被欢迎页盖住
const showRecovery = computed(() => route.path.startsWith('/recovery') || route.path.startsWith('/add-device'))
// 手机扫「添加设备」码进来的批准页，即使本机还没身份也要能显示提示
const showGrant = computed(() => route.path.startsWith('/add-device') && !!route.query.s)
// 全屏独立壳（02 篇 §3.2 形态 B）：锁屏 / 唤醒 / 退出 / 通话，不套主壳、不带侧栏与 TabBar。
// 锁屏路由必须能在没有身份的冷启动下直接渲染，否则守卫跳过来会撞成白屏。
const bareShell = computed(() => (route.meta as Record<string, unknown>).shell === 'B' || (route.meta as Record<string, unknown>).fullscreen === true || route.path.startsWith('/recovery') || route.path === '/add-friend/scan' || route.path === '/identity/create' || route.path === '/identity/input' || route.path === '/invite')
const needConfirm = computed(() => !!store.myPub && !store.recoveryConfirmed && !showRecovery.value)

async function copyPhrase() {
  try {
    await navigator.clipboard.writeText(phrase.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 3000)
  } catch {
    error.value = '复制失败，请手动抄写上面的身份码'
  }
}

async function enterMain() {
  if (!confirmed.value) return
  await setRecoveryConfirmed(true)
  store.recoveryConfirmed = true
  sessionStorage.removeItem('nochat_pending_phrase')
  showPhrase.value = false
  // 方案 §1.2 A2：不再突兀地跳去加好友——落到消息页，
  // 空态里本来就有「去加第一个好友」的大按钮。
  // 唯一例外是扫码进来（URL 带邀请码）的人，直接去把好友加上。
  // 扫「我的二维码」（?add=）进来的新用户：建完身份直接去加好友。
  const pendingAdd = takePendingAdd()
  if (pendingAdd) {
    router.replace({ path: '/add-friend/no', query: { add: pendingAdd } })
    return
  }
  const invite = new URLSearchParams(location.hash.split('?')[1] || '').get('c')
  router.replace(invite ? `/invite?c=${encodeURIComponent(invite)}` : '/messages')
}

watch(() => store.deviceRemoved, (removed) => {
  // 被移出不再锁全屏，只在顶部给一条提示条（方案 §3.4.4 / U2-8）
  // 被移出后主壳不再可用：直接送去设备登录页（重新扫码添加这台设备）
  if (removed) router.replace('/add-device')
})
// 低版本 iPhone 在身份/安装入口强制浅色；其它路由与平台不写强制标记。
watch(() => route.path, (path) => syncLegacyIOSLight(path))

// 层 1：SW 通知点击 → 页面收到 postMessage → 刷新事件流（来电 offer 会在中继重连后到达，App.vue 的来电浮层自动弹出）。
async function onPushMessage(e: MessageEvent) {
  const data = e.data as { type?: string; pushType?: string; eventIds?: string[]; action?: string }
  if (data?.type !== 'nochat:push') return
  try { await store.refresh(); void store.catchUpNow() } catch { /* 刷新失败也无妨，正常监听会拉到 */ }
  // 来电：等 relay 重连后 offer 自然到达，onIncoming 会弹浮层，这里只需确保不在通话页。
  // 其他类型：按通知语义路由（与横幅一致）。
  if (data.pushType === 'friend-request') router.push('/requests')
  else if (data.pushType === 'friend-accept') router.push('/messages')
  else if (data.pushType === 'intro') router.push('/requests?tab=intros')
  else if (data.pushType === 'hello' || data.pushType === 'meet-msg') router.push('/meet/hellos')
}

// 层 0：预约通话——从 CallView 的「发消息预约」跳到聊天页后自动发一句话。
function onBookCall(e: Event) {
  const detail = (e as CustomEvent).detail as { peer: string; video: boolean }
  if (!detail?.peer) return
  const text = detail.video
    ? '我现在方便视频通话，看到后回个电话吧'
    : '我现在方便语音通话，看到后回个电话吧'
  void store.send(detail.peer, { type: 'text', text }).catch(() => { /* 发不出去用户可手动重试 */ })
}

function replaceEntry(target: string, extraQuery: Record<string, string | null | Array<string | null>> = {}) {
  const r = router.resolve(target)
  void router.replace({ path: r.path, query: { ...r.query, ...extraQuery }, hash: r.hash })
}

onMounted(async () => {
  installAudioUnlock()
  // 2026-12-19：系统相机扫「我的二维码」进来的是 ?add=<名片>（位于 # 之前）。
  // 先存进 sessionStorage：装 PWA / 创建身份 / 重启都不丢，进主壳后直达加好友。
  try {
    const search = new URLSearchParams(location.search)
    const sp = search.get('add')
    const sn = search.get('n')
    if (sp) stashPendingAdd(sp)
    else if (sn) stashPendingAdd('NC:' + sn)
  } catch { /* ignore */ }
  window.addEventListener('nochat:book-call', onBookCall as EventListener)
  window.addEventListener(TOAST_EVENT, onGlobalToast as EventListener)
  syncLegacyIOSLight()
  // 通话模块延后加载，不阻塞首屏。
  void ensureCallRuntime()
  navigator.serviceWorker?.addEventListener('message', onPushMessage as unknown as EventListener)
  const desktop = desktopBridge()
  if (desktop?.onNotificationClick) {
    offDesktopNotify = desktop.onNotificationClick((payload) => {
      const path = typeof payload?.path === 'string' && payload.path.startsWith('/') && !payload.path.startsWith('//')
        ? payload.path
        : '/messages'
      void router.push(path)
    })
  }
  // #1055：来电通知/消息通知默认打开——首次用户手势自动申请通知权限；已授权则直接订阅 Web Push（用户拒绝则不再打扰）
  // 桌面安装版本机原生托盘通知已接管，不再向浏览器 Web Push 订阅（关闭窗口后进程仍在托盘运行）。
  const autoPushTick = async () => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    if (!store.pushAuto || store.pushEnabled) return
    try { await store.pushSubscribe() } catch { /* 静默重试 */ }
  }
  void autoPushTick()
  pushAutoTimer = window.setInterval(() => { void autoPushTick() }, 60 * 1000)
  onPushOnline = () => { void autoPushTick(); void store.catchUpNow().catch(() => {}) }
  window.addEventListener('online', onPushOnline)
  onPushVisible = () => { if (document.visibilityState === 'visible') { void autoPushTick(); void store.catchUpNow().catch(() => {}) } }
  document.addEventListener('visibilitychange', onPushVisible)

  const enableNotifyDefaults = async () => {
    window.removeEventListener('pointerdown', enableNotifyDefaults, true)
    try {
      const ok = await store.requestNotifyPermission()
      if (ok && !store.pushEnabled) await store.pushSubscribe()
    } catch { /* 忽略 */ }
  }
  try {
    if (!desktop?.notify && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      window.addEventListener('pointerdown', enableNotifyDefaults, true)
    } else if (!desktop?.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted' && !store.pushEnabled) {
      void store.pushSubscribe()
    }
  } catch { /* 忽略 */ }
  document.addEventListener('keydown', onRoleButtonKey)
  applyTheme()
  applyFontScale()
  stopThemeWatch = watchSystemTheme()
  // 收到直连文件就自动保存一次，注册一次即可
  store.onDirectFile((blob, meta) => {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = meta?.name || '文件'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
    showGlobalToast(`收到直连文件：${meta?.name || '文件'}`)
  })
  try {
    // 手机本机无需门禁：清除上一会话可能遗留的锁屏标志，确保冷启动直达聊天页。
    try { sessionStorage.removeItem('nochat_locked'); sessionStorage.removeItem('nochat_face_bypass') } catch { /* 忽略 */ }
    // PC 桌面端：关闭超过 12 小时再次打开必须重新手机扫码确认；12 小时内直接进入。
    const requireReauth = shouldRequireDesktopReauth()
    try {
      if (requireReauth) sessionStorage.setItem(DESKTOP_REAUTH_FLAG, '1')
      else sessionStorage.removeItem(DESKTOP_REAUTH_FLAG)
    } catch { /* ignore */ }
    installDesktopActivityTracking()
    if (!requireReauth) markDesktopActive()
    // 启动硬超时：IndexedDB 在 iOS PWA 冷启偶发阻塞时，不能把用户卡在蓝色启动壳。
    // 先渲染路由（路由本身已用同步身份提示决定入口），慢初始化继续在后台完成。
    const initPromise = store.init()
    // init 完整结束后若本机有身份，确保补一轮登录后同步（即使超过 1200ms 竞态线才完成）
    initPromise.then(() => {
      if (!requireReauth && store.myPub && !store.deviceRemoved) { try { store.startListening(); void store.afterLoginSync() } catch { /* noop */ } }
    }).catch(() => { /* init 失败由 1200ms 竞态兜底 */ })
    await Promise.race([initPromise, new Promise<void>(resolve => setTimeout(resolve, 1200))])
    // V080-pc-01：等路由完成初始导航再判入口，避免冷启动深链被 route.path='/' 竞态覆盖。
    await router.isReady()
    // 冷启动竞态纠正：'/' 的重定向在 store init 完成前就按"无身份"判了落点，
    // 有身份的老用户会被卡在登录页。init 完成后按真实身份状态纠偏一次：
    //   有身份却被落在登录页（非扫码批准/非被移出）→ 送回正常落地页；
    //   无身份却停在主壳 → 送回身份入口（手机 /identity，PC/平板 /add-device）。
    // V080-pc-04 / #925：冷启动 '/' 重定向早于 store.init()，有身份也会先落 /install?mode=desktop；
    // 统一交给 correctEntryAfterInit 纠偏（/identity、/add-device、/install 三处入口都回主壳）。
    // 扫码落地前置判断（0.8.22）：系统相机/浏览器扫码器直接扫 PC 登录码或好友码时，
    // 无身份且未安装 NoChat → 统一送 /install（保留扫码参数）；有身份或已装不拦。
    // 优先于旧 correctEntryAfterInit，保证 s&x / c 参数不丢。
    const landing = scanLandingRedirect({
      path: route.path,
      query: route.query as Record<string, unknown>,
      hasIdentity: !!store.myPub || readIdentityHint(),
      installed: isStandaloneShell(),
    })
    const corrected = correctEntryAfterInit({
      path: route.path,
      hasIdentity: !!store.myPub,
      deviceRemoved: store.deviceRemoved,
      hasGrantQuery: !!route.query.s || route.query.reauth === '1',
      ua: navigator.userAgent,
      touchTablet: deviceType() !== 'phone' && navigator.maxTouchPoints > 1,
    })
    if (requireReauth) {
      if (route.path !== '/add-device' || String(route.query.role || '') !== 'new' || String(route.query.reauth || '') !== '1') {
        await router.replace({ path: '/add-device', query: { role: 'new', reauth: '1' } })
      }
    } else if (landing.redirect) {
      // 扫码落地优先：保留 s&x / c 等扫码参数，不被旧纠偏吞掉
      replaceEntry(landing.redirect, store.myPub ? {} : route.query)
    } else if (corrected) {
      // 无身份时带上 query（如邀请码 ?c=）：建完身份 enterMain 还要靠它续上加好友流程
      replaceEntry(corrected, store.myPub ? {} : route.query)
    }
    // 已有身份的用户扫名片链接（?add=）→ 直达加好友确认页
    if (store.myPub && !store.deviceRemoved) {
      const pendingAdd = takePendingAdd()
      if (pendingAdd && route.path !== '/add-friend/no') {
        void router.replace({ path: '/add-friend/no', query: { add: pendingAdd } })
      }
    }
    if (store.myPub && !store.recoveryConfirmed) {
      phrase.value = sessionStorage.getItem('nochat_pending_phrase') || ''
      // #1029：会话里没有暂存时从本机身份回读 12 词，避免出现「有页面没词」的丢词空页
      if (!phrase.value.trim()) {
        try { phrase.value = await store.revealPhrase() } catch { /* 读取失败时模板给提示 */ }
      }
      showPhrase.value = true
    }
    if (!requireReauth && store.myPub && !store.deviceRemoved) {
      store.startListening()
      // 0.8.26：统一走登录后首同步（等中继→广播→拉备份→刷新），覆盖“身份来自迁移/恢复”的场景
      void store.afterLoginSync().catch(() => { /* 中继还没连上，不影响本机使用 */ })
      // 我是活着的种子：定期广播版本，让离线种子/老版本能从用户网发现我有新版
      void import('./core/version-beacon').then(({ startVersionBeaconLoop }) => {
        stopBeacon = startVersionBeaconLoop(() => window.location.href)
      }).catch(() => { /* 版本播报失败不影响使用 */ })
    }
  } finally {
    booting.value = false
  }
})
onUnmounted(() => {
  if (pushAutoTimer) clearInterval(pushAutoTimer)
  if (onPushOnline) window.removeEventListener('online', onPushOnline)
  if (onPushVisible) document.removeEventListener('visibilitychange', onPushVisible)
  window.removeEventListener('nochat:book-call', onBookCall as EventListener)
  window.removeEventListener(TOAST_EVENT, onGlobalToast as EventListener)
  if (toastTimer) clearTimeout(toastTimer)
  try { document.documentElement.removeAttribute('data-nc-force-light') } catch { /* noop */ }
  navigator.serviceWorker?.removeEventListener('message', onPushMessage as unknown as EventListener)
  offDesktopNotify?.(); offDesktopNotify = null
  desktopBridge()?.setCallActive?.(false)
  stopBeacon?.(); stopThemeWatch?.(); disposeCallkeep?.(); offIncoming?.(); offCallEnded?.(); clearRinging()
  if (desktopActivityTimer) { clearInterval(desktopActivityTimer); desktopActivityTimer = null }
  removeDesktopActivityListeners?.(); removeDesktopActivityListeners = null
  document.removeEventListener('keydown', onRoleButtonKey)
})

// 无障碍：role="button" 的自定义元素（如可点击列表项）支持键盘 Enter/空格触发
function onRoleButtonKey(e: KeyboardEvent) {
  if (e.key !== 'Enter' && e.key !== ' ') return
  const el = e.target as HTMLElement | null
  if (el?.getAttribute?.('role') === 'button') {
    e.preventDefault()
    el.click()
  }
}
</script>

<template>
  <div v-if="booting" class="nc-boot-app" aria-label="NoChat 正在打开"><div class="nc-boot-app__logo"><img :src="logoSrc" alt="" /></div><div class="nc-boot-app__name">NoChat</div><div class="nc-boot-app__hint"><span class="nc-boot-app__spin"></span>通讯连接中…</div><div class="nc-boot-app__skeleton" aria-hidden="true"><span class="nc-skeleton nc-skeleton__line nc-skeleton__line--md"></span><span class="nc-skeleton nc-skeleton__line nc-skeleton__line--sm"></span></div></div>

  <!-- 刷脸门禁已移除：手机本机无需刷脸解锁 -->

  <!-- 全屏独立壳（形态 B）：锁屏 / 唤醒 / 退出 / 通话。不套主壳，没有侧栏和 TabBar -->
  <router-view v-else-if="bareShell" v-slot="{ Component }">
    <component :is="Component" />
  </router-view>

  <!-- 首次启动引导：欢迎页已废除（老板 2026-12-12）。无身份 → 路由落地 /identity（手机）
       或 /add-device（PC/平板登录码）；本组件只保留 12 词身份码确认覆盖层。 -->
  <!-- 强制展示 12 词身份码（生成这一刻唯一一次） -->
  <div v-else-if="!showRecovery && !showGrant && (showPhrase || needConfirm)" class="nc-onboard">
    <div class="nc-onboard__stage">
      <img class="nc-onboard__logo nc-onboard__logo--sm" :src="logoSrc" alt="NoChat" />
      <div class="nc-onboard__brand nc-u-title-lg">抄好这 12 个词</div>
      <p class="nc-onboard__hint">只显示这一次，请抄到纸上收好；勿告诉他人，丢失后无法找回。</p>
      <div class="nc-onboard__card">
        <div class="nc-phrase">
          <div v-for="(w, i) in phraseWords" :key="i" class="nc-phrase__word">
            <span class="nc-phrase__no">{{ String(i + 1).padStart(2, '0') }}</span><span>{{ w }}</span>
          </div>
        </div>
        <p v-if="!phraseWords.length" class="nc-hint nc-warn">身份码读取中…若一直不显示请重新登录查看</p>
        <button class="nc-btn nc-btn--secondary nc-btn--block" @click="copyPhrase">
          {{ copied ? '已复制，请抄到纸上收好' : '复制身份码' }}
        </button>
        <label class="nc-check nc-check--strong nc-u-mt-3">
          <input type="checkbox" v-model="confirmed" /> 我已抄好并离线收好
        </label>
        <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="!confirmed" @click="enterMain">
          收好了，开始用
        </button>
        <p v-if="store.identityError" class="nc-warning-line nc-warn">{{ store.identityError }}</p>
        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
      </div>
    </div>
  </div>
  <!-- 主界面：布局由 AppMainLayout 按视口切换三套壳（电话/平板/PC）；无身份绝不渲染空主壳 -->
  <AppMainLayout v-else-if="store.myPub" />
  <div v-else class="nc-boot-app" aria-label="NoChat 正在打开"><div class="nc-boot-app__logo"><img :src="logoSrc" alt="" /></div><div class="nc-boot-app__name">NoChat</div><div class="nc-boot-app__hint"><span class="nc-boot-app__spin"></span>通讯连接中…</div><div class="nc-boot-app__skeleton" aria-hidden="true"><span class="nc-skeleton nc-skeleton__line nc-skeleton__line--md"></span><span class="nc-skeleton nc-skeleton__line nc-skeleton__line--sm"></span></div></div>

  <div v-if="mirrorNotice" class="nc-mirror-note" role="status">
    <span class="nc-mirror-note__text">{{ t('fork.mirrorNote') }}</span>
    <button type="button" class="nc-mirror-note__x" :aria-label="t('aria.close')" @click="dismissMirrorNotice"><NcIcon name="x" :size="16" /></button>
  </div>

  <div v-if="store.banner" class="nc-social-banner" role="status" @click="openBanner">
    <span class="nc-social-banner__text">{{ store.banner.text }}</span>
    <button type="button" class="nc-social-banner__x" :aria-label="t('aria.close')" @click.stop="store.clearBanner()"><NcIcon name="x" :size="16" /></button>
  </div>

  <Transition name="nc-toast">
    <div v-if="globalToast" class="nc-toast" role="status" aria-live="polite">{{ globalToast }}</div>
  </Transition>

  <!-- 通话来电浮层：收到对端 offer，用户决定接听/拒接（绝不自动接听） -->
  <Transition name="nc-sheet">
    <div v-if="incoming" class="nc-incoming" role="dialog" aria-label="来电">
      <div class="nc-incoming__card">
        <div class="nc-incoming__ic" aria-hidden="true">
          <NcIcon v-if="incoming.video" name="video" :size="30" />
          <NcIcon v-else name="phone" :size="30" />
        </div>
        <div class="nc-incoming__title">{{ incomingName }}</div>
        <div class="nc-incoming__sub">{{ incoming.video ? '视频通话' : '语音通话' }} · 端到端加密</div>
        <div class="nc-incoming__acts">
          <button class="nc-incoming__reject" :disabled="incomingBusy" @click="doRejectCall">拒接</button>
          <button class="nc-incoming__accept" :disabled="incomingBusy" @click="doAcceptCall">{{ incomingBusy ? '接听中…' : '接听' }}</button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* PC/平板无身份首屏（旧版遗留样式，当前欢迎页已改为六分支，见 .nc-welcome）。 */
.nc-onboard__login :deep(.nc-btn--secondary),
.nc-onboard__login :deep(.nc-btn--ghost),
.nc-onboard__login :deep(.nc-header),
.nc-onboard__login :deep(.nc-dev-foot),
/* 「没有扫码就点下面输入身份码」提示：PC/平板登录只有扫码一种，必须一并隐藏 */
.nc-onboard__login :deep(.nc-u-hint-flush) { display: none; }
.nc-onboard__login { width: 100%; }
.nc-onboard__login-title { font-size: calc(18px * var(--font-scale)); font-weight: 700; margin-bottom: 4px; }
.nc-onboard__login-tip { font-size: calc(13px * var(--font-scale)); opacity: .72; margin: 0 0 8px; }

/* 通话来电浮层 */
.nc-incoming {
  position: fixed; inset: 0; z-index: 200;
  display: flex; align-items: flex-end; justify-content: center;
  padding: 0 var(--space-4) calc(24px + var(--safe-bottom));
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(3px);
}
.nc-incoming__card {
  width: min(340px, calc(100% - 40px));
  background: var(--surface);
  border-radius: var(--radius-sheet) var(--radius-sheet) var(--radius-card) var(--radius-card);
  padding: 32px var(--space-5) var(--space-5);
  text-align: center;
  border: 1px solid var(--border);
}
.nc-incoming__ic {
  width: 64px; height: 64px; margin: 0 auto 16px;
  border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--primary);
}
.nc-incoming__title { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-incoming__sub { font-size: calc(13px * var(--font-scale)); color: var(--muted); margin-top: 6px; }
.nc-incoming__acts { display: flex; gap: 16px; margin-top: 28px; }
.nc-incoming__acts button {
  flex: 1; height: 48px; border: 0; border-radius: 24px;
  font-family: inherit; font-size: calc(16px * var(--font-scale)); font-weight: 600; cursor: pointer;
}
.nc-incoming__acts button:disabled { opacity: .5; cursor: default; }
.nc-incoming__reject { background: var(--danger); color: var(--on-danger); }
.nc-incoming__accept { background: var(--primary); color: var(--on-primary); }
.nc-mirror-note { position: fixed; top: 0; left: 0; right: 0; z-index: 259; display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: #fff8e5; color: #7a5b00; font-size: calc(12px * var(--font-scale)); }
.nc-mirror-note__text { flex: 1; min-width: 0; }
.nc-mirror-note__x { border: 0; background: transparent; color: #7a5b00; font-size: calc(18px * var(--font-scale)); cursor: pointer; }
.nc-social-banner {
  position: fixed; top: 56px; left: 50%; transform: translateX(-50%);
  z-index: 260; display: flex; align-items: center; gap: var(--space-3);
  width: min(420px, calc(100% - 24px)); min-height: 44px;
  padding: 8px 12px; border: 1px solid var(--brand-line); border-radius: var(--radius-md);
  background: var(--surface); color: var(--text); font-size: var(--font-sm);
  cursor: pointer;
}
.nc-social-banner__text { flex: 1; min-width: 0; }
.nc-social-banner__x { border: 0; background: transparent; color: var(--text-tertiary); font-size: calc(20px * var(--font-scale)); line-height: 1; cursor: pointer; }
.nc-boot-app { position: fixed; inset: 0; z-index: var(--z-sheet); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-3); background: var(--primary); color: var(--on-primary); }
.nc-boot-app__logo { width: 96px; height: 96px; border-radius: 22px; background: rgba(255,255,255,.18); display: flex; align-items: center; justify-content: center; overflow: hidden; }
.nc-boot-app__logo img { width: 96px; height: 96px; object-fit: contain; display: block; }
.nc-boot-app__name { font-size: calc(26px * var(--font-scale)); font-weight: 700; letter-spacing: .5px; }
.nc-boot-app__hint { font-size: calc(13px * var(--font-scale)); opacity: .9; display: inline-flex; align-items: center; gap: 8px; }
.nc-boot-app__skeleton { width: min(260px, 72vw); display: flex; flex-direction: column; gap: var(--space-2); margin-top: var(--space-2); }
.nc-boot-app__skeleton .nc-skeleton { background: rgba(255,255,255,.24); border-color: rgba(255,255,255,.28); }
.nc-boot-app__spin { width: 15px; height: 15px; border-radius: 50%; border: 2px solid rgba(255,255,255,.32); border-top-color: #fff; animation: nc-boot-app-spin .8s linear infinite; }
@keyframes nc-boot-app-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .nc-boot-app__spin { animation: none; } }
/* #1029：身份码页 logo 圆角 + 精简提示行 */
.nc-onboard__logo { border-radius: 18px; overflow: hidden; }
.nc-onboard__hint { margin: 0 0 var(--space-4); max-width: 340px; font-size: var(--font-sm); line-height: 1.6; color: var(--text-secondary); }</style>





