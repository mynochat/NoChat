<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from './stores/app'
import { createIdentity } from './core/identity'
import { setRecoveryConfirmed, getProfile } from './core/db'
import { startInstallWatch, getInstallState, subscribeInstall, doInstall } from './core/install'
import { installUrl, isInstallScan } from './core/config'
import { shareSeed, canShareSeed } from './core/share-seed'
import { startVersionBeaconLoop } from './core/version-beacon'
import { applyTheme, watchSystemTheme } from './core/theme'
import { applyFontScale } from './core/font-size'
import { makeQr } from './core/qr'
import { deviceType } from './core/device'
import { useI18n } from './i18n/composables/useI18n'
import AddDeviceView from './views/AddDeviceView.vue'
import MessagesView from './views/MessagesView.vue'
import ContactsView from './views/ContactsView.vue'
import CircleView from './views/CircleView.vue'

const store = useAppStore()
const router = useRouter()
const route = useRoute()
const { t } = useI18n()
// 手机 = 身份唯一源头；tablet/desktop = 消费者（手机扫码添加设备）
const isPhone = deviceType() === 'phone'
// 首屏 logo 用 128px UI 专用缩略图（27KB），不再加载 512px 安装原图（175KB）——
// 老板反馈问题1/2：扫码打开/加到桌面后 logo 要加载很久才出来。
// manifest 安装图标仍用 nc-round-v5.png 原图，不影响 UI 首屏。
const logoSrc = (window as any).__NC_LOGO__ || (import.meta.env.BASE_URL + 'nc-round-ui.png')
const myAvatar = ref('')

const booting = ref(true)
const creating = ref(false)
const phrase = ref('')
const confirmed = ref(false)
const showPhrase = ref(false)
const copied = ref(false)
const error = ref('')
// 身份码页的教程默认折叠：12 词教程不再整屏铺开（方案 §1.2 A2）
const tutorialOpen = ref(false)

// 本机开了刷脸时的冷启动门禁；授权回来后直接放行，不再重复问脸
const unlocked = ref(false)
const faceBusy = ref(false)
const faceError = ref('')
// 直连收到文件时的全局轻提示
const globalToast = ref('')
function showGlobalToast(msg: string) {
  globalToast.value = msg
  setTimeout(() => { if (globalToast.value === msg) globalToast.value = '' }, 3500)
}

const phraseWords = computed(() => (phrase.value ? phrase.value.split(/\s+/).filter(Boolean) : []))

// 扫码进来的人还没装过：首启欢迎页要解释为什么要先建身份
const hasInvite = computed(() => !!route.query.c)

// 欢迎页的「装到桌面」按钮：走真实 PWA 安装提示；不支持的浏览器给手动指引
const canInstall = ref(getInstallState().prompt !== null)
const isInstalled = ref(getInstallState().installed)
const installBusy = ref(false)
const showInstallHelp = ref(false)
const installQr = ref('')
// 手机扫 PC 欢迎页的「安装二维码」进来（URL 带 install=1）：
// 无论本机是否残留上次测试的身份，都强制先看到「安装引导」，
// 而不是被旧身份带进刷脸页/消息页——老板 2026-12-10 判例：
// 「手机扫码打开，应该是安装的引导」。
// setup 同步读取初始 URL（router 的 redirect 是异步的，读得到标记）。
const forceInstallGuide = ref(isInstallScan(window.location.href))
function clearInstallGuide() { forceInstallGuide.value = false }
let unsubInstall: (() => void) | null = null
let stopBeacon: (() => void) | null = null
let stopThemeWatch: (() => void) | null = null

// 欢迎页「扫码装到手机/平板」二维码：跟随当前站点，扫开即同一欢迎页。
// 颜色统一走 core/qr.ts（暗色下也保持深色前景 + 白底）。
makeQr(installUrl() + '?install=1', { width: 220, margin: 1 })
  .then(u => { installQr.value = u }).catch(() => { /* 生成失败就不显示 */ })

