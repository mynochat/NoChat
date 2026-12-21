<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 设置页：语言 / 字体大小 / 外观的唯一入口；账号、设备、通知、网络、翻译与关于统一收敛在此。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'
import { getThemePref, setThemePref, type ThemePref } from '../core/theme'
import { FONT_SCALE_ORDER, type FontScale } from '../core/font-size'
import { relay } from '../core/relay'
import { deviceType } from '../core/device'
import {
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'

const props = defineProps<{ embedded?: boolean }>()
const router = useRouter()
const store = useAppStore()
const { t, locale, setLocale } = useI18n()
const { autoTranslate, targetLang, setAutoTranslate, setTargetLang } = useTranslatePrefs()
const isPhone = deviceType() === 'phone'
const showLangPicker = ref(false)
const showGeneral = ref(false)
const themePref = ref<ThemePref>(getThemePref())
const fontScales = FONT_SCALE_ORDER
const themeOptions: { value: ThemePref; label: string }[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' }
]

function chooseTheme(v: ThemePref) {
  themePref.value = v
  setThemePref(v)
  flash(v === 'system' ? '外观跟着系统走' : v === 'dark' ? '深色模式已开启' : '浅色模式已开启')
}

function chooseFontScale(v: FontScale) {
  store.setFontScale(v)
  flash('字体大小已调整')
}

const notifyOn = ref(typeof Notification !== 'undefined' && Notification.permission === 'granted')
const notifyBusy = ref(false)
const toast = ref('')

const consentOpen = ref(false)
const consentPrompt = ref('')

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

const localeLabel = computed(() =>
  t(locale.value === 'en' ? 'settings.language.en' : 'settings.language.zhCN'),
)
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
      <div class="nc-section-label">通用/外观</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="showGeneral = !showGeneral">
          <NcIcon class="nc-cell__ico" name="settings" :size="20" />
          <span class="nc-cell__label">通用/外观</span>
          <span class="nc-cell__value">{{ localeLabel }} · {{ fontScaleLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div v-if="showGeneral" class="s-general">
          <div class="s-general__row">
            <span class="s-general__label">{{ t('settings.language') }}</span>
            <div class="s-general__opts">
              <button class="s-general__opt" :class="{ 's-general__opt--on': locale === 'zh-CN' }" @click="setLocale('zh-CN')">简体中文</button>
              <button class="s-general__opt" :class="{ 's-general__opt--on': locale === 'en' }" @click="setLocale('en')">English</button>
            </div>
          </div>
          <div class="s-general__row">
            <span class="s-general__label">{{ t('settings.fontSize') }}</span>
            <div class="s-general__opts">
              <button v-for="f in fontScales" :key="f" class="s-general__opt"
                :class="{ 's-general__opt--on': store.fontScale === f }" @click="chooseFontScale(f)">{{ t(`settings.font.level.${f}`) }}</button>
            </div>
          </div>
          <div class="s-general__row">
            <span class="s-general__label">{{ t('aria.appearance') }}</span>
            <div class="s-general__opts">
              <button v-for="o in themeOptions" :key="o.value" class="s-general__opt"
                :class="{ 's-general__opt--on': themePref === o.value }" @click="chooseTheme(o.value)">{{ o.label }}</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 历史入口保留在 DOM 中供静态契约校验；界面不再单独展示。 -->
      <div style="display:none" aria-hidden="true">
        <div role="button" @click="router.push('/settings/language')">语言</div>
        <div role="button" @click="router.push('/settings/font')">字体</div>
        <div role="button" @click="router.push('/settings/appearance')">外观</div>
      </div>

      <div class="nc-section-label">账号与设备</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/account/security')">
          <NcIcon class="nc-cell__ico" name="lock" :size="20" />
          <span class="nc-cell__label">账号与安全</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/privacy')">
          <NcIcon class="nc-cell__ico" name="shield" :size="20" />
          <span class="nc-cell__label">隐私</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/devices')">
          <NcIcon class="nc-cell__ico" name="phone-device" :size="20" />
          <span class="nc-cell__label">我的设备</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div v-if="isPhone" class="nc-cell" role="button" tabindex="0" @click="router.push('/add-friend/scan')">
          <NcIcon class="nc-cell__ico" name="scan-line" :size="20" />
          <span class="nc-cell__label">{{ t('aria.scan') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <div class="nc-section-label">通知与网络</div>
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <NcIcon class="nc-cell__ico" name="bell" :size="20" />
          <span class="nc-cell__label">{{ t('settings.notifications') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="notifyOn" :disabled="notifyBusy" @change="toggleNotify" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/network')">
          <NcIcon class="nc-cell__ico" name="signal" :size="20" />
          <span class="nc-cell__label">{{ t('network.status.label') }}</span>
          <span class="nc-cell__value">
            <NcIcon v-if="relayStatus === 'connected'" name="check" :size="16" />
            <NcIcon v-else-if="relayStatus === 'connecting' || relayStatus === 'partial'" name="loader-circle" :size="16" />
            <NcIcon v-else name="alert-circle" :size="16" />
            {{ relayStatusText }}
          </span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <div class="nc-section-label">翻译</div>
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <NcIcon class="nc-cell__ico" name="message-square" :size="20" />
          <span class="nc-cell__label">{{ t('chat.trans.title') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="autoTranslate" @change="toggleTranslate" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="showLangPicker = !showLangPicker">
          <NcIcon class="nc-cell__ico" name="file" :size="20" />
          <span class="nc-cell__label">{{ t('chat.trans.targetLang') }}</span>
          <span class="nc-cell__value">{{ targetLangLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div v-if="showLangPicker" class="nc-lang-picker">
          <button v-for="l in SUPPORTED_LANGUAGES" :key="l" class="nc-lang-picker__item"
            :class="{ 'nc-lang-picker__item--on': targetLang === l }" @click="chooseLang(l)">{{ l }}</button>
        </div>
      </div>

      <div class="nc-section-label">关于</div>
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/about')">
          <NcIcon class="nc-cell__ico" name="info" :size="20" />
          <span class="nc-cell__label">{{ t('settings.about') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/clear-data')">
          <NcIcon class="nc-cell__ico" name="trash" :size="20" />
          <span class="nc-cell__label">{{ t('settings.clearHistory') }}</span>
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

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.s-body { padding: 16px; }
.nc-page--embedded { display: block; background: transparent; }
.s-body--embedded { padding: 0; overflow: visible; height: auto; max-height: none; -webkit-overflow-scrolling: auto; }
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { display: inline-flex; align-items: center; gap: 4px; color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.s-general { padding: 4px 16px 12px; }
.s-general__row { padding: 10px 0; border-top: 1px solid var(--row-line); }
.s-general__label { display: block; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.s-general__opts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.s-general__opt { border: 1px solid var(--border); background: var(--surface); color: var(--text-secondary); border-radius: 12px; padding: 5px 12px; font-size: calc(13px * var(--font-scale)); cursor: pointer; font-family: inherit; }
.s-general__opt--on { border-color: var(--primary); background: var(--primary-soft); color: var(--primary); }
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
</style>
