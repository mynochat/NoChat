<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 加好友 · 输入NC号（画布 #add-friend-no，01 篇 S13）
// 画布口径：navbar「添加好友」→ 表单页 padding 16 → 输入框占位「请输入NC号」→ 整宽「查找」。
// 三步串成一页：① 输入NC号（S13）→ ② 查找结果「添加」+ 留言（S14/S15）→ ③ 申请已发出（S16）。
// 查不到必须给两种解释：号输错了 / 对方关闭了被搜索（S14），不能只说「失败」。
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import type { Profile } from '../core/types'
import { parseSpreadInput } from '../core/spread'
import { parseCard } from '../core/friend'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

type Step = 'input' | 'found' | 'compose' | 'sent'
const step = ref<Step>('input')
const nc = ref('')
const remark = ref('')
const greeting = ref('')
const busy = ref(false)
const error = ref('')
/** 三类错误态（设计稿 NC-275/276）：格式错 / 查无结果 / 网络异常，每类都有标题 + 原因 + 出口 */
type ErrKind = 'format' | 'notFound' | 'network' | ''
const errKind = ref<ErrKind>('')
const peer = ref<Profile | null>(null)
const peerNC = ref('')
const toast = ref('')

// 本机小仓库：发过申请的记录、NC号 ↔ 公钥、发申请时填的备注（等成为好友后再生效）。
// 键名与 FriendProfileView / FriendScanResultView 保持一致。
const SENT_KEY = 'nochat-sent-requests'
const NC_MAP_KEY = 'nochat-nc-map'
const REMARK_KEY = 'nochat-pending-remarks'

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

function remember(key: string, pub: string, value: string | number | Record<string, unknown>) {
  try {
    const raw = localStorage.getItem(key)
    const map = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    map[pub] = value
    localStorage.setItem(key, JSON.stringify(map))
  } catch { /* 存不下不影响主流程 */ }
}

// NC号校验按 01 篇 S13：3–20 位字母/数字/下划线（大小写不敏感，空格和短横线按书写习惯忽略）。
const cleaned = computed(() => nc.value.trim().toUpperCase().replace(/[\s-]/g, ''))
const wellFormed = computed(() => /^[A-Z0-9]{6,20}$/.test(cleaned.value))
const canSearch = computed(() => !!cleaned.value && !busy.value)

const peerName = computed(() => peer.value?.displayName || t('friendProfile.fallback'))
const title = computed(() => {
  if (step.value === 'input') return t('friend.add.title')
  if (step.value === 'found') return t('friend.add.stepTitle')
  if (step.value === 'compose') return t('friend.sendFriendRequest')
  return t('friend.add.pendingTitle')
})

async function search() {
  const raw = nc.value.trim()
  if (!raw) { flash(t('friend.nc.empty')); return }
  error.value = ''
  errKind.value = ''
  busy.value = true
  try {
    // P0-1：统一解析——NCADD: 口令直接解出名片（不用查中继）；裸 NC号 走中继查找
    const parsed = parseSpreadInput(raw)
    if (parsed?.type === 'command') {
      try {
        const card = await parseCard(parsed.cardJson)
        peer.value = card
        peerNC.value = ''
        step.value = 'found'
        return
      } catch {
        errKind.value = 'format'
        error.value = t('friend.nc.format')
        return
      }
    }
    if (parsed?.type === 'nc') {
      const r = await store.resolveNCNumber(parsed.nc)
      if (!r) {
        errKind.value = 'notFound'
        error.value = t('friend.nc.notFound')
        return
      }
      peer.value = r.card
      peerNC.value = r.number
      step.value = 'found'
      return
    }
    // 兜底：按裸 NC号 原有逻辑处理
    if (!wellFormed.value) { errKind.value = 'format'; error.value = t('friend.nc.format'); return }
    const r = await store.resolveNCNumber(cleaned.value)
    if (!r) { errKind.value = 'notFound'; error.value = t('friend.nc.notFound'); return }
    peer.value = r.card
    peerNC.value = r.number
    step.value = 'found'
  } catch {
    errKind.value = 'network'
    error.value = t('friend.nc.netFail')
  } finally {
    busy.value = false
  }
}

