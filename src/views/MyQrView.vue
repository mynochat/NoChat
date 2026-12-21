<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 我的二维码（画布 #my-qr，01 篇 S23）
//
// 画布结构（逐像素照做）：
//   navbar「我的二维码」+ 右侧一个「扫一扫」图标
//   .me-line  头像 50×50 r7 / 名字 17-600 / 「NC号：xxx」12 号 --text-3
//   .qr-card  纯白卡里一张 186×186 的码（永远深色前景 + 白底，暗色模式也不变浅）
//   .qr-tip   「别人扫这张码，只会看到我的 NC号名片；要加好友，必须我本人同意。」
//   .qr-acts  「扫一扫」（描边）+「保存图片」（实心），各占一半
//
// 码里装的是签名名片链接（inviteUrl）：扫到的人打开是「加我为好友」流程，
// 看到的是我的名片，通不通过由我决定——不是把身份码摊在码里。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { makeSpreadCommand, makeCompactCardUrl3, makeShortQrUrl } from '../core/spread'
import { installUrl } from '../core/config'
import { makeQr } from '../core/qr'
import { deviceType } from '../core/device'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
/** 消费端越权：PC/平板不展示扫一扫入口（仅手机端可用相机） */
const isPhone = deviceType() === 'phone'
const { t, locale } = useI18n()

const myName = ref('')
const myAvatar = ref('')
const qr = ref('')
const busy = ref(false)
const toast = ref('')
const savedFlash = ref(false)
const spreadCode = ref('')

async function copyCode() {
  if (!spreadCode.value) { flash(t('qr.notReady')); return }
  try {
    await navigator.clipboard.writeText(spreadCode.value)
  } catch {
    // 旧浏览器降级
    const ta = document.createElement('textarea')
    ta.value = spreadCode.value
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
  flash(t('qr.codeCopied'))
}

const displayNC = computed(() => store.myNC || '')
const shownName = computed(() => myName.value || t('me.title'))
// 译文含 <br />：按标记切段插值，禁 v-html


function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

async function build() {
  busy.value = true
  try {
    if (store.myPub) {
      const p = await getProfile(store.myPub)
      myName.value = p?.displayName || ''
      myAvatar.value = p?.avatar || ''
    }
    // 名片带昵称签名，码里的内容才认得出是谁
    // P0-1：纯数据载荷——微信扫一扫只显示文本不拦链接；NoChat 内置扫码一扫直加
    const card = JSON.stringify(await store.myCard(shownName.value))
    const cmd = makeSpreadCommand(card)
    spreadCode.value = cmd
    // 2026-12-19 老板实测：纯文本码系统相机扫出来只是一串字，新用户根本进不来。
    // 改成 HTTPS 链接：相机一扫直接打开 NoChat 品牌页（未装 → 安装引导；已装 → 直达加好友）。
    // 默认只放 NC号短码：模块数最少，识别最稳；扫码后由转话站解析签名名片。
    const nc = displayNC.value || await store.setNCNumber().catch(() => '')
    if (!nc) throw new Error('no nc')
    const link = makeShortQrUrl(installUrl(), nc)
    qr.value = await makeQr(link, { width: 440, margin: 4, errorCorrectionLevel: 'M' })
  } catch {
    qr.value = ''
    flash(t('qr.buildFail'))
  } finally {
    busy.value = false
  }
}

function saveImage() {
  if (!qr.value) { flash(t('qr.notReady')); return }
  const a = document.createElement('a')
  a.href = qr.value
  a.download = `NoChat-${displayNC.value || t('me.myQr')}.png`
  document.body.appendChild(a)
  a.click()
  a.remove()
  // 画布：按下去先变「已保存」，2.2 秒后复原，同时浮一句提示
  savedFlash.value = true
  setTimeout(() => { savedFlash.value = false }, 2200)
  flash(t('qr.saved'))
}

onMounted(build)
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('me.myQr') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll q-page">
      <!-- 画布 .me-line -->
      <div class="q-me">
        <span class="q-me__av">
          <img v-if="myAvatar" :src="myAvatar" :alt="shownName" />
          <template v-else>{{ shownName.slice(0, 1) }}</template>
        </span>
        <div class="q-me__meta">
          <div class="q-me__nm">{{ shownName }}</div>
          <div class="q-me__no">{{ displayNC ? t('qr.ncLabel', { nc: displayNC }) : t('qr.noNcYet') }}</div>
        </div>
      </div>

      <!-- 画布 .qr-card：纯白卡 + 186 码 -->
      <div class="q-card">
        <img v-if="qr" :src="qr" :alt="t('me.myQr')" />
        <div v-else class="q-card__ph" aria-hidden="true">
          <NcIcon name="qr-code" :size="64" />
        </div>
      </div>

      <p class="q-tip" style="display:none">{{ t('qr.tip') }}</p>

      <!-- P0-1：NC口令——纯文本，微信里可发可贴 -->
      <div v-if="spreadCode" class="q-spread">
        <div class="q-spread__code" @click="copyCode">{{ spreadCode.slice(0, 36) }}…</div>
        <p class="q-spread__hint" style="display:none">{{ t('qr.codeHint') }}</p>
        <button class="nc-btn q-act q-act--line" @click="copyCode">{{ t('qr.copyCode') }}</button>
      </div>

      <div class="q-acts">
        <button v-if="isPhone" class="nc-btn q-act q-act--line" @click="router.push('/add-friend/scan')">{{ t('friend.scan.title') }}</button>
        <button class="nc-btn nc-btn--primary q-act" :disabled="busy || !qr" @click="saveImage">
          {{ savedFlash ? t('qr.savePressed') : t('me.qrSave') }}
        </button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 #my-qr .qrpage：垂直居中、padding-bottom 6，外层 formpage padding 16 */
.q-page {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  padding: 16px 16px calc(16px + 6px);
}

/* 画布 .me-line：gap 11、头像 50 r7、名 17-600、号 12 --text-3 margin-top 3 */
.q-me { display: flex; align-items: center; gap: 11px; margin: 18px 0 16px; }
.q-me__av {
  width: 50px; height: 50px; flex: 0 0 50px; border-radius: 8px; overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--primary); font-size: calc(20px * var(--font-scale)); font-weight: 600;
}
.q-me__av img { width: 100%; height: 100%; object-fit: cover; display: block; }
.q-me__nm { font-size: calc(17px * var(--font-scale)); font-weight: 600; color: var(--text); }
.q-me__no { font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); margin-top: 3px; }