// 老用户即种子：把整个 NoChat 当文件分享给身边的人，面对面可传、不依赖公网
const shareSeedAvailable = ref(canShareSeed())
async function shareNoChat() {
  const r = await shareSeed()
  showGlobalToast(r.message)
}
async function installApp() {
  if (installBusy.value) return
  installBusy.value = true
  const outcome = await doInstall()
  installBusy.value = false
  if (outcome === 'none') showInstallHelp.value = true // 浏览器不弹安装提示→给手动步骤
}
function syncInstall() {
  const s = getInstallState()
  canInstall.value = s.prompt !== null
  isInstalled.value = s.installed
}

const tutorial = [
  { title: '关于身份码', body: '这 12 个词是你的 NoChat 身份凭证。更换设备或重装应用时，用它恢复身份。' },
  { title: '保存方式', body: '请抄写在纸上，或离线保存在本机相册。请勿仅凭记忆，也不要复制后不保存就关闭页面。' },
  { title: '遗失后果', body: '身份码遗失后，该身份的通讯录将无法恢复，任何人都无法代为找回。' },
  { title: '更换设备', body: '在新设备选择「添加这台设备」，扫描旧设备显示的二维码；旧设备不在身边时，选择「输入身份码」并填入这 12 个词。身份与通讯录将自动恢复，聊天记录不会转移。' },
  { title: '安全须知', body: '请勿将身份码告知他人、发送至群聊或上传至网盘。' }
]

// label 存 i18n key（问题5：切英文后底部导航不能再是中文）
const tabs = [
  { path: '/messages', label: 'nav.messages', icon: 'chat' },
  { path: '/contacts', label: 'nav.contacts', icon: 'contacts' },
  { path: '/circle', label: 'nav.circle', icon: 'circle' },
  { path: '/me', label: 'nav.me', icon: 'me' }
] as const

// PC 三栏：中栏按“频道”常驻，右栏跟随路由渲染详情
const section = computed(() => {
  const p = route.path
  if (p.startsWith('/contacts') || p === '/requests') return 'contacts'
  if (p.startsWith('/circle')) return 'circles'
  if (p === '/me' || p.startsWith('/profile') || p === '/add-friend' || p === '/invite' || p === '/devices' || p === '/add-device') return 'me'
  return 'messages'
})
const isListRoute = computed(() => route.path === '/messages' || (route.path === '/contacts' && !route.query.c) || route.path === '/circle')
const detailProps = computed<Record<string, unknown>>(() =>
  route.path === '/contacts' && route.query.c ? { pane: 'detail' } : {}
)
const detailCentered = computed(() => section.value === 'me'
  || route.path === '/add-friend' || route.path === '/invite' || route.path === '/requests')
function tabActive(path: string) {
  return section.value === (path === '/contacts' ? 'contacts' : path === '/circle' ? 'circles' : path === '/me' ? 'me' : 'messages')
}

// 恢复/添加设备这些页面在没有身份时也要能独立渲染，不能被欢迎页盖住
const showRecovery = computed(() => route.path.startsWith('/recovery') || route.path.startsWith('/add-device'))
// 手机扫「添加设备」码进来的批准页，即使本机还没身份也要能显示提示
const showGrant = computed(() => route.path.startsWith('/add-device') && !!route.query.s)
// 全屏独立壳（02 篇 §3.2 形态 B）：锁屏 / 唤醒 / 退出 / 通话，不套主壳、不带侧栏与 TabBar。
// 锁屏路由必须能在没有身份的冷启动下直接渲染，否则守卫跳过来会撞成白屏。
const bareShell = computed(() => (route.meta as Record<string, unknown>).shell === 'B' || (route.meta as Record<string, unknown>).fullscreen === true)
// 刷脸门禁：假功能，已按老板要求彻底关闭（手机本就在用户手中，无需刷脸）。
// 保留 doUnlock 等函数仅为兼容历史数据，永不进入该门禁。
const showFaceGate = computed(() => false)
// 主界面需要：有身份 + 已确认身份码（或恢复流程已走完）
const inMain = computed(() => !!store.myPub && (store.recoveryConfirmed || showRecovery.value))
const needConfirm = computed(() => !!store.myPub && !store.recoveryConfirmed && !showRecovery.value)

