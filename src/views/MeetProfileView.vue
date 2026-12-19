<script setup lang="ts">
// 遇见 · 名片详情（E-G / v1.1）：整页只读本地缓存，不新增网络请求。
// 字段白名单：化名/头像/一句话/标签/区域/剩余时间；永不显示真实昵称、NC 号、共同好友、在线状态、精确位置。
import NcIcon from '../components/NcIcon.vue'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import { remainingLabel, type MeetProfile } from '../core/meet'
import { areaShort } from '../core/meet-area'
import { useI18n } from '../i18n/composables/useI18n'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const tempPub = computed(() => String(route.params.tempPub || ''))
const profile = ref<MeetProfile | null>(null)
const loading = ref(true)
const chatExists = ref(false)
const helloState = ref<'none' | 'sent' | 'replied'>('none')
const toast = ref('')
const offline = computed(() => relay.getStatus() === 'offline')

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

onMounted(async () => {
  try {
    profile.value = (await store.meetProfile(tempPub.value)) || null
    chatExists.value = !!(await store.meetGetChat(tempPub.value))
    helloState.value = await store.meetHelloState(tempPub.value)
  } catch { profile.value = null }
  loading.value = false
})

const commonTags = computed(() => {
  const mine = store.meetStatus?.card?.tags || []
  const theirs = profile.value?.tags || []
  return theirs.filter(tag => mine.includes(tag))
})
const infoLine = computed(() => {
  if (!profile.value) return ''
  return [areaShort(profile.value.area), remainingLabel(profile.value)].filter(Boolean).join(' · ')
})
const cta = computed<{ label: string; disabled: boolean }>(() => {
  if (chatExists.value || helloState.value === 'replied') return { label: t('meet.profile.continue'), disabled: false }
  if (helloState.value === 'sent') return { label: t('meet.profile.sent'), disabled: true }
  return { label: t('meet.profile.sayHello'), disabled: false }
})

function goHello() {
  if (!profile.value) return
  router.push({ path: `/hello/${profile.value.tempPub}`, query: { from: 'meet', name: profile.value.alias } })
}
function goChat() {
  if (!profile.value) return
  router.push(`/meet/chat/${profile.value.tempPub}`)
}
function back() {
  if (window.history.length > 1) router.back()
  else router.replace('/meet')
}
async function hidePerson() {
  if (!profile.value) return
  if (!window.confirm(t('meet.profile.hideConfirm'))) return
  await store.meetForget(profile.value.tempPub)
  flash(t('meet.profile.hidden'))
  setTimeout(() => router.replace('/meet'), 350)
}
</script>

