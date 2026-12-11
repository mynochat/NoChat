<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { inviteUrl } from '../core/config'
import { makeQr } from '../core/qr'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t, locale } = useI18n()
const myName = ref('')
const myCardJson = ref('')
const qrDataUrl = ref('')
const inviteLink = ref('')
const peerInput = ref('')
const greeting = ref('')
const ncInput = ref('')
const ncGreeting = ref('')
const ncBusy = ref(false)
const ncResult = ref('')
const toast = ref('')
const result = ref('')
const busy = ref(false)
let nameTimer: number | undefined

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

function copy(text: string, okMsg: string) {
  navigator.clipboard.writeText(text).then(() => flash(okMsg)).catch(() => flash(t('about.repo.copyFailed')))
}

async function loadCard() {
  try {
    const card = JSON.stringify(await store.myCard(myName.value.trim() || t('me.title')))
    myCardJson.value = card
    inviteLink.value = inviteUrl(card)
    qrDataUrl.value = await makeQr(inviteLink.value, { width: 320, margin: 2 })
  } catch { flash(t('qr.buildFail')) }
}

function onNameInput() {
  if (nameTimer) clearTimeout(nameTimer)
  nameTimer = window.setTimeout(() => { void loadCard() }, 300)
}

// 完整链接里取 c= 里的名片码；不是链接就按裸名片码处理
function extractCardJson(input: string): string {
  const text = input.trim()
  if (/^(https?:\/\/|#)/i.test(text) || text.includes('?c=')) {
    const q = text.indexOf('?')
    if (q < 0) throw new Error('no-card')
    const code = new URLSearchParams(text.slice(q + 1).split('#')[0]).get('c')
    if (!code) throw new Error('no-card')
    return code
  }
  return text
}

// 先做基本结构校验，签名验真交给 store.sendFriendRequest
function checkCardShape(json: string) {
  const card = JSON.parse(json) as { p?: { pubkey?: string; xpub?: string } }
  if (!card?.p?.pubkey || !card.p.xpub) throw new Error('bad-card')
}

async function send() {
  if (!peerInput.value.trim()) { flash(t('friend.add.pasteRequired')); return }
  result.value = ''
  ncResult.value = ''
  let code: string
  try {
    code = extractCardJson(peerInput.value)
    checkCardShape(code)
  } catch {
    flash(t('friend.invite.bad'))
    return
  }
  busy.value = true
  try {
    const peer = await store.sendFriendRequest(code, greeting.value.trim())
    result.value = peer.displayName
      ? t('invite.done', { name: peer.displayName })
      : t('friend.request.waiting')
    flash(t('friend.request.waiting'))
  } catch {
    flash(t('friend.request.fail'))
  } finally { busy.value = false }
}

async function sendByNC() {
  if (!ncInput.value.trim()) { flash(t('friend.nc.required')); return }
  result.value = ''
  ncResult.value = ''
  ncBusy.value = true
  try {
    await store.addByNCNumber(ncInput.value.trim(), ncGreeting.value.trim())
    ncResult.value = t('friend.request.waiting')
    flash(t('friend.request.waiting'))
  } catch (e) {
    ncResult.value = ''
    const msg = e instanceof Error ? e.message : ''
    flash(msg.includes('没找到') ? t('friend.nc.noResult') : t('invite.networkError'))
  } finally { ncBusy.value = false }
}

onMounted(loadCard)
</script>

<template>
  <section class="nc-page nc-page--form nc-page--add-friend">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m15 5-7 7 7 7"/></svg>
      </button>
      <span class="nc-header__title">{{ t('friend.add.title') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll nc-u-p-4">
      <h2 class="nc-add__section-title">{{ t('friend.invite.title') }}</h2>
      <div class="nc-card nc-u-center">
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3" v-html="t('friend.invite.hintShort')"></p>
        <input v-model="myName" class="nc-input" :placeholder="t('friend.invite.nickPlaceholder')"
          @input="onNameInput" @change="loadCard" @keyup.enter="loadCard" />
        <div class="nc-qr nc-u-mt-4">
          <img v-if="qrDataUrl" :src="qrDataUrl" :alt="t('friend.invite.qrAlt')" />
        </div>
        <button class="nc-btn nc-btn--secondary nc-btn--block nc-u-mt-4"
          :disabled="!inviteLink" @click="copy(inviteLink, t('friend.invite.linkCopied'))">{{ t('friend.invite.copyLink') }}</button>
      </div>

      <h2 class="nc-add__section-title nc-u-mt-5">{{ t('friend.add.others') }}</h2>
      <div class="nc-card">
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">{{ t('friend.add.pasteHint') }}</p>
        <div class="nc-field">
          <label class="nc-label">{{ t('friend.add.cardLabel') }}</label>
          <textarea v-model="peerInput" class="nc-textarea" :placeholder="t('friend.add.pastePlaceholder')"></textarea>
        </div>
        <div class="nc-field">
          <label class="nc-label">{{ t('friend.add.whoLabel') }}</label>
          <input v-model="greeting" class="nc-input" :placeholder="t('invite.greeting.placeholder')" maxlength="60" />
        </div>
        <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="busy" @click="send">
          {{ busy ? t('friend.wait.busy') : t('friend.add.sendRequest') }}
        </button>
        <p v-if="result" class="nc-hint nc-u-success">{{ result }}</p>
        <p class="nc-hint nc-add__safe">{{ t('friend.safety') }}</p>
      </div>

      <h2 class="nc-add__section-title nc-u-mt-5">{{ t('friend.byNC.title') }}</h2>
      <div class="nc-card">
        <p class="nc-hint nc-u-hint-flush nc-u-mb-3">{{ t('friend.byNC.hint') }}</p>
        <div class="nc-field">
          <label class="nc-label">{{ t('friend.byNC.label') }}</label>
          <input v-model="ncInput" class="nc-input" :placeholder="t('friend.byNC.placeholder')" maxlength="32"
            @keyup.enter="sendByNC" />
        </div>
        <div class="nc-field">
          <label class="nc-label">{{ t('friend.add.whoLabel') }}</label>
          <input v-model="ncGreeting" class="nc-input" :placeholder="t('invite.greeting.placeholder')" maxlength="60" />
        </div>
        <button class="nc-btn nc-btn--primary nc-btn--block" :disabled="ncBusy" @click="sendByNC">
          {{ ncBusy ? t('friend.nc.searching') : t('friend.sendFriendRequest') }}
        </button>
        <p v-if="ncResult" class="nc-hint nc-u-success">{{ ncResult }}</p>
        <p class="nc-hint nc-add__safe">{{ t('friend.nc.tip') }}</p>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>
