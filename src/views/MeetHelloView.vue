<script setup lang="ts">
// 遇见 · 招呼收件箱（E-E / v1.1）：上段正在聊、下段新招呼；进入即清新招呼未读。
import NcIcon from '../components/NcIcon.vue'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t } = useI18n()

const toast = ref('')
const addTarget = ref<string | null>(null)
const busy = ref('')
const loading = ref(true)

const chats = computed(() => store.meetChats)
const hellos = computed(() => store.meetHellos.filter(h => !h.handled && !h.ignored))

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}
function timeOf(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
function lastText(tempPub: string): string {
  const chat = store.meetChats.find(c => c.tempPub === tempPub)
  const last = chat?.messages?.[chat.messages.length - 1]
  return last?.text || t('meet.hellos.noMessage')
}

onMounted(async () => {
  await store.meetRefresh()
  await store.meetMarkHellosSeen()
  loading.value = false
})

function openProfile(tempPub: string, e: Event) {
  e.stopPropagation()
  router.push({ path: `/meet/u/${tempPub}`, query: { from: 'hellos' } })
}
function openChat(tempPub: string) { router.push(`/meet/chat/${tempPub}`) }
function reply(tempPub: string) { router.push(`/meet/chat/${tempPub}`) }

function askAdd(tempPub: string) { addTarget.value = tempPub }
async function confirmAdd() {
  const tempPub = addTarget.value
  addTarget.value = null
  if (!tempPub || busy.value) return
  busy.value = tempPub
  try {
    const ok = await store.meetAddFriend(tempPub, t('meet.hellos.addGreeting'))
    flash(ok ? t('meet.hellos.addSent') : t('meet.hellos.addFail'))
  } catch { flash(t('meet.hellos.addFail')) }
  finally { busy.value = '' }
}

async function ignore(id: string) {
  if (busy.value) return
  busy.value = id
  try { await store.meetIgnoreHello(id); flash(t('meet.hellos.ignored')) }
  catch { flash(t('meet.hellos.ignoreFail')) }
  finally { busy.value = '' }
}
</script>

<template>
  <section class="nc-page nc-page--list nc-meet-hellos">
    <header class="nc-header">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="router.push('/meet')">
        <NcIcon name="arrow-left" :size="24" />
      </button>
      <span class="nc-header__title">{{ t('meet.hellos.title') }}</span>
    </header>

    <div class="nc-page__body nc-page__scroll">
      <div v-if="loading" class="nc-meet-hellos__loading">
        <span class="nc-spinner"></span>{{ t('common.loading') }}
      </div>

      <template v-else>
        <section v-if="chats.length" class="nc-meet-hellos__section">
          <h2 class="nc-meet-hellos__h">{{ t('meet.hellos.chatting') }} <span>{{ chats.length }}</span></h2>
          <button
            v-for="c in chats"
            :key="c.tempPub"
            type="button"
            class="nc-meet-chatrow"
            @click="openChat(c.tempPub)"
          >
            <span class="nc-avatar nc-meet-chatrow__avatar" @click="openProfile(c.tempPub, $event)">
              <img v-if="c.avatar" :src="c.avatar" :alt="c.alias" />
              <template v-else>{{ c.alias.slice(0, 1) }}</template>
            </span>
            <span class="nc-meet-chatrow__body">
              <span class="nc-meet-chatrow__name">{{ c.alias }}</span>
              <span class="nc-meet-chatrow__last">{{ lastText(c.tempPub) }}</span>
            </span>
            <span class="nc-meet-chatrow__time">{{ timeOf(c.lastTs) }}</span>
            <span v-if="c.unread" class="nc-meet-dot" :aria-label="t('meet.hellos.unread')"></span>
          </button>
        </section>

        <section v-if="hellos.length" class="nc-meet-hellos__section">
          <h2 class="nc-meet-hellos__h">{{ t('meet.hellos.new') }} <span>{{ hellos.length }}</span></h2>
          <article v-for="h in hellos" :key="h.id" class="nc-meet-hello">
            <span class="nc-avatar nc-meet-hello__avatar" @click="openProfile(h.fromPub, $event)">
              <img v-if="h.avatar" :src="h.avatar" :alt="h.alias" />
              <template v-else>{{ h.alias.slice(0, 1) }}</template>
            </span>
            <div class="nc-meet-hello__body">
              <div class="nc-meet-hello__name">{{ h.alias }}</div>
              <div class="nc-meet-hello__text">{{ h.text }}</div>
              <div class="nc-meet-hello__actions">
                <button class="nc-btn nc-btn--ghost nc-btn--sm" :disabled="!!busy" @click="reply(h.fromPub)">{{ t('meet.hellos.reply') }}</button>
                <button class="nc-btn nc-btn--ghost nc-btn--sm" :disabled="!!busy" @click="askAdd(h.fromPub)">{{ t('meet.hellos.addFriend') }}</button>
                <button class="nc-btn nc-btn--ghost nc-btn--sm" :disabled="!!busy" @click="ignore(h.id)">{{ t('meet.hellos.ignore') }}</button>
              </div>
            </div>
            <span class="nc-meet-hello__time">{{ timeOf(h.ts) }}</span>
          </article>
        </section>

        <div v-if="!chats.length && !hellos.length" class="nc-meet-hellos__empty">
          <NcIcon name="inbox" :size="44" />
          <p>{{ t('meet.hellos.empty') }}</p>
          <button class="nc-btn nc-btn--primary" @click="router.push('/meet')">{{ t('meet.hellos.goSquare') }}</button>
        </div>
      </template>
    </div>

    <div v-if="addTarget" class="nc-modal-scrim" @click.self="addTarget = null">
      <div class="nc-modal">
        <p class="nc-modal__text">{{ t('meet.hellos.addConfirm') }}</p>
        <div class="nc-modal__actions">
          <button class="nc-btn nc-btn--ghost" @click="addTarget = null">{{ t('common.cancel') }}</button>
          <button class="nc-btn nc-btn--primary" @click="confirmAdd">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
.nc-meet-hellos__loading { display: flex; align-items: center; justify-content: center; gap: var(--space-2); padding: var(--space-8) 0; color: var(--text-tertiary); }
.nc-meet-hellos__section { margin: var(--space-4) 0; }
.nc-meet-hellos__h { margin: 0 0 var(--space-2); color: var(--text-tertiary); font-size: var(--font-xs); font-weight: 500; }
.nc-meet-hellos__h span { margin-left: 4px; }
.nc-meet-chatrow { display: flex; align-items: center; gap: var(--space-3); width: 100%; min-height: 64px; padding: var(--space-2) 0; border: 0; border-bottom: 1px solid var(--row-line); background: transparent; text-align: left; cursor: pointer; }
.nc-meet-chatrow:last-child { border-bottom: 0; }
.nc-meet-chatrow__avatar { width: 40px; height: 40px; flex: none; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface-tint); color: var(--text-secondary); }
.nc-meet-chatrow__avatar img { width: 100%; height: 100%; object-fit: cover; }
.nc-meet-chatrow__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.nc-meet-chatrow__name { color: var(--text); font-size: var(--font-sm); }
.nc-meet-chatrow__last { color: var(--text-tertiary); font-size: var(--font-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-meet-chatrow__time { flex: none; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); }
.nc-meet-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--primary); flex: none; }
.nc-meet-hello { display: flex; gap: var(--space-3); padding: var(--space-3); margin-bottom: var(--space-3); border: 1px solid var(--row-line); border-radius: var(--radius-md); background: var(--surface); }
.nc-meet-hello__avatar { width: 40px; height: 40px; flex: none; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface-tint); color: var(--text-secondary); }
.nc-meet-hello__avatar img { width: 100%; height: 100%; object-fit: cover; }
.nc-meet-hello__body { flex: 1; min-width: 0; }
.nc-meet-hello__name { font-size: var(--font-sm); font-weight: 600; color: var(--text); }
.nc-meet-hello__text { margin-top: 2px; color: var(--text-secondary); font-size: var(--font-sm); line-height: 1.5; word-break: break-word; }
.nc-meet-hello__actions { display: flex; gap: var(--space-2); margin-top: var(--space-2); }
.nc-meet-hello__time { flex: none; color: var(--text-tertiary); font-size: calc(11px * var(--font-scale)); }
.nc-meet-hellos__empty { display: flex; flex-direction: column; align-items: center; gap: var(--space-3); padding: var(--space-8) 0; color: var(--text-tertiary); font-size: var(--font-sm); }
</style>
