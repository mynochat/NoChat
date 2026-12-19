<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 设置（画布 #settings，01 篇 S91）
//
// 画布口径：两组白卡。
//   第一组 = 消息通知（开关）/ 语言（右侧当前语言 ›）/ 字体大小（右侧当前档位 ›）
//   第二组 = 关于 NoChat（右侧 v 版本号 ›）/ 清除聊天记录（›）
// 文案铁律：写「NC号」不带空格；不出现「标为未读」「NoChat号」。
//
// 三处必须是真的、不是死按钮：
//   1. 消息通知 —— 走浏览器 Notification 权限，没有权限就引导，不假装已开；
//   2. 字体大小 —— 跳微信式滑块预览页 /settings/font（老板 2026-12-12，7 档实时预览），
//      本页只显示当前档位；深色模式开关裁撤（主题三选留在外观页）；
//   3. 清除聊天记录 —— 跳真正的删数据页 /settings/clear-data（A-3 唯一删数据入口），
//      不在设置页就地删。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { VERSION } from '../core/update'
import { useI18n } from '../i18n/composables/useI18n'
import {
  SUPPORTED_LANGUAGES, CLOUD_CONSENT_KEY, cloudConsentPrompt,
  type Lang,
} from '../core/translate'
import { useTranslatePrefs } from '../composables/useTranslatePrefs'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()
const { autoTranslate, targetLang, setAutoTranslate, setTargetLang } = useTranslatePrefs()
const showLangPicker = ref(false)

const notifyOn = ref(typeof Notification !== 'undefined' && Notification.permission === 'granted')
const notifyBusy = ref(false)

async function toggleOfflinePush(e: Event) {
  const want = (e.target as HTMLInputElement).checked
  await store.setPushAuto(want)
}

const toast = ref('')

const localeLabel = computed(() =>
  t(locale.value === 'en' ? 'settings.language.en' : 'settings.language.zhCN'),
)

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
    // 浏览器不允许网页自己撤销权限：只能告诉用户去哪儿关，开关回弹到真实状态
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

/** 消息翻译总开关：开启时若云端未同意，先做「数据出境」知情确认。 */
function toggleTranslate(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  if (on) {
    const consented = localStorage.getItem(CLOUD_CONSENT_KEY) === '1'
    if (!consented && !window.confirm(cloudConsentPrompt((k) => t(k)))) return
  }
  setAutoTranslate(on)
  flash(on ? t('settings.translate.on') : t('settings.translate.off'))
}

function chooseLang(l: Lang) { setTargetLang(l); showLangPicker.value = false }
const targetLangLabel = computed(() => targetLang.value)

// 字体大小：详情在微信式滑块页 /settings/font（7 档实时预览）；这里只显示当前档位名。
const fontScaleLabel = computed(() => t(`settings.font.level.${store.fontScale}`))

onMounted(() => {
  syncNotifyState()
})
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('settings.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll s-body">
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <NcIcon class="nc-cell__ico" name="bell" :size="20" />
          <span class="nc-cell__label">{{ t('settings.notifications') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="notifyOn" :disabled="notifyBusy" @change="toggleNotify" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
          <NcIcon class="nc-cell__ico" name="message-square" :size="20" />
          <span class="nc-cell__label">{{ t('settings.language') }}</span>
          <span class="nc-cell__value">{{ localeLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/appearance')">
          <NcIcon class="nc-cell__ico" name="settings" :size="20" />
          <span class="nc-cell__label">{{ t('aria.appearance') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/font')">
          <NcIcon class="nc-cell__ico" name="file" :size="20" />
          <span class="nc-cell__label">{{ t('settings.fontSize') }}</span>
          <span class="nc-cell__value">{{ fontScaleLabel }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <div class="nc-section-label">离线提醒</div>
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <span class="nc-cell__label">开启离线提醒</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="store.pushAuto" @change="toggleOfflinePush" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
      </div>

      <!-- 消息翻译：老板裁决——全局开关从聊天页迁到此处，聊天页只留长按单条翻译 -->
      <div class="nc-section-label">翻译</div>
      <div class="nc-cellgrp">
        <div class="nc-cell nc-cell--switch">
          <NcIcon class="nc-cell__ico" name="bell" :size="20" />
          <span class="nc-cell__label">{{ t('chat.trans.title') }}</span>
          <label class="nc-switch" @click.stop>
            <input type="checkbox" :checked="autoTranslate" @change="toggleTranslate" />
            <span class="nc-switch__track"></span>
          </label>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="showLangPicker = !showLangPicker">
          <NcIcon class="nc-cell__ico" name="message-square" :size="20" />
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
          <NcIcon class="nc-cell__ico" name="file" :size="20" />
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

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.s-body { padding: 16px; }
.nc-cell__note {
  padding: 6px 16px 10px;
  font-size: calc(12px * var(--font-scale));
  line-height: 1.5;
  color: var(--text-secondary);
}
.nc-lang-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 16px 12px;
}
.nc-lang-picker__item {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-secondary);
  border-radius: 12px;
  padding: 5px 12px;
  font-size: calc(13px * var(--font-scale));
  cursor: pointer;
}
.nc-lang-picker__item--on {
  border-color: var(--primary);
  background: var(--primary-soft);
  color: var(--primary);
}

/* UI 接线批次3：顶栏 / 列表 / 按钮统一走设计 Token */
.nc-header { min-height: 48px; background: var(--surface); border-bottom: 1px solid var(--row-line); }
.nc-header__title { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-icon-btn { min-width: 44px; min-height: 44px; color: var(--text); }
.nc-section-label { margin: 16px 0 8px; font-size: calc(12px * var(--font-scale)); color: var(--text-secondary); }
.nc-cellgrp { border-radius: 12px; overflow: hidden; }
.nc-cell { min-height: 52px; font-size: calc(15px * var(--font-scale)); }
.nc-cell__ico { color: var(--text-secondary); }
.nc-cell__chev { color: var(--text-tertiary); }
.nc-cell__value { color: var(--text-secondary); font-size: calc(13px * var(--font-scale)); }
.nc-choice { display: block; width: 100%; min-height: 46px; margin-top: 8px; padding: 0 14px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); color: var(--text); font-size: calc(16px * var(--font-scale)); font-weight: 600; text-align: center; cursor: pointer; font-family: inherit; }
.nc-choice--on { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
.nc-btn { min-height: 46px; border-radius: 8px; font-size: calc(16px * var(--font-scale)); font-weight: 600; }
.nc-dev-lead { font-size: calc(20px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-hint { font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.nc-input, .nc-textarea { background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; min-height: 46px; }
.nc-sheet { border-radius: 12px; border: 1px solid var(--border); }

.s-body { padding: 16px; }
.nc-lang-picker__item--on { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }

</style>