/* 画布 .qr-card：白底 radius 12 padding 18；#my-qr 里码区 186×186。
   卡面永远 --qr-bg 白底（暗色模式也不变浅），摄像头只认对比度。 */
.q-card {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 18px; background: var(--qr-bg); border-radius: 12px;
}
.q-card img { display: block; width: 220px; height: 220px; }
.q-card__ph { width: 220px; height: 220px; display: flex; align-items: center; justify-content: center; color: var(--qr-fg); }

/* 画布 .qr-tip：13 号 --text-2 居中 1.6，最大宽 300 */
.q-tip {
  margin: 13px 0 0; max-width: 300px;
  font-size: calc(13px * var(--font-scale)); line-height: 1.6; color: var(--text-secondary); text-align: center;
}

/* 画布 .qr-acts：flex gap 10、整宽、margin-top 20，两个按钮各 flex:1 */
.q-acts { display: flex; gap: 10px; width: 100%; margin-top: 20px; }
.q-act { flex: 1; min-height: 48px; }

/* 画布 .btn-line：白底、--brand-deep 字、--brand-line 描边（与右侧实心主按钮配对） */
.q-act--line {
  background: var(--surface); color: var(--primary-deep);
  border: 1px solid var(--brand-line);
}
.q-act--line:hover:not(:disabled) { background: var(--surface); filter: brightness(.98); }
.q-spread { width: 100%; margin-top: 18px; }
.q-spread__code {
  padding: 10px 14px; border: 1px dashed var(--border-strong); border-radius: 8px;
  background: var(--surface-tint); color: var(--text-secondary);
  font-size: calc(12px * var(--font-scale)); font-family: monospace; word-break: break-all;
  cursor: pointer; user-select: all; text-align: center;
}
.q-spread__hint { margin: 8px 0 10px; text-align: center; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); line-height: 1.5; }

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

.q-page { padding: 24px 16px; }
.q-card { border-radius: 12px; border: 1px solid var(--border); }
.q-act { min-height: 46px; border-radius: 8px; }
</style>

