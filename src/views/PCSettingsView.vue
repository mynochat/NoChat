<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// PC · 设置（画布 #pc-settings，01 篇 S40 / §4.2 / §4.5）
//
// 画布口径：图标栏 62（设置选中）+ 左列表 230（--tabbar-bg，标题「设置」18-700 --brand-deep，
// 通用 / 消息通知 / 外观 / 关于 四行）+ 右详情（padding 30 --card-bg，标题 16-600，
// .cellgrp 里 = 深色模式开关 / 语言「简体中文 ›」/ 开机自启开关）。
//
// 与手机端同源（S40）：深色模式走 core/theme.ts 三态偏好，语言走 i18n，通知走浏览器权限，
// 关于/清除聊天记录各自跳真页。开机自启只在桌面外壳里出现——Web 上根本没有这个能力，
// 画布给的 .toggle.on 是外壳里的默认值，这里按真实平台决定显不显示，不摆假开关。
//
// 窗口按钮只在桌面外壳里出现（§4.5 第 6 条），Web 上整条不渲染。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getThemePref, setThemePref, watchSystemTheme, type ThemePref } from '../core/theme'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { locale } = useI18n()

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

type Section = 'general' | 'notify' | 'appearance' | 'about'
const section = ref<Section>('general')

const SECTIONS: { key: Section; label: string }[] = [
  { key: 'general', label: '通用' },
  { key: 'notify', label: '消息通知' },
  { key: 'appearance', label: '外观' },
  { key: 'about', label: '关于' }
]

const AUTOSTART_KEY = 'nochat-autostart'

const themePref = ref<ThemePref>(getThemePref())
const dark = ref(getThemePref() === 'dark')
const notifyOn = ref(typeof Notification !== 'undefined' && Notification.permission === 'granted')
const notifyBusy = ref(false)

const pushDiag = computed(() => store.pushDiag)
const pushNodeDraft = ref('')
const pushNodeSaving = ref(false)
const pushTestBusy = ref(false)

const pushPermissionText = computed(() => {
  const p = pushDiag.value?.permission
  if (p === 'granted') return '已允许'
  if (p === 'denied') return '已拒绝'
  if (p === 'default') return '未申请'
  return '不支持'
})
const pushReadyText = (v?: boolean) => (v ? '正常' : '未就绪')
const pushLastTestText = computed(() => {
  const lt = store.pushLastTest || pushDiag.value?.lastTest
  if (!lt) return '尚未测试'
  return lt.ok ? '成功' : store.pushReasonText(lt.reason)
})

async function loadPushPanel() {
  const [, nodes] = await Promise.all([store.pushDiagnostics(), store.getPushNodes()])
  pushNodeDraft.value = nodes.join('\n')
}

async function toggleOfflinePush(e: Event) {
  const want = (e.target as HTMLInputElement).checked
  if (!want) {
    await store.unsubscribePush()
    flash('已关闭离线提醒')
    return
  }
  const r = await store.subscribePush()
  flash(r.ok ? '离线提醒已开启' : store.pushReasonText(r.reason))
  await loadPushPanel()
}

async function savePushNodes() {
  const nodes = store.parsePushNodes(pushNodeDraft.value)
  if (!nodes.length) { flash('请至少填写一位推送节点公钥'); return }
  pushNodeSaving.value = true
  try {
    await store.setPushNodes(nodes)
    flash('推送节点已保存并重新订阅')
    await loadPushPanel()
  } finally { pushNodeSaving.value = false }
}

async function runPushTest() {
  pushTestBusy.value = true
  try {
    const r = await store.testPushDetailed()
    flash(r.ok ? '测试推送已送达' : store.pushReasonText(r.reason))
    await store.pushDiagnostics()
  } finally { pushTestBusy.value = false }
}
const autostart = ref(false)
const toast = ref('')
let stopSystemWatch: (() => void) | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null

const localeLabel = computed(() => (locale.value === 'en' ? 'English' : '简体中文'))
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

/** 二态开关映射到三态偏好：关 = 浅色（跟随系统会让「关」看起来像开着） */
function toggleDark(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  dark.value = on
  themePref.value = on ? 'dark' : 'light'
  setThemePref(on ? 'dark' : 'light')
  flash(on ? '深色模式已开启' : '深色模式已关闭')
}

function chooseTheme(v: ThemePref) {
  themePref.value = v
  setThemePref(v)
  syncDarkState()
  flash(v === 'system' ? '外观跟着系统走' : v === 'dark' ? '深色模式已开启' : '浅色模式已开启')
}

// 开关显示的是「实际是不是深色」，所以跟随系统时也要跟着系统变
function syncDarkState() {
  const pref = getThemePref()
  themePref.value = pref
  const prefersDark = typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches
  dark.value = pref === 'dark' || (pref === 'system' && prefersDark)
}

