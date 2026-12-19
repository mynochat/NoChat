<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 抄好你的身份码 · 画布 #identity-create（01 篇 S04）
// h2 21「抄好你的身份码」、说明 14-1.7、3×4 词卡、琥珀警告卡（图标 56）、
// 复选「我已经抄好了」、「复制身份码」、主按钮「进入 NoChat」。
// 画布硬口径：未勾选时按钮禁用 + 40% 透明度；复制成功 toast；只此一次展示。
// 12 个词走 i18n 的 formatIdentityCode（identityCode）渲染，**绝不进 t()**。
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import { createIdentity, hasIdentity } from '../core/identity'
import { canCreateIdentity } from '../core/device'
import { setRecoveryConfirmed } from '../core/db'
import { useAppStore } from '../stores/app'

const router = useRouter()
const store = useAppStore()
const { t, locale, identityCode } = useI18n()

const words = ref<string[]>([])
const confirmed = ref(false)
const busy = ref(false)
const error = ref('')
const toast = ref('')

const code = computed(() => identityCode(words.value))
const canEnter = computed(() => confirmed.value && words.value.length === 12 && !busy.value)
// 译文含 <b>：按标记切段插值，禁 v-html
const leadParts = computed(() => t('identity.code.lead').split(/<\/?b>/))

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 2400) }

/** 生成身份并把 12 词留在本页；刷新不重新生成（sessionStorage 兜底） */
async function ensureIdentity() {
  try {
    const kept = sessionStorage.getItem('nochat_pending_phrase')
    if (kept && kept.trim().split(/\s+/).filter(Boolean).length === 12) {
      words.value = kept.trim().split(/\s+/).filter(Boolean)
      return
    }
    // 已经有身份就绝不再生成：再生成一次会顶掉本机身份（旧身份只剩纸上的身份码能找回）
    if (await hasIdentity()) {
      error.value = t('identity.create.existingError')
      return
    }
    const { phrase } = await createIdentity()
    sessionStorage.setItem('nochat_pending_phrase', phrase)
    words.value = phrase.trim().split(/\s+/).filter(Boolean)
    await store.init()
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('identity.create.generateFail')
  }
}

async function copyCode() {
  if (!code.value) return
  try {
    await navigator.clipboard.writeText(code.value)
    flash(t('identity.code.copySuccess'))
  } catch {
    flash(t('identity.code.copyFail'))
  }
}

async function enter() {
  if (!canEnter.value) return
  busy.value = true
  try {
    await setRecoveryConfirmed(true)
    store.recoveryConfirmed = true
    sessionStorage.removeItem('nochat_pending_phrase')
    // 刚抄完自己的身份码，本会话不再要求刷脸
    sessionStorage.setItem('nochat_face_bypass', '1')
    // 冷启时无身份 → App onMounted 不会调用 startListening/announceDevice；这里补上，
    // 否则新用户进入主壳后收不到任何实时消息 / 好友请求 / 来电（页面审查 P0）。
    store.startListening()
    void store.announceDevice().catch(() => { /* 中继未连上不影响本机使用 */ })
    router.replace('/messages')
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('identity.code.enterFail')
  } finally { busy.value = false }
}

// 消费端硬闸（2026-12-15 全局审查）：PC / 平板绝不生成新身份。
const allowed = canCreateIdentity()
onMounted(() => { if (allowed) void ensureIdentity() })
</script>

