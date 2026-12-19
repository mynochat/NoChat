<script setup lang="ts">
// 遇见 · 交友设置（E-C / v1.1）：区域只允许预设下拉，绝不读 GPS；名片字段只到区县。
import NcIcon from '../components/NcIcon.vue'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { COUNTRIES, provinceOptionsFor, cityOptionsFor, districtOptionsFor, areaOf4, splitArea4 } from '../core/meet-regions'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const country = ref('中国')
const province = ref('')
const city = ref('')
const district = ref('')
const countryOptions = COUNTRIES
const alias = ref('')
const avatar = ref('')
const bio = ref('')
const tags = ref<string[]>([])
const tagDraft = ref('')
const toast = ref('')
const busy = ref(false)
const avatarInput = ref<HTMLInputElement | null>(null)
const privacyOpen = ref(false)
const confirmAction = ref<'' | 'revoke' | 'close'>('')

const status = computed(() => store.meetStatus)
const online = computed(() => status.value?.status === 'online')
const expired = computed(() => status.value?.status === 'expired')
const hasCard = computed(() => !!status.value?.card)
const badge = computed(() => store.meetBadge?.total || 0)
const provinceOptions = computed(() => provinceOptionsFor(country.value))
const cityOptions = computed(() => cityOptionsFor(country.value, province.value))
const districtOptions = computed(() => districtOptionsFor(country.value, province.value, city.value))
const area = computed(() => areaOf4(country.value, province.value, city.value, district.value))
const canPublish = computed(() => !!area.value && !!alias.value.trim())

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

onMounted(async () => {
  await store.meetRefresh()
  const s = splitArea4(store.meetArea || '')
  country.value = s.country || '中国'
  province.value = s.province
  city.value = s.city
  district.value = s.district
  // 旧存量（如 中国-浙江省-Anji 拼音城市）不在新选项里就清空，让用户重选
  if (city.value && !cityOptions.value.includes(city.value)) { city.value = ''; district.value = '' }
  const card = status.value?.card
  if (card) {
    alias.value = card.alias
    avatar.value = card.avatar
    bio.value = card.bio
    tags.value = [...card.tags]
  }
  privacyOpen.value = !(await store.meetPrivacySeen())
})

function pickCountry() {
  province.value = ''
  city.value = ''
  district.value = ''
}
function pickProvince() {
  city.value = ''
  district.value = ''
}
function pickCity() { district.value = '' }

function acceptPrivacy() {
  privacyOpen.value = false
  void store.markMeetPrivacySeen()
}

function addTag() {
  const v = tagDraft.value.trim().slice(0, 12)
  if (!v) return
  if (tags.value.length >= 5) { flash(t('meet.setup.tagsMax')); return }
  if (!tags.value.includes(v)) tags.value.push(v)
  tagDraft.value = ''
}
function removeTag(tag: string) { tags.value = tags.value.filter(x => x !== tag) }

async function onAvatar(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result || ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(file)
  }).catch(() => '')
  if (!dataUrl) return
  // 缩到 256 方图，避免名片事件过大。
  const img = new Image()
  img.onload = () => {
    const size = 256
    const canvas = document.createElement('canvas')
    canvas.width = size; canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) { avatar.value = dataUrl; return }
    const scale = Math.min(img.width / size, img.height / size)
    const w = img.width / scale, h = img.height / scale
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
    avatar.value = canvas.toDataURL('image/jpeg', 0.8)
  }
  img.onerror = () => { avatar.value = dataUrl }
  img.src = dataUrl
}

async function publish() {
  if (busy.value) return
  if (!area.value) { flash(t('meet.setup.needArea')); return }
  if (!alias.value.trim()) { flash(t('meet.setup.needAlias')); return }
  busy.value = true
  try {
    const ok = await store.meetPublish({ alias: alias.value.trim(), avatar: avatar.value, bio: bio.value.trim(), tags: tags.value, area: area.value })
    if (!ok) { flash(t('meet.setup.fail')); return }
    flash(hasCard.value ? t('meet.setup.updated') : t('meet.setup.onlineOk', { area: area.value.split('-').slice(-1)[0] }))
    setTimeout(() => router.push('/meet'), 350)
  } catch { flash(t('meet.setup.fail')) }
  finally { busy.value = false }
}

function askRevoke() { confirmAction.value = 'revoke' }
function askClose() { confirmAction.value = 'close' }

async function doConfirm() {
  const action = confirmAction.value
  confirmAction.value = ''
  if (!action) return
  try {
    const ok = action === 'revoke' ? await store.meetRevoke() : await store.meetClose()
    if (!ok) { flash(t('meet.setup.failAction')); return }
    flash(action === 'revoke' ? t('meet.setup.revoked') : t('meet.setup.closed'))
    setTimeout(() => router.push('/me'), 350)
  } catch { flash(t('meet.setup.failAction')) }
}
</script>