function toggleAutostart(e: Event) {
  autostart.value = (e.target as HTMLInputElement).checked
  try { localStorage.setItem(AUTOSTART_KEY, autostart.value ? '1' : '0') } catch { /* 存不下也不影响本次 */ }
  flash(autostart.value ? '已设为开机自启' : '已取消开机自启')
}

onMounted(() => {
  syncNotifyState()
  syncDarkState()
  void loadPushPanel()
  stopSystemWatch = watchSystemTheme()
  if (typeof matchMedia !== 'undefined') {
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', syncDarkState)
  }
  try { autostart.value = localStorage.getItem(AUTOSTART_KEY) === '1' } catch { autostart.value = false }
})

onUnmounted(() => {
  stopSystemWatch?.()
  if (typeof matchMedia !== 'undefined') {
    matchMedia('(prefers-color-scheme: dark)').removeEventListener?.('change', syncDarkState)
  }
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
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14" /></svg>
        </button>
        <button class="pc-win__btn" aria-label="最大化" @click="winAction('max')">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 5V4" /></svg>
        </button>
        <button class="pc-win__btn pc-win__btn--close" aria-label="关闭" @click="winAction('close')">
          <NcIcon name="x" :size="14" />
        </button>
      </span>
    </div>

    <div class="pc__body">
      <nav class="pc-rail" aria-label="主导航">
        <img class="pc-rail__logo" :src="logoSrc" alt="NoChat" />
        <button class="pc-rail__item" title="消息" @click="router.push('/pc')">
          <NcIcon name="message-square" :size="19" />
        </button>
        <button class="pc-rail__item" title="通讯录" @click="router.push('/pc/contacts')">
          <NcIcon name="users" :size="19" />
        </button>
        <button class="pc-rail__item" title="圈子" @click="router.push('/pc/circle')">
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" /></svg>
        </button>
        <button class="pc-rail__item pc-rail__item--on" title="设置" aria-current="page">
          <NcIcon name="settings" :size="19" />
        </button>
      </nav>

      <!-- 左列表 230 -->
      <aside class="pc-list">
        <div class="pc-list__title">设置</div>
        <button v-for="s in SECTIONS" :key="s.key" class="pc-cell" :class="{ 'pc-cell--on': section === s.key }" @click="section = s.key">
          <span class="pc-cell__label">{{ s.label }}</span>
        </button>
      </aside>

      <!-- 右详情 -->
      <main class="pc-detail">
        <div class="pc-detail__head">{{ sectionTitle }}</div>

        <!-- 通用：画布 #pc-settings 原文三行 -->
        <div v-if="section === 'general'" class="nc-cellgrp">
          <div class="nc-cell nc-cell--switch">
            <span class="nc-cell__label">深色模式</span>
            <label class="nc-switch" @click.stop>
              <input type="checkbox" :checked="dark" @change="toggleDark" />
              <span class="nc-switch__track"></span>
            </label>
          </div>
          <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
            <span class="nc-cell__label">语言</span>
            <span class="nc-cell__value">{{ localeLabel }}<NcIcon name="chevron-right" :size="14" /></span>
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
          <div class="nc-cell nc-cell--switch">
            <span class="nc-cell__label">开启离线提醒</span>
            <label class="nc-switch" @click.stop>
              <input type="checkbox" :checked="store.pushEnabled" :disabled="pushNodeSaving" @change="toggleOfflinePush" />
              <span class="nc-switch__track"></span>
            </label>
          </div>
          <p class="pc-push-note">至少需要一位好友，或你自己的其他设备运行推送节点。NoChat 没有中心网关，也不会把消息内容交给提醒服务。</p>
          <div class="nc-push-diag">
            <div class="nc-push-diag__row"><span>通知权限</span><b>{{ pushPermissionText }}</b></div>
            <div class="nc-push-diag__row"><span>Service Worker</span><b>{{ pushReadyText(pushDiag?.swRegistered) }}</b></div>
            <div class="nc-push-diag__row"><span>浏览器订阅</span><b>{{ pushReadyText(pushDiag?.browserSubscribed) }}</b></div>
            <div class="nc-push-diag__row"><span>本地授权有效性</span><b>{{ pushReadyText(pushDiag?.localSubscriptionValid) }}</b></div>
            <div class="nc-push-diag__row"><span>中继数量</span><b>{{ pushDiag?.relayCount ?? 0 }}</b></div>
            <div class="nc-push-diag__row"><span>服务节点数量</span><b>{{ pushDiag?.nodeCount ?? 0 }}</b></div>
            <div class="nc-push-diag__row"><span>首选节点</span><b class="nc-push-diag__mono">{{ pushDiag?.primaryNode || '未设置' }}</b></div>
            <div class="nc-push-diag__row"><span>最近测试推送结果</span><b>{{ pushLastTestText }}</b></div>
            <div v-if="pushDiag?.platformNotes?.length" class="nc-push-diag__notes">
              <span>平台能力说明</span>
              <p v-for="(note, idx) in pushDiag.platformNotes" :key="idx">{{ note }}</p>
            </div>
          </div>
          <div class="nc-push-node">
            <label>推送节点公钥（逗号或换行分隔）</label>
            <textarea v-model="pushNodeDraft" rows="3" placeholder="填写好友或自己其他设备的公钥"></textarea>
            <div class="nc-push-node__actions">
              <button class="nc-btn" :disabled="pushNodeSaving" @click="savePushNodes">{{ pushNodeSaving ? '保存中…' : '保存并重新订阅' }}</button>
              <button class="nc-btn nc-btn--ghost" :disabled="pushTestBusy" @click="runPushTest">{{ pushTestBusy ? '测试中…' : '测试推送' }}</button>
            </div>
          </div>
        </div>

        <!-- 外观：与手机端「我」页同一个三态选择器 -->
        <template v-else-if="section === 'appearance'">
          <div class="nc-cellgrp">
            <div class="nc-cell">
              <span class="nc-cell__label">外观</span>
              <span class="nc-cell__value">浅色、深色，或跟着系统走</span>
            </div>
            <div class="nc-theme-picker">
              <button v-for="o in themeOptions" :key="o.value"
                class="nc-theme-picker__btn" :class="{ 'nc-theme-picker__btn--on': themePref === o.value }"
                @click="chooseTheme(o.value)">{{ o.label }}</button>
            </div>
          </div>
        </template>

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
          <p class="pc-detail__note">设置与手机端同源：深色模式、语言、通知等本机保存。</p>
        </template>
      </main>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.pc-win {
  flex: 0 0 38px; height: 38px; display: flex; align-items: center; gap: 8px;
  padding: 0 10px; background: var(--tabbar-bg); border-bottom: 1px solid var(--border);
}
.pc-win__logo { width: 19px; height: 19px; border-radius: 8px; display: block; }
.pc-win__title { font-size: 13px; font-weight: 600; color: var(--text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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
  flex: 0 0 62px; display: flex; flex-direction: column; align-items: center;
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
  flex: 0 0 230px; min-width: 0; display: flex; flex-direction: column;
  background: var(--tabbar-bg); border-right: 1px solid var(--border); overflow: hidden;
}
.pc-list__title { padding: 16px; font-size: 18px; font-weight: 700; color: var(--primary-deep); }

.pc-cell {
  width: 100%; display: flex; align-items: center; gap: 12px;
  padding: 12px 15px; min-height: 50px;
  border: 0; border-bottom: 1px solid var(--row-line);
  background: var(--surface); font-size: 15px; color: var(--text);
  font-family: inherit; text-align: left; cursor: pointer;
  transition: background .14s ease;
}
.pc-cell:hover { background: var(--surface-tint); }
.pc-cell--on { background: var(--primary-soft); }
.pc-cell--on:hover { background: var(--primary-soft); }
.pc-cell__label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 右详情 */
.pc-detail { flex: 1; min-width: 0; overflow-y: auto; padding: 30px; background: var(--surface); }
.pc-detail__head { font-size: 16px; font-weight: 600; color: var(--text); margin-bottom: 18px; }
.pc-detail__note { margin: 0; font-size: 13px; color: var(--text-tertiary); line-height: 1.7; }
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

.pc-push-note { margin: 4px 16px 10px; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.nc-push-diag { padding: 0 16px 8px; }
.nc-push-diag__row { display: flex; gap: 12px; justify-content: space-between; min-height: 30px; align-items: center; font-size: 13px; color: var(--text-secondary); }
.nc-push-diag__row b { color: var(--text); font-weight: 600; }
.nc-push-diag__mono { max-width: 58%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: monospace; font-size: 11px; }
.nc-push-diag__notes { margin-top: 6px; font-size: 12px; color: var(--text-secondary); }
.nc-push-diag__notes p { margin: 4px 0; line-height: 1.5; }
.nc-push-node { padding: 8px 16px 16px; }
.nc-push-node label { display: block; margin-bottom: 6px; font-size: 12px; color: var(--text-secondary); }
.nc-push-node textarea { width: 100%; box-sizing: border-box; padding: 10px; resize: vertical; font-family: monospace; font-size: 12px; }
.nc-push-node__actions { display: flex; gap: 8px; margin-top: 8px; }
.nc-push-node__actions .nc-btn { flex: 1; min-height: 40px; }
</style>
