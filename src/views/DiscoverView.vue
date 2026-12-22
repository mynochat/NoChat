<script setup lang="ts">
// 发现页（FigCraft NC-V2-001）：圈子 / 视频号 / 扫一扫 / 搜一搜 / 遇见 —— 纯入口列表。
// 副标题与角标只读本机已有数据（不发起额外网络请求），拿不到就留空。
import NcIcon from '../components/NcIcon.vue'
import { computed, onActivated, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from '../i18n/composables/useI18n'
import { readLocalPosts } from '../core/circle'
import { unreadVideoInboxCount } from '../core/video-inbox'

// 平板/PC 列表列里复用本组件时传 headless（壳已有「发现」标题，不重复画 header）
withDefaults(defineProps<{ headless?: boolean }>(), { headless: false })
const router = useRouter()
const { t } = useI18n()

const latestCircle = ref('')
const videoUnread = ref(0)

const circleSub = computed(() => latestCircle.value || t('discover.friends.desc'))
const videoSub = computed(() => videoUnread.value > 0 ? t('discover.video.interactions', { n: videoUnread.value }) : '')
const videoBadge = computed(() => videoUnread.value > 99 ? '99+' : String(videoUnread.value))

const entries = computed(() => [
  { key: 'friends', path: '/circle/feed', label: t('discover.friends'), sub: circleSub.value, icon: 'circle', tone: 'blue', badge: '', dot: true },
  { key: 'video', path: '/v', label: t('video.feed.title'), sub: videoSub.value, icon: 'video', tone: 'blue', badge: videoUnread.value > 0 ? videoBadge.value : '', dot: false },
  { key: 'scan', path: '/add-friend/scan', label: t('discover.scan'), sub: '', icon: 'scan-line', tone: 'muted', badge: '', dot: false },
  { key: 'search', path: '/search', label: t('discover.search'), sub: '', icon: 'search', tone: 'muted', badge: '', dot: false },
  { key: 'meet', path: '/meet', label: t('discover.meet'), sub: t('discover.meet.desc'), icon: 'compass', tone: 'muted', badge: '', dot: false },
] as const)

async function loadBadges() {
  try {
    const posts = (await readLocalPosts()).filter(p => !p.deleted)
    posts.sort((a, b) => b.createdAt - a.createdAt)
    const text = posts[0]?.text?.trim() || ''
    latestCircle.value = text.length > 18 ? text.slice(0, 18) + '…' : text
  } catch { /* 本机还没圈子数据 */ }
  try { videoUnread.value = await unreadVideoInboxCount() } catch { /* 还没有互动 */ }
}

onMounted(loadBadges)
onActivated(loadBadges)

function go(path: string) { if (router.currentRoute.value.path !== path) router.push(path) }
</script>

<template>
  <section class="nc-page nc-page--list discover">
    <header v-if="!headless" class="discover__head">
      <h1 class="discover__title">{{ t('nav.discover') }}</h1>
      <button type="button" class="discover__search" :aria-label="t('common.search')" @click="go('/search')">
        <NcIcon name="search" :size="20" />
      </button>
    </header>
    <div class="discover__body">
      <div class="discover__card" role="list">
        <button v-for="e in entries" :key="e.key" type="button" class="discover-row" role="listitem" :aria-label="e.label" @click="go(e.path)">
          <span class="discover-row__ic" :class="'discover-row__ic--' + e.tone" aria-hidden="true">
            <NcIcon :name="e.icon" :size="22" />
          </span>
          <span class="discover-row__copy">
            <span class="discover-row__label">{{ e.label }}</span>
            <span v-if="e.sub" class="discover-row__sub">{{ e.sub }}</span>
          </span>
          <span v-if="e.badge" class="nc-badge discover-row__badge">{{ e.badge }}</span>
          <span v-else-if="e.dot" class="discover-row__dot" aria-hidden="true"></span>
          <NcIcon name="chevron-right" :size="16" class="discover-row__chev" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.discover { height: 100%; display: flex; flex-direction: column; background: var(--bg, #f7f7f9); }
.discover__head {
  flex: none; display: flex; align-items: flex-end; justify-content: space-between;
  padding: calc(var(--safe-top, 0px) + 12px) 24px 10px;
}
.discover__title {
  margin: 0; font-size: calc(28px * var(--font-scale)); font-weight: 700; line-height: 1.2;
  color: var(--text, #111318); letter-spacing: 0;
}
.discover__search {
  width: 40px; height: 40px; display: inline-flex; align-items: center; justify-content: center;
  border: 0; border-radius: 10px; background: transparent; color: var(--text, #111318); cursor: pointer;
}
.discover__search:active { background: var(--surface-tint, #f0f1f3); }
.discover__body { flex: 1; overflow-y: auto; padding: 4px 12px 24px; }
.discover__card {
  background: var(--surface, #fff); border: 1px solid var(--row-line, #e5e5e5);
  border-radius: 12px; overflow: hidden;
}
.discover-row {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 58px;
  padding: 8px 15px; border: 0; border-bottom: 1px solid var(--row-line, #e5e5e5);
  background: var(--surface, #fff); color: var(--text, #111318); text-align: left; cursor: pointer;
  font-family: inherit; -webkit-tap-highlight-color: transparent;
}
.discover-row:last-child { border-bottom: 0; }
.discover-row:active { background: var(--surface-tint, #f5f6f8); }
.discover-row__ic { flex: none; width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; }
.discover-row__ic--blue { color: var(--primary, #2f6fed); }
.discover-row__ic--muted { color: var(--text-secondary, #5f6772); }
.discover-row__copy { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 3px; }
.discover-row__label { font-size: calc(16px * var(--font-scale)); font-weight: 500; line-height: 1.3; color: var(--text, #111318); }
.discover-row__sub {
  font-size: calc(11px * var(--font-scale)); font-weight: 400; line-height: 1.35;
  color: var(--text-tertiary, #7e858f); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.discover-row__badge { flex: none; }
.discover-row__dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--danger, #e5484d); }
.discover-row__chev { flex: none; color: var(--text-tertiary, #b0b5bd); }
.discover :deep(.nc-icon) { display: block; }
</style>