<template>
  <section class="nc-page nc-page--form nc-meet-setup">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.back()">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="nc-header__title">{{ t('meet.setup.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div v-if="expired" class="nc-meet-setup__expired">
      {{ t('meet.setup.expiredBanner') }}
      <span v-if="status?.activeChats" class="nc-meet-setup__expired-sub">{{ t('meet.setup.chatNotice', { n: status.activeChats }) }}</span>
    </div>

    <div class="nc-page__body nc-page__scroll nc-meet-setup__body">
      <!-- #1093：页眉不放图标；收件箱入口改为页内行 -->
      <button
        v-if="badge || status?.activeChats || status?.pendingHellos"
        type="button"
        class="nc-meet-setup__inboxrow"
        @click="router.push('/meet/hellos')"
      >
        <span class="nc-meet-setup__inboxrow-label">{{ t('meet.setup.inbox') }}</span>
        <span v-if="badge" class="nc-meet-badge">{{ badge > 99 ? '99+' : badge }}</span>
        <NcIcon name="chevron-right" :size="14" />
      </button>
      <section class="nc-meet-setup__block">
        <h2 class="nc-meet-setup__h">{{ t('meet.setup.location') }}</h2>
        <div class="nc-meet-setup__selects">
          <select v-model="country" class="nc-input" aria-label="国家" @change="pickCountry">
            <option value="">国家</option>
            <option v-for="c in countryOptions" :key="c" :value="c">{{ c }}</option>
          </select>
          <select v-model="province" class="nc-input" aria-label="省份/州" :disabled="!country" @change="pickProvince">
            <option value="">省份/州</option>
            <option v-for="p in provinceOptions" :key="p" :value="p">{{ p }}</option>
          </select>
          <select v-model="city" class="nc-input" aria-label="城市" :disabled="!province" @change="pickCity">
            <option value="">城市</option>
            <option v-for="c in cityOptions" :key="c" :value="c">{{ c }}</option>
          </select>
          <select v-model="district" class="nc-input" aria-label="区县" :disabled="!city || !districtOptions.length">
            <option value="">区县</option>
            <option v-for="d in districtOptions" :key="d" :value="d">{{ d }}</option>
          </select>
        </div>
        <p class="nc-hint">{{ t('meet.setup.locationHint') }}</p>
      </section>

      <section class="nc-meet-setup__block">
        <h2 class="nc-meet-setup__h">{{ t('meet.setup.profile') }}</h2>
        <div class="nc-meet-setup__avatar-row">
          <label class="nc-meet-setup__avatar">
            <img v-if="avatar" :src="avatar" :alt="t('meet.setup.profile')" />
            <svg v-else width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c0-4 3.4-7 7.5-7s7.5 3 7.5 7"/></svg>
            <input ref="avatarInput" type="file" accept="image/*" @change="onAvatar" />
          </label>
          <div class="nc-meet-setup__avatar-tip">
            <p>{{ t('meet.setup.avatarHint') }}</p>
            <button type="button" class="nc-meet-setup__pick" @click="avatarInput?.click()">{{ t('meet.setup.pickAvatar') }}</button>
          </div>
        </div>

        <input v-model="alias" class="nc-input" maxlength="24" :placeholder="t('meet.setup.aliasPlaceholder')" />
        <textarea v-model="bio" class="nc-input nc-meet-setup__bio" maxlength="60" :placeholder="t('meet.setup.bioPlaceholder')"></textarea>

        <div class="nc-meet-setup__tags">
          <span v-for="tag in tags" :key="tag" class="nc-meet-setup__tag">
            {{ tag }}
            <button type="button" :aria-label="t('common.delete')" @click="removeTag(tag)">×</button>
          </span>
        </div>
        <input
          v-model="tagDraft"
          class="nc-input"
          maxlength="12"
          :placeholder="t('meet.setup.tagPlaceholder')"
          :disabled="tags.length >= 5"
          @keyup.enter="addTag"
        />
        <p v-if="tags.length >= 5" class="nc-hint">{{ t('meet.setup.tagsMax') }}</p>
      </section>

      <section class="nc-meet-setup__block">
        <button
          class="nc-btn nc-btn--primary nc-btn--block"
          :class="{ 'nc-btn--muted': !canPublish }"
          :disabled="busy"
          @click="publish"
        >{{ busy ? t('common.loading') : (hasCard ? t('meet.setup.update') : t('meet.setup.online')) }}</button>
        <button v-if="hasCard && (online || expired)" type="button" class="nc-meet-setup__link" @click="askRevoke">{{ t('meet.setup.revoke') }}</button>
        <button v-if="hasCard" type="button" class="nc-meet-setup__link nc-meet-setup__link--danger" @click="askClose">{{ t('meet.setup.close') }}</button>
      </section>
    </div>

    <div v-if="privacyOpen" class="nc-modal-scrim">
      <div class="nc-modal">
        <h2 class="nc-modal__title">{{ t('meet.setup.privacyTitle') }}</h2>
        <ul class="nc-meet-privacy">
          <li><NcIcon name="check" :size="16" /><span>{{ t('meet.setup.privacy1') }}</span></li>
          <li><NcIcon name="check" :size="16" /><span>{{ t('meet.setup.privacy2') }}</span></li>
          <li><NcIcon name="check" :size="16" /><span>{{ t('meet.setup.privacy3') }}</span></li>
        </ul>
        <button class="nc-btn nc-btn--primary nc-btn--block" @click="acceptPrivacy">{{ t('meet.setup.privacyOk') }}</button>
      </div>
    </div>

    <div v-if="confirmAction" class="nc-modal-scrim" @click.self="confirmAction = ''">
      <div class="nc-modal">
        <p class="nc-modal__text">{{ confirmAction === 'revoke' ? t('meet.setup.revokeConfirm') : t('meet.setup.closeConfirm') }}</p>
        <div class="nc-modal__actions">
          <button class="nc-btn nc-btn--ghost" @click="confirmAction = ''">{{ t('common.cancel') }}</button>
          <button class="nc-btn nc-btn--primary" @click="doConfirm">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.nc-meet-setup__inboxrow { display: flex; align-items: center; gap: 8px; width: 100%; margin-top: var(--space-4); padding: 12px var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); color: var(--text); font-size: var(--font-sm); font-family: inherit; text-align: left; cursor: pointer; }
