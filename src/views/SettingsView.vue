<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 设置区（嵌入「我」页）：设置工具 + 更多设置；关于由我页统一承载。
// 语言 / 字体大小 / 外观 / 通知 / 网络 / 翻译 / 账号与设备全部平铺可见，不折叠。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'
import { getThemePref, type ThemePref } from '../core/theme'
import { relay } from '../core/relay'
import { deviceType } from '../core/device'
import {
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'
import type { Locale, MessageKey } from '../i18n/types'

const props = defineProps<{ embedded?: boolean }>()
const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()
const { autoTranslate, targetLang, setAutoTranslate, setTargetLang } = useTranslatePrefs()
const isPhone = deviceType() === 'phone'
const showLangPicker = ref(false)
const themePref = ref<ThemePref>(getThemePref())
const themeLabel = computed(() => t(
  themePref.value === 'dark' ? 'settings.theme.dark'
    : themePref.value === 'light' ? 'settings.theme.light' : 'settings.theme.system',
))

const LOCALE_LABEL_KEYS: Record<Locale, MessageKey> = {
  'zh-CN': 'settings.language.zhCN',
  'zh-TW': 'settings.language.zhTW',
  en: 'settings.language.en',
  ja: 'settings.language.ja',
  ko: 'settings.language.ko',
  fr: 'settings.language.fr',
  es: 'settings.language.es',
  de: 'settings.language.de',
  ru: 'settings.language.ru',
  pt: 'settings.language.pt',
}

const notifyOn = ref(typeof Notification !== 'undefined' && Notification.permission === 'granted')
const notifyBusy = ref(false)
const toast = ref('')

const consentOpen = ref(false)
const consentPrompt = ref('')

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

const relayStatus = ref(relay.getStatus())
const relayCounts = ref(relay.getStatusCounts())
let relayTimer: ReturnType<typeof setInterval> | null = null

const relayStatusText = computed(() => {
  const { online, total } = relayCounts.value
  const status = relayStatus.value
  if (status === 'connected') return t('network.status.connected', { online, total })
  if (status === 'partial') return t('network.status.partial', { online, total })
  if (status === 'connecting') return t('network.status.connecting')
  return t('network.status.offline')
})

const localeLabel = computed(() => t(LOCALE_LABEL_KEYS[locale.value] || 'settings.language.en'))
const targetLangLabel = computed(() => targetLang.value)
const fontScaleLabel = computed(() => t(`settings.font.level.${store.fontScale}`))

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

function syncNotifyState() {
  notifyOn.value = typeof Notification !== 'undefined' && Notification.permission === 'granted'
}

async function toggleNotify(e: Event) {
  const input = e.target as HTMLInputElement
  const want = input.checked
  if (!want) {
    syncNotifyState()
    flash(t('settings.notify.disableHint'))
    return
  }
  if (typeof Notification === 'undefined') {
    syncNotifyState()
    flash(t('settings.notify.unsupported'))
    return
  }
  if (Notification.permission === 'denied') {
    syncNotifyState()
    flash(t('settings.notify.deniedHint'))
    return
  }
  if (Notification.permission === 'granted') { syncNotifyState(); return }
  notifyBusy.value = true
  try {
    const ok = await store.requestNotifyPermission()
    syncNotifyState()
    flash(ok ? t('settings.notify.on') : t('settings.notify.noPermission'))
  } catch {
    syncNotifyState()
    flash(t('settings.notify.permissionError'))
  } finally { notifyBusy.value = false }
}

/** 云端翻译同意改为页内确认，不用浏览器 confirm。 */
function toggleTranslate(e: Event) {
  const input = e.target as HTMLInputElement
  const on = input.checked
  if (on && localStorage.getItem(CLOUD_CONSENT_KEY) !== '1') {
    input.checked = false
    consentPrompt.value = cloudConsentPrompt((k) => t(k))
    consentOpen.value = true
    return
  }
  setAutoTranslate(on)
  flash(on ? t('settings.translate.on') : t('settings.translate.off'))
}

function confirmConsent() {
  localStorage.setItem(CLOUD_CONSENT_KEY, '1')
  consentOpen.value = false
  setAutoTranslate(true)
  flash(t('settings.translate.on'))
}

function cancelConsent() {
  consentOpen.value = false
}

function chooseLang(l: Lang) {
  setTargetLang(l)
  showLangPicker.value = false
}

onMounted(() => {
  syncNotifyState()
  themePref.value = getThemePref()
  relayTimer = setInterval(() => {
    relayStatus.value = relay.getStatus()
    relayCounts.value = relay.getStatusCounts()
  }, 2000)
})
onUnmounted(() => { if (relayTimer) clearInterval(relayTimer) })
</script>

<template>
  <section :class="props.embedded ? 'nc-page--embedded' : 'nc-page nc-page--form'">
    <header v-if="!props.embedded" class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('settings.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div :class="props.embedded ? 's-body s-body--embedded' : 'nc-page__body nc-page__scroll s-body'">
      <div class="nc-section-label">{{ t('me.sec.tools') }}</div>
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <NcIcon class="nc-cell__ico" name="bell" :size="20" />
          <span class="nc-cell__label">{{ t('me.notify.title') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="notifyOn" :disabled="notifyBusy" :aria-label="t('me.notify.title')" @change="toggleNotify" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div v-if="isPhone" class="nc-cell" role="button" tabindex="0" @click="router.push('/add-friend/scan')">
          <NcIcon class="nc-cell__ico" name="scan-line" :size="20" />
          <span class="nc-cell__label">{{ t('discover.scan') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/appearance')">
          <NcIcon class="nc-cell__ico" name="sun" :size="20" />
          <span class="nc-cell__label">{{ t('me.theme.title') }}</span>
          <span class="nc-cell__value">{{ themeLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
          <NcIcon class="nc-cell__ico" name="message-square" :size="20" />
          <span class="nc-cell__label">{{ t('settings.language') }}</span>
          <span class="nc-cell__value">{{ localeLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/network')">
          <NcIcon class="nc-cell__ico" name="signal" :size="20" />
          <span class="nc-cell__label">{{ t('settings.relayStation') }}</span>
          <span class="nc-cell__value">
            <NcIcon v-if="relayStatus === 'connected'" name="check" :size="16" />
            <NcIcon v-else-if="relayStatus === 'connecting' || relayStatus === 'partial'" name="loader-circle" :size="16" />
            <NcIcon v-else name="alert-circle" :size="16" />
            {{ relayStatusText }}
          </span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <div class="nc-section-label">{{ t('me.sec.more') }}</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/font')">
          <NcIcon class="nc-cell__ico" name="file" :size="20" />
          <span class="nc-cell__label">{{ t('settings.fontSize') }}</span>
          <span class="nc-cell__value">{{ fontScaleLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell nc-cell--switch">
          <NcIcon class="nc-cell__ico" name="message-square" :size="20" />
          <span class="nc-cell__label">{{ t('chat.trans.title') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="autoTranslate" @change="toggleTranslate" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="showLangPicker = !showLangPicker">
          <NcIcon class="nc-cell__ico" name="link" :size="20" />
          <span class="nc-cell__label">{{ t('chat.trans.targetLang') }}</span>
          <span class="nc-cell__value">{{ targetLangLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div v-if="showLangPicker" class="nc-lang-picker">
          <button v-for="l in SUPPORTED_LANGUAGES" :key="l" class="nc-lang-picker__item"
            :class="{ 'nc-lang-picker__item--on': targetLang === l }" @click="chooseLang(l)">{{ l }}</button>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/account/security')">
          <NcIcon class="nc-cell__ico" name="lock" :size="20" />
          <span class="nc-cell__label">{{ t('settings.accountSecurity') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/privacy')">
          <NcIcon class="nc-cell__ico" name="shield" :size="20" />
          <span class="nc-cell__label">{{ t('settings.privacy') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/devices')">
          <NcIcon class="nc-cell__ico" name="phone-device" :size="20" />
          <span class="nc-cell__label">{{ t('settings.devices') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/clear-data')">
          <NcIcon class="nc-cell__ico" name="trash" :size="20" />
          <span class="nc-cell__label">{{ t('settings.clearHistory') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div v-if="!isPhone" class="nc-cell" role="button" tabindex="0" @click="logoutOpen = true">
          <NcIcon class="nc-cell__ico" name="log-out" :size="20" />
          <span class="nc-cell__label nc-cell__label--danger">退出账号</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>
    </div>

    <div v-if="consentOpen" class="nc-overlay" @click.self="consentOpen = false">
      <div class="nc-sheet nc-u-center">
        <div class="nc-sheet__title">{{ t('chat.trans.title') }}</div>
        <p class="nc-sheet__text">{{ consentPrompt }}</p>
        <div class="nc-sheet__actions">
          <button class="nc-btn" @click="cancelConsent">{{ t('common.cancel') }}</button>
          <button class="nc-btn nc-btn--primary" @click="confirmConsent">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>

    <div v-if="logoutOpen" class="nc-overlay" @click.self="!logoutBusy && (logoutOpen = false)">
      <div class="nc-sheet nc-u-center" role="dialog" aria-modal="true" aria-label="退出账号">
        <div class="nc-sheet__title">退出账号</div>
        <p class="nc-sheet__text">退出后将清除本机当前账号数据（聊天记录、通讯录、本机身份），之后可用另一个号扫码登录。原账号请确认已在手机端保留。</p>
        <div class="nc-sheet__actions">
          <button class="nc-btn" :disabled="logoutBusy" @click="logoutOpen = false">取消</button>
          <button class="nc-btn nc-btn--danger" :disabled="logoutBusy" @click="doLogout">{{ logoutBusy ? '正在退出…' : '退出账号' }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.s-body { padding: 0 16px 8px; }
.nc-page--embedded { display: block; background: transparent; }
.s-body--embedded { padding: 0; overflow: visible; height: auto; max-height: none; -webkit-overflow-scrolling: auto; }
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; padding: 0 4px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__label--danger { color: var(--danger); }
.nc-cell__value { display: inline-flex; align-items: center; gap: 4px; color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-lang-picker { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 12px; }
.nc-lang-picker__item { border: 1px solid var(--border); background: var(--surface); color: var(--text-secondary); border-radius: 12px; padding: 5px 12px; font-size: calc(13px * var(--font-scale)); cursor: pointer; }
.nc-lang-picker__item--on { border-color: var(--primary); background: var(--primary-soft); color: var(--primary); }
.nc-overlay { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, .4); }
.nc-sheet { width: calc(100% - 48px); max-width: 340px; padding: 20px; border-radius: 12px; background: var(--surface); }
.nc-sheet__title { font-size: calc(16px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-sheet__text { margin: 10px 0 18px; font-size: calc(13px * var(--font-scale)); line-height: 1.6; color: var(--text-secondary); white-space: pre-line; }
.nc-sheet__actions { display: flex; gap: 10px; }
.nc-sheet__actions .nc-btn { flex: 1; }
.nc-btn { min-height: 44px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font-size: calc(15px * var(--font-scale)); font-family: inherit; cursor: pointer; }
.nc-btn--primary { border-color: var(--primary); background: var(--primary); color: var(--on-primary); }
.nc-btn--danger { border-color: var(--danger); color: var(--danger); background: var(--surface); }
</style>