async function start() {
  // 铁律：手机是身份唯一源头。PC/平板无身份时绝不能创建身份，
  // 必须进「手机扫码连接」页（新设备出码 → 手机扫码批准），否则就会出现
  // "PC 装完 PWA 一打开就让其抄 12 个词"的错误逻辑（老板 2026-12-10 判例）。
  if (!isPhone) {
    router.push('/add-device')
    return
  }
  if (creating.value) return
  creating.value = true
  error.value = ''
  try {
    const { phrase: p } = await createIdentity()
    phrase.value = p
    sessionStorage.setItem('nochat_pending_phrase', p) // 刷新后仍能显示，确认后清除
    showPhrase.value = true
    await store.init()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '启动失败，请重试'
  } finally {
    creating.value = false
  }
}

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
  const invite = new URLSearchParams(location.hash.split('?')[1] || '').get('c')
  router.replace(invite ? `/invite?c=${encodeURIComponent(invite)}` : '/messages')
}

function goTab(path: string) { router.push(path) }

async function doUnlock() {
  if (faceBusy.value) return
  // 本机没有平台验证器就直接说清楚，别去调 WebAuthn——
  // 否则浏览器会弹「用手机摄像头刷脸」，而手机上没有这个凭证，必然卡死。
  if (!store.faceAvailable) {
    faceError.value = '这台设备没有可用的刷脸，请用下面的「身份码进入」。'
    return
  }
  faceBusy.value = true
  faceError.value = ''
  try {
    const ok = await store.unlockFace()
    if (ok) unlocked.value = true
    else faceError.value = '没认出来，再试一次；实在不行用下面的「身份码进入」。'
  } catch {
    faceError.value = '没认出来，再试一次；实在不行用下面的「身份码进入」。'
  } finally {
    faceBusy.value = false
  }
}

watch(() => store.deviceRemoved, (removed) => {
  // 被移出不再锁全屏，只在顶部给一条提示条（方案 §3.4.4 / U2-8）
  if (!removed) unlocked.value = true
})

// 锁上就立刻离开当前页：视图里调 store.lockNow() / logout() 时不一定自己带跳转。
watch(() => store.locked, (v) => {
  if (!v) return
  if (route.name === 'lock' || route.name === 'unlock' || route.name === 'logout') return
  router.replace('/lock')
})

