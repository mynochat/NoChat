<script setup lang="ts">
// 手机欢迎页 · 画布 #welcome（01 篇 S01）——同屏两态
//   ① 已安装 → 主按钮「打开 NoChat」（锁图标）+ 绿卡「已安装到桌面」
//   ② 未安装 → 主按钮「安装 NoChat 到桌面」（下载图标）+ 13px 提示
// 画布硬口径：手机端**绝不出现二维码**（手机才是身份出生地）。
// 主按钮文案、logo 92/radius 21、标题 28、卡片 padding 14 16 / gap 11 全按画布。
// 主题三选一是本次交付的额外要求（画布无此件），只放在页脚，不动主视觉层级。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { startInstallWatch, getInstallState, subscribeInstall, doInstall } from '../core/install'
import { getThemePref, setThemePref, type ThemePref } from '../core/theme'
import { hasIdentity } from '../core/identity'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t, locale } = useI18n()
const logoSrc = (window as any).__NC_LOGO__ || (import.meta.env.BASE_URL + 'nc-round-v5.png')

const installed = ref(getInstallState().installed)
const busy = ref(false)
const tip = ref('')
const pref = ref<ThemePref>(getThemePref())
let unsub: (() => void) | null = null

const THEME_OPTIONS = computed<{ value: ThemePref; label: string }[]>(() => [
  { value: 'system', label: t('welcome.theme.system') },
  { value: 'light', label: t('settings.theme.light') },
  { value: 'dark', label: t('settings.theme.dark') },
])

function syncInstall() { installed.value = getInstallState().installed }

function chooseTheme(p: ThemePref) {
  pref.value = p
  setThemePref(p)
}

async function installApp() {
  if (busy.value) return
  busy.value = true
  tip.value = ''
  try {
    const outcome = await doInstall()
    if (outcome === 'none') tip.value = t('welcome.install.noPrompt')
    else if (outcome === 'dismissed') tip.value = t('welcome.install.dismissed')
  } finally {
    busy.value = false
    syncInstall()
  }
}

/** 已有身份直接进消息列表；没有身份进第 0 屏建身份（画布 caption 口径） */
async function open() {
  if (await hasIdentity()) router.replace('/messages')
  else router.replace('/identity')
}

onMounted(() => {
  startInstallWatch()
  syncInstall()
  unsub = subscribeInstall(syncInstall)
})
onUnmounted(() => { unsub?.() })
</script>

<template>
  <section class="nc-page nc-page--list welcome">
    <img class="welcome__logo" :src="logoSrc" alt="NoChat" />
    <h2 class="welcome__brand">NoChat</h2>

    <!-- 情况② 未安装：安装到桌面 -->
    <button v-if="!installed" class="welcome__install" :disabled="busy" @click="installApp">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5M4 21h16"/></svg>
      {{ busy ? t('welcome.install.installing') : t('welcome.install') }}
    </button>

    <!-- 情况① 已安装：打开 -->
    <button v-else class="welcome__main" @click="open">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
      {{ t('welcome.open') }}
    </button>

    <div v-if="installed" class="welcome__done">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
      <div><div class="welcome__done-t">{{ t('welcome.installed') }}</div></div>
    </div>
    <p v-else class="welcome__tip">
      {{ tip || t('welcome.install.tip') }}
    </p>

    <div class="welcome__theme" role="group" :aria-label="t('aria.appearance')">
      <button v-for="o in THEME_OPTIONS" :key="o.value" class="welcome__theme-btn"
        :class="{ 'welcome__theme-btn--on': pref === o.value }"
        :aria-pressed="pref === o.value" @click="chooseTheme(o.value)">{{ o.label }}</button>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .welcome：底 --list-bg、padding 96 30 30、居中列 */
.welcome {
  flex: 1; display: flex; flex-direction: column; align-items: center;
  padding: 96px 30px 30px; text-align: center;
}
.welcome__logo {
  width: 92px; height: 92px; border-radius: 21px; flex: none;
  box-shadow: 0 10px 26px var(--focus-ring);
}
.welcome__brand { margin: 24px 0 8px; font-size: 28px; font-weight: 700; color: var(--text); }

/* 画布 .welcome .btn-main：radius 12、padding 16、16-600、锁图标 19 */
.welcome__main {
  width: 100%; display: flex; align-items: center; justify-content: center; gap: 8px;
  background: var(--primary); color: var(--on-primary); border: none;
  border-radius: 12px; padding: 16px; font-size: var(--font-md); font-weight: 600;
  cursor: pointer; font-family: inherit;
}
.welcome__main svg { width: 19px; height: 19px; }

/* 画布 .welcome .install-btn：品牌浅底 + 品牌描边、radius 12、padding 14、15-600 */
.welcome__install {
  width: 100%; display: flex; align-items: center; justify-content: center; gap: 8px;
  margin-top: 22px; background: var(--primary-soft); color: var(--primary-deep);
  border: 1px solid var(--brand-line); border-radius: 12px;
  padding: 14px; font-size: 15px; font-weight: 600; cursor: pointer; font-family: inherit;
}
.welcome__install svg { width: 18px; height: 18px; }
.welcome__install:disabled { opacity: .6; cursor: default; }

/* 画布 .welcome .installed-card：绿卡、radius 12、padding 14 16、gap 11、左对齐 */
.welcome__done {
  width: 100%; margin-top: 22px; display: flex; align-items: center; gap: 11px;
  text-align: left; border: 1px solid var(--success);
  background: var(--success-soft); border-radius: 12px; padding: 14px 16px;
}
.welcome__done svg { width: 24px; height: 24px; flex: 0 0 24px; color: var(--success); }
.welcome__done-t { font-size: 15px; font-weight: 600; color: var(--text); }

/* 画布 .welcome .install-tip：13px、--text-2、行高 1.7 */
.welcome__tip {
  margin: 22px 0 0; font-size: var(--font-sm); color: var(--text-secondary);
  line-height: 1.7; text-align: center;
}

/* 主题三选一：页脚，不抢主视觉 */
.welcome__theme { margin-top: auto; padding-top: 28px; width: 100%; display: flex; gap: 8px; }
.welcome__theme-btn {
  flex: 1; min-width: 0; padding: 8px 4px; font-family: inherit; cursor: pointer;
  border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
  background: var(--surface-tint); color: var(--text-secondary);
  font-size: var(--font-sm); transition: background .15s, color .15s, border-color .15s;
}
.welcome__theme-btn--on {
  background: var(--primary-soft); color: var(--primary);
  border-color: var(--primary); font-weight: 600;
}
</style>
