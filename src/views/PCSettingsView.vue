<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// PC · 设置（画布 #pc-settings，01 篇 S40 / §4.2 / §4.5）
//
// 画布口径：图标栏 64（设置选中）+ 左列表 230（--tabbar-bg，标题「设置」18-700 --brand-deep，
// 通用 / 消息通知 / 外观 / 关于 四行）+ 右详情（padding 30 --card-bg，标题 16-600，
// .cellgrp 里 = 深色模式开关 / 语言「简体中文 ›」/ 开机自启开关）。
//
// 与手机端同源（S40）：深色模式走 core/theme.ts 三态偏好，语言走 i18n，通知走浏览器权限，
// 关于/清除聊天记录各自跳真页。开机自启只在桌面外壳里出现——Web 上根本没有这个能力，
// 画布给的 .toggle.on 是外壳里的默认值，这里按真实平台决定显不显示，不摆假开关。
//
// 窗口按钮只在桌面外壳里出现（§4.5 第 6 条），Web 上整条不渲染。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { resolvePane } from '../composables/useLayout'
import { getThemePref, setThemePref, watchSystemTheme, type ThemePref } from '../core/theme'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'
import { FONT_SCALE_ORDER, type FontScale } from '../core/font-size'

const router = useRouter()
const route = useRoute()
const store = useAppStore()
const activePath = computed(() => {
  const p = route.path
  if (p === '/pc' || p === '/pc/') return '/messages'
  return p.startsWith('/pc/') ? p.slice(3) : p
})
const pane = computed(() => resolvePane(activePath.value, !!route.query.c))
function railActive(key: 'messages' | 'contacts' | 'circles' | 'me'): boolean {
  return pane.value.section === key
}
const { t, locale } = useI18n()

const logoSrc = (window as unknown as { __NC_LOGO__?: string }).__NC_LOGO__
  || import.meta.env.BASE_URL + 'nc-logo-vector.svg'

const isDesktopShell = (() => {
  const w = window as unknown as Record<string, unknown>
  return !!(w.__TAURI__ || w.__TAURI_INTERNALS__ || w.__ELECTRON__)
})()

function winAction(kind: 'min' | 'max' | 'close') {
  const w = window as unknown as Record<string, Record<string, any> | undefined>
  try {
    const cur = w.__TAURI__?.window?.getCurrentWindow?.()
    if (cur) {
      if (kind === 'min') cur.minimize()
      else if (kind === 'max') cur.toggleMaximize()
      else cur.close()
      return
    }
    const e = w.__ELECTRON__
    if (e) (kind === 'min' ? e.minimize : kind === 'max' ? e.maximize : e.close)?.()
  } catch { /* 外壳没给这个能力就什么也不做 */ }
}

type Section = 'general' | 'notify' | 'about'
const section = ref<Section>('general')

const SECTIONS: { key: Section; label: string }[] = [
  { key: 'general', label: '通用/外观' },
  { key: 'notify', label: '消息通知' },
  { key: 'about', label: '关于' }
]

const AUTOSTART_KEY = 'nochat-autostart'

const themePref = ref<ThemePref>(getThemePref())
const notifyOn = ref(typeof Notification !== 'undefined' && Notification.permission === 'granted')
const notifyBusy = ref(false)

const autostart = ref(false)
const toast = ref('')
let stopSystemWatch: (() => void) | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

const localeLabel = computed(() => (locale.value === 'en' ? 'English' : '简体中文'))
const fontScales = FONT_SCALE_ORDER
const fontScaleLabel = computed(() => t(`settings.font.level.${store.fontScale}`))
const sectionTitle = computed(() => SECTIONS.find(s => s.key === section.value)?.label || '通用')

const themeOptions: { value: ThemePref; label: string }[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' }
]

function flash(msg: string) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2800)
}

function syncNotifyState() {
  notifyOn.value = typeof Notification !== 'undefined' && Notification.permission === 'granted'
}