onMounted(async () => {
  document.addEventListener('keydown', onRoleButtonKey)
  applyTheme()
  applyFontScale()
  stopThemeWatch = watchSystemTheme()
  startInstallWatch()
  syncInstall()
  unsubInstall = subscribeInstall(syncInstall)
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
    await store.init()
    // init 可能从历史数据恢复 locked，这里无条件复位，任何情况下都不进锁屏。
    if (store.locked) await store.markUnlocked()
    if (store.myPub) {
      try { myAvatar.value = (await getProfile(store.myPub))?.avatar || '' } catch { /* 还没资料 */ }
    }
    if (store.myPub && !store.recoveryConfirmed) {
      phrase.value = sessionStorage.getItem('nochat_pending_phrase') || ''
      showPhrase.value = true
    }
    if (store.myPub && !store.deviceRemoved) {
      store.startListening()
      await store.announceDevice().catch(() => { /* 中继还没连上，不影响本机使用 */ })
      // 我是活着的种子：定期广播版本，让离线种子/老版本能从用户网发现我有新版
      stopBeacon = startVersionBeaconLoop(() => installUrl())
    }
  } finally {
    booting.value = false
  }
})
onUnmounted(() => { unsubInstall?.(); stopBeacon?.(); stopThemeWatch?.(); document.removeEventListener('keydown', onRoleButtonKey) })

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
  <div v-if="booting" class="nc-loading">正在打开…</div>

  <!-- 刷脸门禁已移除：手机本机无需刷脸解锁 -->

  <!-- 全屏独立壳（形态 B）：锁屏 / 唤醒 / 退出 / 通话。不套主壳，没有侧栏和 TabBar -->
  <router-view v-else-if="bareShell" v-slot="{ Component }">
    <component :is="Component" />
  </router-view>

  <!-- 首次启动引导：欢迎页六分支（未安装×手机/PC/平板 + 已安装×三端） -->
  <!-- 手机扫安装码(install=1)：无视本机残留旧身份，强制落到安装引导 -->
  <div v-else-if="(!store.myPub || forceInstallGuide) && !showRecovery && !showGrant" class="nc-onboard">
    <div class="nc-onboard__grid"></div>

    <div class="nc-welcome" :class="isPhone ? 'nc-welcome--phone' : 'nc-welcome--wide'">
      <span class="nc-welcome__chip">手机 · 电脑 · 平板</span>
      <img class="nc-onboard__logo" :src="logoSrc" alt="NoChat" />

      <!-- 已安装：三端一律只有「打开 NoChat」（扫码进来的强制引导场景除外） -->
      <template v-if="isInstalled && !forceInstallGuide">
        <h1 class="nc-welcome__brand">NoChat</h1>
        <button class="nc-welcome__open" @click="start">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
          打开 NoChat
        </button>
      </template>

      <!-- 未安装 · 手机：只有安装引导，无二维码、无创建身份入口 -->
      <template v-else-if="isPhone">
        <template v-if="isInstalled">
          <h1 class="nc-welcome__brand">NoChat</h1>
          <button class="nc-welcome__open" @click="clearInstallGuide(); start()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
            打开 NoChat
          </button>
        </template>
        <template v-else>
        <div class="nc-welcome__title">把 NoChat 装到手机桌面</div>
        <div class="nc-welcome__sub">手机是唯一能创建身份的设备</div>
        <button class="nc-welcome__install" :disabled="installBusy" @click="installApp">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5M4 21h16"/></svg>
          {{ installBusy ? '正在安装…' : '安装到桌面' }}
        </button>
        <p class="nc-welcome__guide">手机相机或浏览器 → 扫一扫 → 打开链接 → 添加到桌面（添加到主屏幕）</p>
        <p v-if="showInstallHelp" class="nc-welcome__tip">用浏览器菜单里的「添加到主屏幕」即可安装；iPhone 请用 Safari 的点分享 → 添加到主屏幕。</p>
        <ol class="nc-welcome__steps">
          <li>① 安装 NoChat 到手机桌面</li>
          <li>② 打开 NoChat 创建身份</li>
          <li>③ 保存或输入身份码</li>
          <li>④ 开始使用</li>
        </ol>
        </template>
      </template>

      <!-- 未安装 · PC / 平板：二维码 + 安装引导，强调只能用手机扫 -->
      <template v-else>
        <div class="nc-welcome__title">手机扫一扫</div>
        <div class="nc-welcome__sub">手机是唯一能创建身份的设备</div>
        <div class="nc-welcome__scan">
          <img v-if="installQr" :src="installQr" alt="安装二维码" />
          <div class="nc-welcome__scan-tip"><strong>只能用手机扫</strong><span>PC / 平板不能创建身份，请用手机扫码安装</span></div>
        </div>
        <button class="nc-welcome__install" :disabled="installBusy" @click="installApp">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5M4 21h16"/></svg>
          {{ installBusy ? '正在安装…' : '安装到桌面' }}
        </button>
        <p class="nc-welcome__guide">手机相机或浏览器 → 扫一扫 → 打开链接 → 添加到桌面（添加到主屏幕）</p>
        <ol class="nc-welcome__steps">
          <li>① 安装 NoChat 到手机桌面</li>
          <li>② 打开 NoChat 创建身份</li>
          <li>③ 保存或输入身份码</li>
          <li>④ 开始使用</li>
        </ol>
      </template>

      <p v-if="store.identityError" class="nc-warning-line nc-warn">{{ store.identityError }}</p>
      <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
    </div>
  </div>

  <!-- 强制展示 12 词身份码（生成这一刻唯一一次） -->
  <div v-else-if="!forceInstallGuide && !showRecovery && !showGrant && (showPhrase || needConfirm)" class="nc-onboard">
    <div class="nc-onboard__grid"></div>

    <aside class="nc-onboard__aside">
      <h1 class="nc-onboard__aside-title">这 12 个词，<br/><em>就是你的身份。</em></h1>
      <p class="nc-onboard__aside-desc">
        它就是你的身份。换手机、加设备，全靠它。
        它只出现这一次——抄在纸上、收好，就是给自己留了一条回去的路。
      </p>
      <ul class="nc-onboard__aside-points">
        <li>只展示这一次，之后不再显示</li>
        <li>别发给任何人，也别发到任何群聊</li>
        <li>丢了它，这个号上的通讯录就再也找不回来</li>
      </ul>
    </aside>

    <div class="nc-onboard__stage">
      <img class="nc-onboard__logo nc-onboard__logo--sm" :src="logoSrc" alt="NoChat" />
      <div class="nc-onboard__brand nc-u-title-lg">抄好这 12 个词</div>
      <div class="nc-onboard__slogan">它就是你的身份。换手机、加设备，全靠它。</div>
      <div class="nc-onboard__card">
        <div class="nc-phrase">
          <div v-for="(w, i) in phraseWords" :key="i" class="nc-phrase__word">
            <span class="nc-phrase__no">{{ String(i + 1).padStart(2, '0') }}</span><span>{{ w }}</span>
          </div>
        </div>
        <button class="nc-btn nc-btn--secondary nc-btn--block" @click="copyPhrase">
          {{ copied ? '已复制！现在就抄到纸上' : '复制身份码' }}
        </button>
        <p class="nc-warning-copy">光复制不算收好：抄到纸上或离线存好，别只留在剪贴板里。</p>
        <label class="nc-check nc-check--strong">
          <input type="checkbox" v-model="confirmed" /> 我已抄好并离线收好
        </label>
        <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="!confirmed" @click="enterMain">
          收好了，开始用
        </button>

        <!-- 教程默认收起，不再整屏铺（方案 §1.2 A2） -->
        <div class="nc-fold">
          <button class="nc-fold__head" :class="{ 'nc-fold__head--open': tutorialOpen }" @click="tutorialOpen = !tutorialOpen">
            <span>身份码使用教程</span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div v-if="tutorialOpen" class="nc-fold__body">
            <section v-for="(s, i) in tutorial" :key="i" class="nc-tutorial__section">
              <h3>{{ i + 1 }}. {{ s.title }}</h3>
              <p>{{ s.body }}</p>
            </section>
          </div>
        </div>

        <!-- §6.3 逐字：身份码页底部 -->
        <p class="nc-dev-foot nc-u-mt-4">
          这 12 个词仅显示一次。遗失后，该身份的通讯录将无法恢复，任何人都无法代为找回。
        </p>

        <p v-if="store.identityError" class="nc-warning-line nc-warn">{{ store.identityError }}</p>
        <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
      </div>
      <div class="nc-onboard__manifesto">
        <div class="nc-onboard__manifesto-title">关于 NoChat</div>
        <p>NoChat 没有中心，也不依附任何机构。它运行在每台使用它的设备上，由使用者共同维护，任何人无法将其关闭或接管他人的关系。</p>
        <p>消息在离开发送设备前即完成加密，传输过程中始终为密文。完整代码公开于 github.com/mynochat/NoChat，可供查阅。</p>
      </div>
    </div>
  </div>

  <!-- 主界面：≥1024px 三栏，手机单栏 -->
  <div v-else class="nc-shell">
    <!-- 被移出：只给一条顶部提示条，不再全屏锁（方案 §3.4.4） -->
    <div v-if="store.deviceRemoved" class="nc-banner">
      <div class="nc-banner__body">
        这台设备已被移出。它不会再收到新消息，也不会再同步通讯录——但上面的旧消息还在。
      </div>
      <button class="nc-btn nc-btn--sm nc-btn--ghost" @click="router.push('/add-device')">重新添加</button>
    </div>

    <!-- 左栏：导航聚拢在顶部 -->
    <nav class="nc-nav-rail">
      <div class="nc-nav-rail__brand">
        <img class="nc-nav-rail__logo" :src="logoSrc" alt="NoChat" />
        <span>NoChat</span>
      </div>
      <div class="nc-nav-rail__me" @click="goTab('/me')">
        <span class="nc-avatar">
          <img v-if="myAvatar" :src="myAvatar" :alt="t('me.avatar')" />
          <template v-else>{{ t('nav.me') }}</template>
        </span>
        <span class="nc-nav-rail__me-name">{{ t('me.myProfile') }}</span>
      </div>
      <div class="nc-nav-rail__group">
        <button v-for="tab in tabs" :key="tab.path" class="nc-tab"
          :class="{ 'nc-tab--active': tabActive(tab.path) }" @click="goTab(tab.path)">
          <svg v-if="tab.icon === 'chat'" class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
          <svg v-else-if="tab.icon === 'contacts'" class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3 3 0 0 1 0 5.6M18 14c1.8.9 3 2.7 3 4.8"/></svg>
          <svg v-else-if="tab.icon === 'circle'" class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/></svg>
          <svg v-else class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c0-4 3.4-7 7.5-7s7.5 3 7.5 7"/></svg>
          <span>{{ t(tab.label) }}</span>
        </button>
      </div>
      <div class="nc-nav-rail__foot">{{ t('nav.tagline') }}</div>
    </nav>

    <!-- 中栏：会话 / 通讯录 / 设置导航（手机隐藏） -->
    <div class="nc-shell__list">
      <MessagesView v-if="section === 'messages'" />
      <ContactsView v-else-if="section === 'contacts'" />
      <CircleView v-else-if="section === 'circles'" />
      <div v-else class="nc-page nc-page--list nc-pane-settings">
        <header class="nc-header"><span class="nc-header__title">{{ t('nav.me') }}</span></header>
        <div class="nc-page__body">
          <ul class="nc-list">
            <li class="nc-list-item" @click="goTab('/me')">
              <div class="nc-list-item__body">
                <div class="nc-list-item__title">我的资料</div>
                <div class="nc-list-item__desc">昵称、头像、签名</div>
              </div>
            </li>
            <li class="nc-list-item" @click="goTab('/profile/edit')">
              <div class="nc-list-item__body">
                <div class="nc-list-item__title">编辑资料</div>
                <div class="nc-list-item__desc">让大家更认识你</div>
              </div>
            </li>
            <li class="nc-list-item" @click="goTab('/add-friend')">
              <div class="nc-list-item__body">
                <div class="nc-list-item__title">加好友</div>
                <div class="nc-list-item__desc">分享我的码，或请求加别人</div>
              </div>
            </li>
            <li class="nc-list-item" @click="goTab('/messages')">
              <div class="nc-list-item__body">
                <div class="nc-list-item__title">回到消息</div>
              </div>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <!-- 右栏：详情 / 聊天（手机整页） -->
    <div class="nc-shell__detail"
      :class="{ 'nc-shell__detail--center': detailCentered, 'nc-shell__detail--list': isListRoute }">
      <router-view v-slot="{ Component }">
        <component :is="Component" v-bind="detailProps" />
      </router-view>
      <div class="nc-detail-placeholder">
        <div class="nc-empty__icon">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
        </div>
        <div class="nc-empty__title">选择会话</div>
        <p class="nc-empty__desc">仅显示你添加的联系人的消息。</p>
      </div>
    </div>

    <!-- 手机底部 TabBar -->
    <nav class="nc-tabbar nc-tabbar--desktop">
      <button v-for="tab in tabs" :key="tab.path" class="nc-tab"
        :class="{ 'nc-tab--active': tabActive(tab.path) }" @click="goTab(tab.path)">
        <svg v-if="tab.icon === 'chat'" class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
        <svg v-else-if="tab.icon === 'contacts'" class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3 3 0 0 1 0 5.6M18 14c1.8.9 3 2.7 3 4.8"/></svg>
        <svg v-else class="nc-tab__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c0-4 3.4-7 7.5-7s7.5 3 7.5 7"/></svg>
        <span>{{ t(tab.label) }}</span>
      </button>
    </nav>
  </div>

  <div v-if="globalToast" class="nc-toast">{{ globalToast }}</div>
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
.nc-onboard__login-title { font-size: 18px; font-weight: 700; margin-bottom: 4px; }
.nc-onboard__login-tip { font-size: 13px; opacity: .72; margin: 0 0 8px; }

