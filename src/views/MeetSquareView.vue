<script setup lang="ts">
// 遇见 · 广场（E-D / v1.1）：头像/文字区进名片，右侧按钮直接打招呼；返回保留滚动位置。
import NcIcon from '../components/NcIcon.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import { areaShort } from '../core/meet-area'
import { getKV, setKV } from '../core/db'
import MeetPrivacyModal from '../components/MeetPrivacyModal.vue'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const loading = ref(true)
const refreshing = ref(false)
const tipOpen = ref(false)
const privacyOpen = ref(false)
const toast = ref('')
const scrollEl = ref<HTMLElement | null>(null)
let touchY = 0

const area = computed(() => store.meetArea || '')
const areaLabel = computed(() => `${areaShort(area.value) || area.value} · ${store.meetCards.length} ${t('meet.square.peopleUnit')}`)
const online = computed(() => store.meetStatus?.status === 'online')
const badge = computed(() => store.meetBadge?.total || 0)
const offline = computed(() => relay.getStatus() === 'offline')

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

async function load() {
  try { privacyOpen.value = (await getKV<string>('meet:privacy-ack')) !== '1' }
  catch { privacyOpen.value = true }
  await store.meetRefresh()
  tipOpen.value = !(await store.meetTipSeen())
}

function acknowledgePrivacy() {
  privacyOpen.value = false
  void setKV('meet:privacy-ack', '1').catch(() => {})
}

onMounted(async () => {
  await load()
  loading.value = false
  await nextTick()
  const top = Number(sessionStorage.getItem('meet-square-scroll') || 0)
  if (scrollEl.value && top > 0) scrollEl.value.scrollTop = top
})

onBeforeRouteLeave(() => {
  if (scrollEl.value) sessionStorage.setItem('meet-square-scroll', String(scrollEl.value.scrollTop))
})
onBeforeUnmount(() => {
  if (scrollEl.value) sessionStorage.setItem('meet-square-scroll', String(scrollEl.value.scrollTop))
})

function saveScroll() {
  if (scrollEl.value) sessionStorage.setItem('meet-square-scroll', String(scrollEl.value.scrollTop))
}

async function refresh() {
  if (refreshing.value) return
  refreshing.value = true
  saveScroll()
  try {
    await store.meetRefresh()
    const top = scrollEl.value?.scrollTop || 0
    await nextTick()
    if (scrollEl.value) scrollEl.value.scrollTop = top
  } catch { flash(t('meet.square.network')) }
  finally { refreshing.value = false }
}

function onTouchStart(e: TouchEvent) { touchY = e.touches[0]?.clientY || 0 }
function onTouchEnd(e: TouchEvent) {
  const y = e.changedTouches[0]?.clientY || 0
  if ((scrollEl.value?.scrollTop || 0) <= 0 && y - touchY > 60) void refresh()
}

async function dismissTip() {
  tipOpen.value = false
  await store.markMeetTipSeen()
}

function openProfile(tempPub: string) {
  saveScroll()
  router.push({ path: `/meet/u/${tempPub}`, query: { from: 'square' } })
}
function hello(tempPub: string, alias: string) {
  router.push({ path: `/hello/${tempPub}`, query: { from: 'meet', name: alias } })
}
</script>