<template>
  <section class="nc-page nc-page--list">
    <div class="nc-page__body nc-page__scroll nc-subpage">
      <button class="nc-icon-btn nc-subpage__back" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>

      <!-- PC / 平板：不生成身份，只给接入出口 -->
      <template v-if="!allowed">
        <h2 class="nc-subpage__h2">这台电脑不能新建身份</h2>
        <p class="nc-hint nc-u-hint-flush nc-u-mb-4">
          身份只能在手机上创建。这台电脑请用手机扫码接入，或输入 12 词身份码。
        </p>
        <button class="btn-main" @click="router.push('/add-device?role=new')">用手机扫码接入（显示登录码）</button>
        <button class="btn-main btn-main--copy nc-u-mt-3" @click="router.push('/identity/input')">输入 12 词身份码</button>
        <p class="nc-hint nc-u-mt-3">已有 12 个词？直接输入即可接入；通讯录会同步，聊天记录不会。</p>
      </template>

      <template v-else>
      <h2 class="nc-subpage__h2">{{ t('identity.code.title') }}</h2>
      <div class="nc-subpage__lead nc-keep-identity-note">
        {{ leadParts[0] }}<b>{{ leadParts[1] }}</b>{{ leadParts[2] }}
      </div>

      <!-- 3×4 词卡：画布 .phrase-grid，词序左上→右下；未生成时留 12 个空格保版面 -->
      <div class="nc-phrase-grid">
        <div v-for="n in 12" :key="n" class="nc-phrase-grid__w" :class="{ 'nc-phrase-grid__w--on': words[n - 1] }">
          {{ words[n - 1] || '' }}
        </div>
      </div>

      <!-- 琥珀警告卡：图标 56 + 14-700 两行 -->
      <div class="warnbox">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>
        <span>{{ t('identity.code.warn') }}</span>
      </div>


      <label class="confirm-row">
        <input v-model="confirmed" type="checkbox" class="confirm-row__box" />
        <span>{{ t('identity.code.checked') }}</span>
      </label>

      <div class="copy-feedback">{{ toast }}</div>
      <button class="btn-main btn-main--copy" @click="copyCode">{{ t('identity.code.copy') }}</button>
      <button class="btn-main" :class="{ 'btn-main--off': !canEnter }" :disabled="!canEnter" @click="enter">
        {{ busy ? t('identity.code.entering') : t('identity.code.enter') }}
      </button>
      <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>
      </template>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .subpage：底 --list-bg、padding 22 24 30；返回箭头 26、--text-2 */
.nc-subpage { flex: 1; overflow-y: auto; }
.nc-subpage__back {
  align-self: flex-start; width: 26px; height: 26px; padding: 0;
  color: var(--text-secondary); background: transparent; border: 0; cursor: pointer;
}

/* 画布 .warnbox：琥珀软底 + 描边、radius 10、padding 14、居中列、gap 7 */
.warnbox {
  display: flex; flex-direction: column; align-items: center; text-align: center; gap: 7px;
  background: var(--ember-soft); border: 1px solid var(--border);
  border-radius: 12px; padding: 14px; margin-bottom: 18px;
  color: var(--ember-ink); line-height: 1.6;
}
.warnbox svg { width: 56px; height: 56px; flex: 0 0 56px; }
.warnbox span { font-size: calc(14px * var(--font-scale)); font-weight: 700; }

/* 画布 .confirm-row：gap 9、14px、margin-bottom 16；勾选框 19 radius 5 品牌色 */
.confirm-row {
  display: flex; align-items: center; gap: 9px;
  font-size: calc(14px * var(--font-scale)); color: var(--text); margin-bottom: 16px; cursor: pointer;
}
.confirm-row__box {
  width: 19px; height: 19px; flex: 0 0 19px; margin: 0;
  accent-color: var(--primary); cursor: pointer;
}

/* 画布 .copy-feedback：min-height 22、居中、14-600、--green */
.copy-feedback {
  min-height: 22px; text-align: center; font-size: calc(14px * var(--font-scale));
  color: var(--success); font-weight: 600; margin-top: 4px;
}

/* 画布 .subpage .btn-main：底 --brand、radius 12、padding 15、16-600 */
.btn-main {
  width: 100%; display: block; background: var(--primary); color: var(--on-primary);
  border: 0; border-radius: 12px; padding: 15px; margin-top: 10px;
  font-size: var(--font-md); font-weight: 600; text-align: center;
  cursor: pointer; font-family: inherit;
}
.btn-main--copy { margin-top: 0; }
/* 画布 .enter-btn：未勾选 40% 透明 */
.btn-main--off { opacity: .4; cursor: default; }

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

.nc-subpage { padding: 24px 16px; }
.nc-phrase-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.nc-phrase-grid__w { min-height: 48px; border-radius: 8px; background: var(--bg-subtle); color: var(--text); }
.nc-phrase-grid__w--on { background: var(--primary); color: var(--on-primary); }
</style>