/* ===== 欢迎页六分支（未安装/已安装 × 手机/PC/平板）===== */
.nc-welcome {
  width: 100%; max-width: 520px; margin: 0 auto;
  display: flex; flex-direction: column; align-items: center; text-align: center;
}
.nc-welcome__chip {
  display: inline-block; padding: 6px 14px; margin-bottom: 26px;
  border: 1px solid var(--brand-line); border-radius: 999px;
  background: var(--primary-soft); color: var(--primary-deep); font-size: var(--font-sm);
}
.nc-welcome .nc-onboard__logo { width: 92px; height: 92px; border-radius: 21px; }
.nc-welcome__brand { margin: 18px 0 30px; font-size: 30px; font-weight: 700; color: var(--text); }
.nc-welcome__title { margin-top: 20px; font-size: 24px; font-weight: 700; color: var(--text); }
.nc-welcome__sub { margin-top: 8px; font-size: var(--font-sm); color: var(--text-secondary); }
.nc-welcome__install {
  width: 100%; margin-top: 26px; display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 15px; border: none; border-radius: var(--radius-md);
  background: var(--primary); color: var(--on-primary); font-size: var(--font-md);
  font-weight: 600; cursor: pointer; font-family: inherit;
}
.nc-welcome__install svg { width: 19px; height: 19px; }
.nc-welcome__install:disabled { opacity: .6; cursor: default; }
.nc-welcome__main {
  width: 100%; margin-top: 26px; display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 15px; border: none; border-radius: var(--radius-md);
  background: var(--primary); color: var(--on-primary); font-size: var(--font-md);
  font-weight: 600; cursor: pointer; font-family: inherit;
}
.nc-welcome__main svg { width: 19px; height: 19px; }
.nc-welcome__open {
  width: 100%; display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 16px; border: none; border-radius: var(--radius-md);
  background: var(--primary); color: var(--on-primary); font-size: var(--font-md);
  font-weight: 700; cursor: pointer; font-family: inherit;
}
.nc-welcome__open svg { width: 20px; height: 20px; }
.nc-welcome__guide { margin: 14px 0 0; font-size: var(--font-sm); color: var(--text-secondary); line-height: 1.7; }
.nc-welcome__tip { margin: 10px 0 0; font-size: var(--font-sm); color: var(--text-secondary); line-height: 1.7; }
.nc-welcome__steps { margin: 24px 0 0; padding: 18px 20px; list-style: none; text-align: left;
  border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-tint); }
.nc-welcome__steps li { padding: 8px 0; font-size: var(--font-sm); color: var(--text); }
.nc-welcome__steps li + li { border-top: 1px solid var(--border); }
.nc-welcome__scan { margin-top: 24px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.nc-welcome__scan img { width: 200px; height: 200px; background: #fff; border-radius: var(--radius-md); }
.nc-welcome__scan-tip { display: flex; flex-direction: column; gap: 4px; }
.nc-welcome__scan-tip strong { font-size: var(--font-md); color: var(--text); }
.nc-welcome__scan-tip span { font-size: var(--font-sm); color: var(--text-secondary); }
</style>