/** 错误态出口：格式错 / 查无结果 → 重新输入；网络异常 → 重试 */
function resetInput() {
  error.value = ''
  errKind.value = ''
  nc.value = ''
}

function retrySearch() {
  error.value = ''
  errKind.value = ''
  void search()
}

async function send() {
  if (!peer.value) return
  error.value = ''
  busy.value = true
  try {
    await store.sendFriendRequest(
      JSON.stringify({ p: peer.value, ts: Date.now() }),
      greeting.value.trim()
    )
    // 记下发出时间、对方昵称和 NC号：资料页靠它显示「等待对方验证」
    remember(SENT_KEY, peer.value.pubkey, {
      ts: Date.now(),
      name: peerName.value,
      nc: peerNC.value
    })
    if (peerNC.value) remember(NC_MAP_KEY, peer.value.pubkey, peerNC.value)
    if (remark.value.trim()) remember(REMARK_KEY, peer.value.pubkey, remark.value.trim())
    step.value = 'sent'
  } catch {
    error.value = t('friend.nc.sendFail')
  } finally {
    busy.value = false
  }
}

// 返回按步骤退：发出后回查找结果，查找结果回输入，输入才真的离开页面
function back() {
  error.value = ''
  if (step.value === 'input') { router.back(); return }
  if (step.value === 'sent') { step.value = 'found'; return }
  if (step.value === 'compose') { step.value = 'found'; return }
  step.value = 'input'
}
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="back">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ title }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <!-- ① 输入NC号：表单输入框 + 查找按钮 -->
    <div v-if="step === 'input'" class="nc-page__body nc-page__scroll nc-u-p-4">
      <input
        v-model="nc"
        class="nc-input nc-addno__input"
        type="text"
        inputmode="text"
        autocapitalize="characters"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('friend.nc.inputPlaceholder')"
        maxlength="600"
        @keyup.enter="search"
      />
      <button class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg" :disabled="!canSearch" @click="search">
        {{ busy ? t('friend.nc.searching') : t('friend.nc.lookup') }}
      </button>

      <div v-if="errKind" class="nc-adderr" role="alert">
        <div class="nc-adderr__title">{{ errKind === 'format' ? t('friend.nc.formatTitle') : errKind === 'notFound' ? t('friend.nc.notFoundTitle') : t('friend.nc.netFailTitle') }}</div>
        <p class="nc-adderr__desc">{{ error }}</p>
        <p v-if="errKind === 'format'" class="nc-adderr__hint">{{ t('friend.nc.formatHint') }}</p>
        <p v-else-if="errKind === 'notFound'" class="nc-adderr__hint">{{ t('friend.nc.notFoundHint') }}</p>
        <p v-else class="nc-adderr__hint">{{ t('friend.nc.netFailHint') }}</p>
        <button v-if="errKind === 'network'" class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-3" :disabled="busy" @click="retrySearch">{{ t('common.retry') }}</button>
        <button v-else class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-3" @click="resetInput">{{ t('friend.nc.reinput') }}</button>
      </div>
      <p v-else class="nc-hint nc-u-mt-3">{{ t('friend.nc.explain') }}</p>
    </div>

    <!-- ② 查找结果：画布 #friend-search 的 .cellgrp > .cell（头像 + 名字 + NC号 + 「添加」） -->
    <div v-else-if="step === 'found'" class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-cellgrp">
        <div class="nc-cell nc-addno__row">
          <span class="nc-avatar nc-avatar--cell">
            <img v-if="peer?.avatar" :src="peer.avatar" :alt="peerName" />
            <template v-else>{{ peerName.slice(0, 1) }}</template>
          </span>
          <span class="nc-cell__label nc-addno__peer">
            {{ peerName }}
            <span class="nc-addno__peer-nc">{{ t('friendProfile.ncLabel') }}{{ peerNC }}</span>
          </span>
          <button class="nc-btn nc-btn--secondary nc-btn--sm nc-addno__add" @click="step = 'compose'">{{ t('friend.add.cta') }}</button>
        </div>
      </div>
      <p class="nc-hint">{{ t('friend.nc.addHint') }}</p>
    </div>

    <!-- ③ 发送申请：画布 #friend-add 的 .profile-hero + .cellgrp + .btn-solid -->
    <div v-else-if="step === 'compose'" class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-profile-hero">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="peer?.avatar" :src="peer.avatar" :alt="peerName" />
          <template v-else>{{ peerName.slice(0, 1) }}</template>
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ peerName }}</div>
          <div class="nc-profile-hero__id">{{ t('friendProfile.ncLabel') }}{{ peerNC }}</div>
        </div>
      </div>

      <!-- 画布 .cellgrp：两行「备注名（可选）」「留言」，右对齐占位文字 -->
      <div class="nc-cellgrp">
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('friend.add.remark') }}</span>
          <input v-model="remark" class="nc-cell__input" :placeholder="t('friend.nc.remarkPlaceholder')" maxlength="20" />
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('friend.add.message') }}</span>
          <input v-model="greeting" class="nc-cell__input" :placeholder="t('friend.nc.greetingPlaceholder')" maxlength="50" @keyup.enter="send" />
        </div>
      </div>
      <p class="nc-hint nc-u-mb-3">{{ t('friend.nc.remarkHint', { device: t('grant.thisDevice') }) }}</p>

      <p v-if="error" class="nc-hint nc-warn nc-u-mb-3">{{ error }}</p>
      <button class="nc-btn nc-btn--primary nc-btn--block nc-btn--lg" :disabled="busy" @click="send">
        {{ busy ? t('friend.wait.busy') : t('friend.add.send') }}
      </button>
      <p class="nc-hint">{{ t('friend.wait.boundary') }}</p>
    </div>

    <!-- ④ 申请已发出：画布 #friend-pending 的 .result-big -->
    <div v-else class="nc-page__body nc-page__scroll nc-u-p-4">
      <div class="nc-result">
        <svg class="nc-result__ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <div class="nc-result__title">{{ t('friend.wait.title') }}</div>
        <div class="nc-result__sub">{{ t('friend.wait.desc') }}<br />{{ t('friend.wait.soft') }}</div>
      </div>
      <button class="nc-btn nc-btn--secondary nc-btn--block nc-btn--lg" @click="router.push('/messages')">{{ t('friend.wait.back') }}</button>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .nc-input：高 46、radius 9、描边 --row-line、15 号 */
