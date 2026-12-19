<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 输入身份码 · 画布 #identity-input（01 篇 S07）
// h2 21「输入身份码」、说明 14、主路径「粘贴身份码」+ 粘贴框、12 个带灰序号 1–12 的空框、
// 主按钮「接入身份」。画布口径：整段粘贴自动切 12 词、顺序左上→右下；错误词高亮红框 + 「第 N 词」提示。
// 12 词一律走 i18n 的 identityCode（formatIdentityCode）拼接与显示，绝不进 t()。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import { restoreFromPhrase } from '../core/identity'
import { useAppStore } from '../stores/app'
import { splitIdentityCode, normalizeWord } from '../i18n/identityCode'
import { WORDLIST } from '../core/mnemonic'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t, locale, identityCode } = useI18n()

const SLOTS = Array.from({ length: 12 }, (_, i) => i + 1)
const KNOWN = new Set(WORDLIST.map(w => w.toLowerCase()))
// 译文含 <strong>：按标记切段插值，禁 v-html
const honestParts = computed(() => t('common.honest.contactsSynced').split(/<\/?strong>/))

const phrase = ref('')
const busy = ref(false)
const error = ref('')
const toast = ref('')
const badIndex = ref(0)

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 2600) }

/** 已输入的词：空格/换行/全角空格都算分隔，最多取 12 个填序号格 */
const words = computed(() => splitIdentityCode(phrase.value).slice(0, 12))

/** 词表外的第一个词（1 基序号），用于红框 + 「第 N 词」提示 */
function firstUnknownIndex(list: readonly string[]): number {
  for (let i = 0; i < list.length; i++) {
    if (!KNOWN.has(normalizeWord(list[i]).toLowerCase())) return i + 1
  }
  return 0
}

async function paste() {
  try {
    const text = await navigator.clipboard.readText()
    if (!text.trim()) { flash(t('common.clipboard.empty')); return }
    phrase.value = text.trim()
    error.value = ''; badIndex.value = 0
  } catch {
    flash(t('common.clipboard.blocked'))
  }
}

async function access() {
  const list = splitIdentityCode(phrase.value)
  badIndex.value = 0
  error.value = ''
  if (list.length !== 12) {
    error.value = t('identity.input.wordCount', { n: list.length })
    return
  }
  const bad = firstUnknownIndex(list)
  if (bad) {
    badIndex.value = bad
    error.value = t('identity.input.badWord', { n: bad })
    return
  }
  busy.value = true
  try {
    await restoreFromPhrase(identityCode(list))
    await store.init()
    store.startListening()
    // 本会话已用身份码验证过本人，绕过刷脸门禁
    sessionStorage.setItem('nochat_face_bypass', '1')
    const backup = await store.restoreBackup()
    if (backup) {
      flash(backup.groups
        ? t('identity.input.restoredBoth', { contacts: backup.contacts, groups: backup.groups })
        : t('identity.input.restoredContacts', { contacts: backup.contacts }))
      setTimeout(() => router.replace('/messages'), 1400)
    } else {
      router.replace('/messages')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('identity.input.unrecognized')
  } finally { busy.value = false }
}

/** 扫码页跳过来时带着已识别的文本，直接填好 */
onMounted(() => {
  const q = route.query.code
  if (typeof q === 'string' && q.trim()) phrase.value = q.trim()
})
onUnmounted(() => { phrase.value = '' })
</script>

<template>
  <section class="nc-page nc-page--list">
    <div class="nc-page__body nc-page__scroll nc-subpage">
      <button class="nc-icon-btn nc-subpage__back" aria-label="返回" @click="router.back()">
        <NcIcon name="arrow-left" :size="20" />
      </button>

      <h2 class="nc-subpage__h2">{{ t('identity.import.manual') }}</h2>
      <div class="nc-subpage__lead">{{ t('identity.input.lead') }}</div>

      <button class="nc-paste-btn" @click="paste">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="3" width="8" height="4" rx="1.5"/><path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"/></svg>
        {{ t('identity.import.paste') }}
      </button>

      <textarea v-model="phrase" class="nc-paste-box" rows="3"
        :placeholder="t('identity.input.pastePlaceholder')"
        autocomplete="off" spellcheck="false"></textarea>

      <!-- 12 个序号格：填了几个就亮几个，灰序号是画布口径 -->
      <div class="nc-phrase-grid">
        <div v-for="n in SLOTS" :key="n" class="nc-phrase-grid__w"
          :class="{ 'nc-phrase-grid__w--on': words[n - 1], 'nc-phrase-grid__w--bad': badIndex === n }">
          <template v-if="words[n - 1]">{{ words[n - 1] }}</template>
          <template v-else>{{ n }}</template>
        </div>
      </div>

      <p v-if="error" class="nc-hint nc-warn">{{ error }}</p>

      <button class="btn-main" :disabled="busy" @click="access">
        {{ busy ? t('identity.input.connecting') : t('identity.import.submit') }}
      </button>

      <!-- 诚实边界：接上以后通讯录会跟过来，聊天记录不会 -->
      <div class="nc-honest nc-u-mt-5">
        <p class="nc-honest__lead">{{ t('common.honest.lead') }}</p>
        <p>{{ honestParts[0] }}<strong>{{ honestParts[1] }}</strong>{{ honestParts[2] }}</p>
        <p>{{ t('common.honest.loseWarning') }}</p>
      </div>
    </div>
    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .subpage：底 --list-bg、padding 22 24 30；返回箭头 26 */
.nc-subpage { flex: 1; overflow-y: auto; }
.nc-subpage__back {
  align-self: flex-start; width: 26px; height: 26px; padding: 0;
  color: var(--text-secondary); background: transparent; border: 0; cursor: pointer;
}
/* 画布 .phrase-grid.input-grid：margin-bottom 12 */
.nc-phrase-grid { margin-bottom: 12px; }
/* 错误词红框（画布口径：错误词高亮 + 第 N 词提示） */
.nc-phrase-grid__w--bad {
  color: var(--danger); border-color: var(--danger);
  background: var(--danger-soft); font-weight: 600;
}

/* 画布 .subpage .btn-main：底 --brand、radius 12、padding 15、16-600 */
.btn-main {
  width: 100%; display: block; margin-top: 10px;
  background: var(--primary); color: var(--on-primary);
  border: 0; border-radius: 12px; padding: 15px;
  font-size: var(--font-md); font-weight: 600; text-align: center;
  cursor: pointer; font-family: inherit;
}
.btn-main:disabled { opacity: .55; cursor: default; }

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
</style>