async function toggleNotify(e: Event) {
  const want = (e.target as HTMLInputElement).checked
  if (!want) {
    // 浏览器不允许网页自己撤销权限：只能告诉用户去哪儿关，开关回弹到真实状态
    syncNotifyState()
    flash('要关掉提醒，请到浏览器设置 → 通知里关掉 NoChat')
    return
  }
  if (typeof Notification === 'undefined') {
    syncNotifyState()
    flash('这个浏览器不支持消息提醒，换 Chrome / Edge 或手机浏览器试试')
    return
  }
  if (Notification.permission === 'denied') {
    syncNotifyState()
    flash('浏览器里已关闭提醒，请到浏览器设置 → 通知里打开 NoChat')
    return
  }
  if (Notification.permission === 'granted') { syncNotifyState(); return }
  notifyBusy.value = true
  try {
    const ok = await store.requestNotifyPermission()
    syncNotifyState()
    flash(ok ? '消息提醒已开启' : '没拿到提醒权限，可在浏览器设置里打开')
  } catch {
    syncNotifyState()
    flash('提醒权限申请失败，可在浏览器设置里手动打开')
  } finally { notifyBusy.value = false }
}

function chooseTheme(v: ThemePref) {
  themePref.value = v
  setThemePref(v)
  flash(v === 'system' ? '外观跟着系统走' : v === 'dark' ? '深色模式已开启' : '浅色模式已开启')
}

function chooseFontScale(v: FontScale) {
  store.setFontScale(v)
  flash('字体大小已调整')
}

function syncDarkState() {
  themePref.value = getThemePref()
}

const logoutOpen = ref(false)
const logoutBusy = ref(false)

async function doLogout() {
  if (logoutBusy.value) return
  logoutBusy.value = true
  try {
    await store.logoutAccount()
    logoutOpen.value = false
    router.replace({ path: '/add-device', query: { role: 'new' } })
  } catch {
    logoutBusy.value = false
    flash('退出账号失败，请稍后再试')
  }
}

function toggleAutostart(e: Event) {
  autostart.value = (e.target as HTMLInputElement).checked
  try { localStorage.setItem(AUTOSTART_KEY, autostart.value ? '1' : '0') } catch { /* 存不下也不影响本次 */ }
  flash(autostart.value ? '已设为开机自启' : '已取消开机自启')
}

onMounted(() => {
  syncNotifyState()
  syncDarkState()
  stopSystemWatch = watchSystemTheme()
  try { autostart.value = localStorage.getItem(AUTOSTART_KEY) === '1' } catch { autostart.value = false }
})