.nc-addno__input {
  height: 46px;
  min-height: 46px;
  margin-bottom: 12px;
  padding: 0 14px;
  border-radius: 12px;
  border-color: var(--row-line);
  font-size: calc(15px * var(--font-scale));
}

.nc-adderr { margin-top: 14px; padding: 14px; border: 1px solid color-mix(in srgb, var(--danger) 32%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--danger) 6%, transparent); }
.nc-adderr__title { font-size: calc(15px * var(--font-scale)); font-weight: 600; color: var(--danger); }
.nc-adderr__desc { margin: 6px 0 0; font-size: calc(14px * var(--font-scale)); line-height: 1.6; color: var(--text); }
.nc-adderr__hint { margin: 6px 0 0; font-size: calc(12px * var(--font-scale)); line-height: 1.6; color: var(--text-secondary); }

/* 查找结果行：名字下面挂一行 NC号（画布 12 号 --text-3） */
.nc-addno__row { min-height: 62px; }
.nc-addno__peer { display: flex; flex-direction: column; gap: 4px; }
.nc-addno__peer-nc { font-size: calc(12px * var(--font-scale)); font-weight: 400; color: var(--text-tertiary); }

/* 画布 .result-big：居中、padding 46 20、图标 64、标题 18-600、说明 14-1.7 */
.nc-result { text-align: center; padding: 46px 20px; }
.nc-result__ico { width: 64px; height: 64px; margin: 0 auto 16px; display: block; color: var(--primary); }
.nc-result__title { font-size: calc(18px * var(--font-scale)); font-weight: 600; color: var(--text); }
.nc-result__sub { margin-top: 8px; font-size: calc(14px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }

.nc-form-hint { font-size: calc(13px * var(--font-scale)); color: var(--text-tertiary); }
.nc-field, .nc-input { border-radius: 8px; }

/* 批次2视觉接线 */</style>