<template>
  <section class="nc-page nc-page--form nc-meet-profile">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="back">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="nc-header__title">{{ t('meet.profile.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div v-if="offline" class="nc-meet-profile__net">{{ t('meet.profile.network') }}</div>

    <div class="nc-page__body nc-page__scroll nc-meet-profile__body">
      <!-- 骨架：头像 96 + 文字行 -->
      <div v-if="loading" class="nc-meet-profile__skeleton">
        <span class="nc-meet-profile__sk-avatar"></span>
        <span class="nc-meet-profile__sk-line nc-meet-profile__sk-line--name"></span>
        <span class="nc-meet-profile__sk-line"></span>
        <span class="nc-meet-profile__sk-line nc-meet-profile__sk-line--short"></span>
      </div>

      <div v-else-if="!profile" class="nc-meet-profile__gone">
        <p class="nc-meet-profile__expiry">{{ t('meet.profile.expiredTitle') }}</p>
        <button class="nc-btn nc-btn--ghost" @click="router.replace('/meet')">{{ t('meet.profile.backSquare') }}</button>
      </div>

      <div v-else-if="profile.revoked" class="nc-meet-profile__gone">
        <p class="nc-meet-profile__gone-title">{{ t('meet.profile.offlineTitle') }}</p>
        <button class="nc-btn nc-btn--ghost" @click="router.replace('/meet')">{{ t('meet.profile.backSquare') }}</button>
      </div>

      <div v-else-if="profile.expired" class="nc-meet-profile__gone">
        <p class="nc-meet-profile__expiry">{{ t('meet.profile.expiredTitle') }}</p>
        <button class="nc-btn nc-btn--ghost" @click="router.replace('/meet')">{{ t('meet.profile.backSquare') }}</button>
      </div>

      <template v-else>
        <div class="nc-meet-profile__hero">
          <span class="nc-avatar nc-meet-profile__avatar">
            <img v-if="profile.avatar" :src="profile.avatar" :alt="profile.alias" @error="($event.target as HTMLImageElement).style.display = 'none'" />
            <svg v-else width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c0-4 3.4-7 7.5-7s7.5 3 7.5 7"/></svg>
          </span>
          <h1 class="nc-meet-profile__name">{{ profile.alias }}</h1>
          <p class="nc-meet-profile__meta">{{ infoLine }}</p>
          <p class="nc-meet-profile__bio">{{ profile.bio || t('meet.profile.noBio') }}</p>

          <div v-if="profile.tags.length" class="nc-meet-profile__tags">
            <span v-for="tag in profile.tags" :key="tag" class="nc-meet-profile__tag">{{ tag }}</span>
          </div>

          <div v-if="commonTags.length" class="nc-meet-profile__common">
            {{ t('meet.profile.common', { tags: commonTags.join('、') }) }}
          </div>

          <p class="nc-meet-profile__privacy">{{ t('meet.profile.privacy') }}</p>
        </div>
      </template>
    </div>

    <div v-if="profile && !profile.expired && !profile.revoked" class="nc-meet-profile__footer">
      <button
        class="nc-btn nc-btn--primary nc-btn--block"
        :disabled="cta.disabled"
        @click="chatExists || helloState === 'replied' ? goChat() : goHello()"
      >{{ cta.label }}</button>
      <p class="nc-meet-profile__hint">{{ t('meet.profile.helloHint') }}</p>
      <button type="button" class="nc-meet-profile__hide" @click="hidePerson">{{ t('meet.profile.hide') }}</button>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.nc-meet-profile__net { flex: none; padding: 6px var(--space-4); background: var(--danger-soft); color: var(--danger-ink); font-size: var(--font-xs); text-align: center; }
.nc-meet-profile__body { padding: 0 var(--space-4) 120px; }
.nc-meet-profile__hero { display: flex; flex-direction: column; align-items: center; padding: var(--space-6) 0 var(--space-4); text-align: center; }
.nc-meet-profile__avatar { width: 96px; height: 96px; border-radius: 20px; overflow: hidden; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--border); background: var(--surface-tint); color: var(--text-tertiary); font-size: calc(32px * var(--font-scale)); }
.nc-meet-profile__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.nc-meet-profile__name { margin: var(--space-3) 0 var(--space-1); font-size: calc(24px * var(--font-scale)); font-weight: 700; color: var(--text); }
.nc-meet-profile__meta { margin: 0; color: var(--text-tertiary); font-size: var(--font-xs); }
.nc-meet-profile__bio { max-width: 320px; margin: var(--space-4) 0 0; font-size: calc(16px * var(--font-scale)); line-height: 1.6; color: var(--text); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.nc-meet-profile__tags { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); margin-top: var(--space-4); }
.nc-meet-profile__tag { padding: 3px 10px; border-radius: 999px; background: var(--primary-soft); color: var(--primary); font-size: var(--font-xs); }
.nc-meet-profile__common { margin-top: var(--space-3); padding: 6px 12px; border-radius: var(--radius-sm); background: var(--primary-wash); color: var(--primary); font-size: var(--font-xs); }
.nc-meet-profile__privacy { max-width: 300px; margin: var(--space-5) 0 0; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); line-height: 1.6; }
.nc-meet-profile__footer { position: sticky; bottom: 0; padding: var(--space-3) var(--space-4) var(--space-4); background: var(--surface); border-top: 1px solid var(--row-line); }
.nc-meet-profile__hint { margin: var(--space-2) 0 0; text-align: center; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); }
.nc-meet-profile__gone { display: flex; flex-direction: column; align-items: center; gap: var(--space-4); padding: var(--space-8) 0; }
.nc-meet-profile__gone-title { margin: 0; color: var(--text-secondary); font-size: var(--font-md); }
.nc-meet-profile__expiry { width: 100%; margin: 0; padding: 8px 12px; border-top: 1px solid var(--row-line); border-bottom: 1px solid var(--row-line); border-radius: 0; background: var(--surface-tint); color: var(--text-secondary); font-size: calc(12px * var(--font-scale)); line-height: 1.5; text-align: center; }
.nc-meet-profile__skeleton { display: flex; flex-direction: column; align-items: center; gap: var(--space-3); padding: var(--space-6) 0; }
.nc-meet-profile__sk-avatar { width: 96px; height: 96px; border-radius: 20px; background: var(--surface-tint); }
.nc-meet-profile__sk-line { width: 60%; height: 14px; border-radius: 7px; background: var(--surface-tint); }
.nc-meet-profile__sk-line--name { width: 40%; height: 24px; margin-top: var(--space-2); }
.nc-meet-profile__sk-line--short { width: 30%; }
.nc-meet-menu { position: fixed; top: 52px; right: 12px; z-index: 240; min-width: 160px; padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface); }
.nc-meet-menu__item { width: 100%; padding: 10px 12px; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--danger); font-size: var(--font-sm); text-align: left; cursor: pointer; }
.nc-meet-menu__item:hover { background: var(--danger-soft); }
.nc-meet-profile__hide { display: block; width: 100%; margin-top: var(--space-3); padding: 8px; border: 0; background: transparent; color: var(--text-tertiary); font-size: var(--font-sm); font-family: inherit; cursor: pointer; }
</style>