.nc-meet-setup__inboxrow-label { flex: 1; min-width: 0; }
.nc-meet-setup__inboxrow .nc-meet-badge { position: static; }
.nc-meet-badge { position: absolute; top: 4px; right: 2px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--primary); color: var(--on-primary); font-size: calc(10px * var(--font-scale)); line-height: 16px; text-align: center; }
.nc-meet-setup__expired { flex: none; margin: var(--space-3) var(--space-4) 0; padding: var(--space-3); border-radius: var(--radius-sm); background: #fff8e5; color: #7a5b00; font-size: var(--font-sm); }
.nc-meet-setup__expired-sub { display: block; margin-top: 4px; color: var(--text-tertiary); font-size: var(--font-xs); }
.nc-meet-setup__body { padding: 0 var(--space-4) var(--space-8); }
.nc-meet-setup__block { margin-top: var(--space-5); }
.nc-meet-setup__h { margin: 0 0 var(--space-3); color: var(--text-secondary); font-size: var(--font-sm); font-weight: 500; }
.nc-meet-setup__selects { display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--space-2); }
.nc-meet-setup__avatar-row { display: flex; align-items: center; gap: var(--space-4); margin-bottom: var(--space-3); }
.nc-meet-setup__avatar { position: relative; width: 72px; height: 72px; border: 1px solid var(--border); border-radius: 16px; overflow: hidden; display: inline-flex; align-items: center; justify-content: center; background: var(--surface-tint); color: var(--text-tertiary); cursor: pointer; }
.nc-meet-setup__avatar img { width: 100%; height: 100%; object-fit: cover; }
.nc-meet-setup__avatar input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.nc-meet-setup__avatar-tip p { margin: 0 0 6px; color: var(--text-tertiary); font-size: var(--font-xs); }
.nc-meet-setup__pick { border: 0; background: transparent; color: var(--primary); font-size: var(--font-xs); cursor: pointer; padding: 0; }
.nc-meet-setup__bio { min-height: 72px; margin-top: var(--space-2); resize: none; }
.nc-meet-setup__tags { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: var(--space-3) 0; }
.nc-meet-setup__tag { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 999px; background: var(--primary-soft); color: var(--primary); font-size: var(--font-xs); }
.nc-meet-setup__tag button { border: 0; background: transparent; color: var(--primary); font-size: calc(14px * var(--font-scale)); line-height: 1; cursor: pointer; }
.nc-meet-setup__link { display: block; margin: var(--space-3) auto 0; border: 0; background: transparent; color: var(--text-secondary); font-size: var(--font-sm); cursor: pointer; }
.nc-meet-setup__link--danger { color: var(--danger); }
.nc-btn--muted { opacity: .55; }
.nc-meet-privacy { margin: var(--space-4) 0 var(--space-5); padding: 0; list-style: none; }
.nc-meet-privacy li { display: flex; gap: var(--space-2); align-items: flex-start; margin-bottom: var(--space-3); color: var(--text-secondary); font-size: var(--font-sm); line-height: 1.5; }
.nc-meet-privacy li :deep(svg) { flex: none; color: var(--primary); margin-top: 1px; }
.nc-modal__title { margin: 0; font-size: var(--font-lg); color: var(--text); text-align: center; }
</style>