<template>
  <section class="nc-page nc-page--list nc-meet-square">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.push('/me')">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="nc-header__title">{{ t('meet.square.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div v-if="refreshing" class="nc-meet-square__bar"></div>
    <div v-if="offline" class="nc-meet-square__net">{{ t('meet.square.network') }}</div>

    <div v-if="!online" class="nc-meet-square__offline">
      <span>{{ t('meet.square.offline') }}</span>
      <button class="nc-btn nc-btn--primary nc-btn--sm" @click="router.push('/meet/setup')">{{ t('meet.square.goOnline') }}</button>
    </div>

    <!-- #1093：页眉不放图标；收件箱 / 刷新 改为地区行内的文字按钮 -->
    <div class="nc-meet-square__area">
      <span>{{ loading ? t('common.loading') : areaLabel }}</span>
      <span class="nc-meet-square__acts">
        <button type="button" class="nc-meet-square__act" @click="router.push('/meet/hellos')">{{ t('meet.setup.inbox') }}<span v-if="badge" class="nc-meet-badge">{{ badge > 99 ? '99+' : badge }}</span></button>
        <button type="button" class="nc-meet-square__act" :disabled="refreshing" @click="refresh">{{ t('common.refresh') }}</button>
      </span>
    </div>

    <div v-if="tipOpen" class="nc-meet-square__tip">
      <span>{{ t('meet.square.tip') }}</span>
      <button type="button" :aria-label="t('aria.close')" @click="dismissTip">×</button>
    </div>

    <div
      v-if="!loading"
      ref="scrollEl"
      class="nc-page__body nc-page__scroll nc-meet-square__list"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd"
    >
      <div v-if="!store.meetCards.length" class="nc-meet-square__empty">
        <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="m15 9-4 4-2-2"/></svg>
        <p>{{ t('meet.square.empty') }}</p>
        <button class="nc-btn nc-btn--ghost" @click="router.push('/me/qr')">{{ t('meet.square.invite') }}</button>
      </div>

      <div v-else class="nc-meet-square__cards">
        <article v-for="c in store.meetCards" :key="c.tempPub" class="nc-meet-card" @click="openProfile(c.tempPub)">
          <span class="nc-avatar nc-meet-card__avatar">
            <img v-if="c.avatar" :src="c.avatar" :alt="c.alias" />
            <template v-else>{{ c.alias.slice(0, 1) }}</template>
          </span>
          <div class="nc-meet-card__body">
            <div class="nc-meet-card__name">{{ c.alias }}</div>
            <div v-if="c.bio" class="nc-meet-card__bio">{{ c.bio }}</div>
            <div v-if="c.tags.length" class="nc-meet-card__tags">
              <span v-for="tag in c.tags" :key="tag">{{ tag }}</span>
            </div>
          </div>
          <button type="button" class="nc-meet-card__hello" @click.stop="hello(c.tempPub, c.alias)">{{ t('meet.square.hello') }}</button>
        </article>
      </div>

      <p class="nc-meet-square__footer">{{ t('meet.square.footer') }}</p>
    </div>

    <MeetPrivacyModal v-if="privacyOpen" @acknowledge="acknowledgePrivacy" />

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.nc-meet-square__inbox { position: relative; }
.nc-meet-badge { position: absolute; top: 4px; right: 2px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--primary); color: var(--on-primary); font-size: calc(10px * var(--font-scale)); line-height: 16px; text-align: center; }
.nc-meet-square__bar { flex: none; height: 2px; background: var(--primary); }
.nc-meet-square__net { flex: none; padding: 6px var(--space-4); background: var(--danger-soft); color: var(--danger-ink); font-size: var(--font-xs); text-align: center; }
.nc-meet-square__offline { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); margin: var(--space-3) var(--space-4) 0; padding: var(--space-3); border-radius: var(--radius-sm); background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-sm); }
.nc-meet-square__area { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: var(--space-2) var(--space-4); background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-xs); }
.nc-meet-square__acts { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.nc-meet-square__act { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--primary); font-size: var(--font-xs); font-family: inherit; padding: 4px 6px; cursor: pointer; }
.nc-meet-square__act:disabled { opacity: .5; }
.nc-meet-square__act .nc-meet-badge { position: static; }
.nc-meet-square__tip { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); margin: var(--space-3) var(--space-4) 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: var(--primary-wash); color: var(--primary); font-size: var(--font-xs); }
.nc-meet-square__tip button { border: 0; background: transparent; color: var(--primary); font-size: calc(18px * var(--font-scale)); line-height: 1; cursor: pointer; }
.nc-meet-square__list { padding: 0 var(--space-4) var(--space-8); }
.nc-meet-square__cards { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-3); }
.nc-meet-card { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--row-line); border-radius: var(--radius-md); background: var(--surface); cursor: pointer; }
.nc-meet-card__avatar { width: 48px; height: 48px; flex: none; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface-tint); color: var(--text-secondary); font-size: var(--font-md); }
.nc-meet-card__avatar img { width: 100%; height: 100%; object-fit: cover; }
.nc-meet-card__body { flex: 1; min-width: 0; }
.nc-meet-card__name { font-size: var(--font-md); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-meet-card__bio { color: var(--text-tertiary); font-size: var(--font-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; }
.nc-meet-card__tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.nc-meet-card__tags span { padding: 1px 7px; border-radius: 999px; background: var(--primary-soft); color: var(--primary); font-size: calc(11px * var(--font-scale)); }
.nc-meet-card__hello { flex: none; padding: 6px 10px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-secondary); font-size: var(--font-xs); cursor: pointer; }
.nc-meet-card__hello:active { background: var(--surface-tint); }
.nc-meet-square__empty { display: flex; flex-direction: column; align-items: center; gap: var(--space-3); padding: var(--space-8) 0; color: var(--text-tertiary); font-size: var(--font-sm); }
.nc-meet-square__footer { margin: var(--space-4) 0 0; text-align: center; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); }
</style>