onUnmounted(() => {
  stopSystemWatch?.()
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
  <section class="pc">
    <div v-if="isDesktopShell" class="pc-win">
      <img class="pc-win__logo" :src="logoSrc" alt="" />
      <span class="pc-win__title">NoChat · 设置</span>
      <span class="pc-win__btns">
        <button class="pc-win__btn" aria-label="最小化" @click="winAction('min')">
          <NcIcon name="check" :size="14" />
        </button>
        <button class="pc-win__btn" aria-label="最大化" @click="winAction('max')">
          <NcIcon name="monitor" :size="13" />
        </button>
        <button class="pc-win__btn pc-win__btn--close" aria-label="关闭" @click="winAction('close')">
          <NcIcon name="x" :size="14" />
        </button>
      </span>
    </div>

    <div class="pc__body">
      <nav class="pc-rail" aria-label="主导航">
        <img class="pc-rail__logo" :src="logoSrc" alt="NoChat" />
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('messages') }"
          :aria-current="railActive('messages') ? 'page' : undefined" title="消息" aria-label="消息" @click="router.push('/messages')">
          <NcIcon name="message-square" :size="19" />
        </button>
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('contacts') }"
          :aria-current="railActive('contacts') ? 'page' : undefined" title="通讯录" aria-label="通讯录" @click="router.push('/contacts')">
          <NcIcon name="users" :size="19" />
        </button>
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('circles') }"
          :aria-current="railActive('circles') ? 'page' : undefined" title="发现" aria-label="发现" @click="router.push('/circle')">
          <NcIcon name="circle" :size="19" />
        </button>
        <button class="pc-rail__item" :class="{ 'pc-rail__item--on': railActive('me') }"
          :aria-current="railActive('me') ? 'page' : undefined" title="我" aria-label="我" @click="router.push('/me')">
          <NcIcon name="user" :size="19" />
        </button>
      </nav>

      <!-- 左列表 230 -->
      <aside class="pc-list">
        <div class="pc-list__title">我 · 设置</div>
        <button v-for="s in SECTIONS" :key="s.key" class="pc-cell" :class="{ 'pc-cell--on': section === s.key }" @click="section = s.key">
          <span class="pc-cell__label">{{ s.label }}</span>
        </button>
      </aside>

      <!-- 右详情 -->
      <main class="pc-detail">
        <div class="pc-detail__head">我 / {{ sectionTitle }}</div>

        <!-- 通用/外观：语言、字体、主题只在此处出现，不再拆成重复入口 -->
        <div v-if="section === 'general'" class="nc-cellgrp">
          <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
            <span class="nc-cell__label">语言</span>
            <span class="nc-cell__value">{{ localeLabel }}<NcIcon name="chevron-right" :size="14" /></span>
          </div>
          <div class="nc-cell">
            <span class="nc-cell__label">字体大小</span>
            <span class="nc-cell__value">{{ fontScaleLabel }}</span>
          </div>
          <div class="nc-theme-picker">
            <button v-for="f in fontScales" :key="f" class="nc-theme-picker__btn"
              :class="{ 'nc-theme-picker__btn--on': store.fontScale === f }"
              @click="chooseFontScale(f)">{{ t(`settings.font.level.${f}`) }}</button>
          </div>
          <div class="nc-cell">
            <span class="nc-cell__label">外观</span>
            <span class="nc-cell__value">浅色、深色，或跟着系统走</span>
          </div>
          <div class="nc-theme-picker">
            <button v-for="o in themeOptions" :key="o.value"
              class="nc-theme-picker__btn" :class="{ 'nc-theme-picker__btn--on': themePref === o.value }"
              @click="chooseTheme(o.value)">{{ o.label }}</button>
          </div>
          <!-- 开机自启：只有桌面外壳才有这个能力；Web 上整行不渲染，不摆假开关 -->
          <div v-if="isDesktopShell" class="nc-cell nc-cell--switch">
            <span class="nc-cell__label">开机自启</span>
            <label class="nc-switch" @click.stop>
              <input type="checkbox" :checked="autostart" @change="toggleAutostart" />
              <span class="nc-switch__track"></span>
            </label>
          </div>
        </div>

        <!-- 退出账号：放在默认「通用/外观」页底部，一进设置就能看到 -->
        <div v-if="section === 'general'" class="nc-cellgrp" style="margin-top: 16px">
          <div class="nc-cell" role="button" tabindex="0" @click="logoutOpen = true">
            <span class="nc-cell__label nc-cell__label--danger">退出账号</span>
            <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
          </div>
        </div>

        <!-- 消息通知 -->
        <div v-else-if="section === 'notify'" class="nc-cellgrp">
          <div class="nc-cell nc-cell--switch">
            <span class="nc-cell__label">消息通知</span>
            <label class="nc-switch" @click.stop>
              <input type="checkbox" :checked="notifyOn" :disabled="notifyBusy" @change="toggleNotify" />
              <span class="nc-switch__track"></span>
            </label>
          </div>
          <div class="nc-cell">
            <span class="nc-cell__label">提醒方式</span>
            <span class="nc-cell__value">系统通知</span>
          </div>
        </div>

        <!-- 关于 -->
        <template v-else>
          <div class="nc-cellgrp">
            <div class="nc-cell" role="button" tabindex="0" @click="router.push('/about')">
              <span class="nc-cell__label">关于 NoChat</span>
              <span class="nc-cell__value">v{{ VERSION }}</span>
              <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
            </div>
            <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/clear-data')">
              <span class="nc-cell__label">清除聊天记录</span>
              <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
            </div>
          </div>
        </template>
      </main>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>

    <div v-if="logoutOpen" class="nc-modal-scrim" @click.self="!logoutBusy && (logoutOpen = false)">
      <div class="nc-modal" role="dialog" aria-modal="true" aria-label="退出账号">
        <p class="nc-modal__text">退出后将清除本机当前账号数据（聊天记录、通讯录、本机身份），之后可用另一个号扫码登录。原账号请确认已在手机端保留。</p>
        <div class="nc-modal__actions">
          <button class="nc-btn nc-btn--ghost" :disabled="logoutBusy" @click="logoutOpen = false">取消</button>
          <button class="nc-btn nc-btn--danger" :disabled="logoutBusy" @click="doLogout">{{ logoutBusy ? '正在退出…' : '退出账号' }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pc-win {
  flex: 0 0 38px; height: 38px; display: flex; align-items: center; gap: 8px;
  padding: 0 10px; background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.pc-win__logo { width: 19px; height: 19px; border-radius: 8px; display: block; }
.pc-win__title { font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-win__btns { margin-left: auto; display: flex; align-items: center; color: var(--text-secondary); }
.pc-win__btn {
  width: 36px; height: 28px; display: flex; align-items: center; justify-content: center;
  border: 0; background: transparent; color: inherit; border-radius: 8px; cursor: pointer;
  transition: background .14s ease, color .14s ease;
}
.pc-win__btn:hover { background: var(--search-bg); color: var(--text); }
.pc-win__btn--close { color: var(--danger); }
.pc-win__btn--close:hover { background: var(--danger-soft); }

.pc { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface); overflow: hidden; }
.pc__body { flex: 1; min-height: 0; display: flex; }

.pc-rail {
  flex: 0 0 64px; display: flex; flex-direction: column; align-items: center;
  gap: 8px; padding: 12px 0;
  background: var(--topbar-bg); border-right: 1px solid var(--border);
}
.pc-rail__logo { width: 30px; height: 30px; border-radius: 8px; margin-bottom: 4px; display: block; }
.pc-rail__item {
  width: 42px; height: 38px; border: 0; border-radius: 12px; background: transparent;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-secondary); cursor: pointer; transition: background .14s ease, color .14s ease;
}
.pc-rail__item:hover { background: var(--search-bg); color: var(--text); }
.pc-rail__item--on { color: var(--primary); background: var(--primary-soft); }
.pc-rail__item--on:hover { color: var(--primary); background: var(--primary-soft); }

/* 左列表 230 */
.pc-list {
  flex: 0 0 300px; min-width: 0; display: flex; flex-direction: column;
  background: var(--tabbar-bg); border-right: 1px solid var(--border); overflow: hidden;
}
.pc-list__title { padding: 16px; font-size: calc(18px * var(--font-scale)); font-weight: 700; color: var(--primary-deep); }

.pc-cell {
  width: 100%; display: flex; align-items: center; gap: 12px;
  padding: 12px 15px; min-height: 50px;
  border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); font-size: calc(15px * var(--font-scale)); color: var(--text);
  font-family: inherit; text-align: left; cursor: pointer;
  transition: background .14s ease;
}
.pc-cell:hover { background: var(--surface-tint); }
.pc-cell--on { background: var(--primary-soft); }
.pc-cell--on:hover { background: var(--primary-soft); }
.pc-cell__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 右详情 */
.pc-detail { flex: 1; min-width: 0; overflow-y: auto; padding: 30px; background: var(--surface); }
.pc-detail__head { font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); margin-bottom: 18px; }
.pc-detail__note { margin: 0; font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary); line-height: 1.7; }
.pc-detail :deep(.nc-cellgrp) { background: var(--surface); }
/* §4.5 第 7 条：可点的行必须有悬停反馈 */
.pc-detail :deep(.nc-cell[role="button"]) { cursor: pointer; transition: background .14s ease; }
.pc-detail :deep(.nc-cell[role="button"]:hover) { background: var(--surface-tint); }
.pc-detail :deep(.nc-cell[role="button"]:focus-visible) { outline: 2px solid var(--primary); outline-offset: -2px; }

/* 响应式：≥900 两栏；760–899 列表收窄；<760 单栏 */
@media (max-width: 899px) {
  .pc-list { flex: 0 0 180px; }
  .pc-detail { padding: 20px; }
}
@media (max-width: 759px) {
  .pc-list { display: none; }
}

.nc-cell__label--danger { color: var(--danger); }
.nc-modal-scrim {
  position: fixed; inset: 0; z-index: 80; display: flex; align-items: center; justify-content: center;
  padding: 24px; background: rgba(15, 23, 42, .42);
}
.nc-modal {
  width: min(360px, 100%); padding: 20px; border-radius: 16px; background: var(--surface);
  box-shadow: 0 18px 48px rgba(15, 23, 42, .22);
}
.nc-modal__text { margin: 0 0 18px; font-size: var(--font-md); color: var(--text); line-height: 1.7; }
.nc-modal__actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
