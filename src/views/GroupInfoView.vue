<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 群聊信息（画布 #group-info / #group-info-family，01 篇 S24 / S102）
// 画布口径：navbar「群聊信息」+ 右侧三点；白卡 profile-hero（群头像 66、群名 19-600、「N 位成员」13）；
// 成员格 5 列（44 头像 + 11 号名字，末尾「添加」）；四格：群公告 查看 › / 群昵称 › /
// 消息免打扰（关）/ 置顶聊天；底部整宽描边按钮「群管理」（红字红边，只有群主看得到）。
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'
import { getGroupNick, getGroupRoles, type GroupRoles } from '../core/group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
function storeProfile(pub: string): { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined {
  const fn = (store as unknown as { profileOf?: (p: string) => { displayName?: string; avatar?: string; xpub?: string; updatedAt?: number } | undefined }).profileOf
  return (typeof fn === 'function' ? fn.call(store, pub) : undefined) || store.contactList?.find(c => c.pubkey === pub)?.profile
}

const { t, locale } = useI18n()

const gid = computed(() => String(route.params.gid || ''))
const group = computed(() => store.groupList.find(g => g.id === gid.value) || null)
const groupName = computed(() => group.value?.name || t('group.defaultName'))
const members = computed(() => group.value?.members || [])
const memberCount = computed(() => members.value.length)
const announcement = computed(() => (group.value?.announcement || '').trim())
// 微信式九宫格：前 8 位成员 + 末尾「添加」，超过 8 人另给查看全部入口。
const visibleMembers = computed(() => members.value.slice(0, 8))

// 免打扰 / 置顶仍是本机设置（03 §5.5：本人、本地）；群昵称与角色一律走 core/group.ts。
const PREFS_KEY = 'nochat-group-prefs'

function readJson<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) as Record<string, T> : {}
  } catch { return {} }
}
function writeJson(key: string, g: string, value: unknown) {
  try {
    const map = readJson<unknown>(key)
    map[g] = value
    localStorage.setItem(key, JSON.stringify(map))
  } catch { /* 存不下不影响主流程 */ }
}

const prefs = reactive({ mute: false, pinned: false })
function loadPrefs() {
  const p = readJson<{ mute?: boolean; pinned?: boolean }>(PREFS_KEY)[gid.value]
  prefs.mute = !!p?.mute
  prefs.pinned = !!p?.pinned
}
function toggle(key: 'mute' | 'pinned') {
  prefs[key] = !prefs[key]
  writeJson(PREFS_KEY, gid.value, { ...prefs })
}

const myNick = ref('')
const roles = ref<GroupRoles | null>(null)
// GRP-18 裁决 8：群管理页仅群主可见（群主可移出任何其他成员）。
// 普通成员"仅可移出自己邀请的非管理员"的移出操作在群聊页抽屉（GroupView.canKick）实现，
// 本页不承担移出功能，故不展示移出入口——群主/普通成员口径分离，避免误导。
const isOwner = computed(() => !!roles.value?.isOwner)

async function loadRolesAndNick() {
  try { roles.value = group.value ? await getGroupRoles(gid.value, store.myPub) : null } catch { roles.value = null }
  try { myNick.value = group.value ? await getGroupNick(gid.value, store.myPub) : '' } catch { myNick.value = '' }
}

// W2 群昵称真源：IndexedDB group.members[].groupNick（core/group.ts setGroupNick 写入）。
// Member 类型未声明该字段，用局部类型转换读取；群昵称优先于通讯录名。
function groupNickOf(pub: string): string {
  const ms = (group.value?.members || []) as Array<{ pubkey: string; groupNick?: string }>
  const m = ms.find(x => x.pubkey === pub)
  return (m?.groupNick || '').trim()
}
function nameOf(pub: string): string {
  const gn = groupNickOf(pub)
  if (gn) return gn
  if (pub === store.myPub) return t('me.title')
  const c = store.contactList.find(x => x.pubkey === pub)
  return c?.remark || storeProfile(pub)?.displayName || c?.profile?.displayName || t('common.unnamedFriend')
}
function avatarOf(pub: string): string {
  return storeProfile(pub)?.avatar || store.contactList.find(x => x.pubkey === pub)?.profile?.avatar || ''
}

const leaveOpen = ref(false)
const leaving = ref(false)

function back() { router.push(`/group/${gid.value}`) }
function go(path: string) { router.push(`/group/${gid.value}/${path}`) }
function closeLeave() { leaveOpen.value = false }
function openLeave() { leaveOpen.value = true }
/** 确认后才真正退群：复用既有 store.leaveGroup（与 GroupView.leave 同一路径），再回消息页 */
async function confirmLeave() {
  if (leaving.value) return
  leaving.value = true
  leaveOpen.value = false
  try {
    await store.leaveGroup(gid.value)
    router.push('/messages')
  } finally { leaving.value = false }
}
function onKeydown(e: KeyboardEvent) { if (e.key === 'Escape' && leaveOpen.value) closeLeave() }

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  await store.refresh()
  loadPrefs()
  await loadRolesAndNick()
})
onUnmounted(() => { window.removeEventListener('keydown', onKeydown) })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" :aria-label="t('aria.back')" @click="back">
        <NcIcon name="arrow-left" :size="20" />
      </button>
      <span class="nc-header__title">{{ t('group.info.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll g-body">
      <!-- 群公告置顶提示：有公告时第一眼就能看到，点开进详情 -->
      <button v-if="announcement" type="button" class="g-notice-banner" @click="go('notice')">
        <span class="g-notice-banner__label">{{ t('group.notice') }}</span>
        <span class="g-notice-banner__text">{{ announcement }}</span>
        <NcIcon name="chevron-right" :size="16" />
      </button>

      <!-- 画布 .profile-hero：白卡、padding 24 18、头像 66 + 名 19-600 + 「N 位成员」13 -->
      <div class="nc-profile-hero">
        <span class="nc-avatar nc-avatar--lg g-hero__av">
          <NcIcon name="users-round" :size="32" />
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ groupName }}</div>
          <div class="nc-profile-hero__id">{{ t('group.memberCount', { count: memberCount }) }}</div>
        </div>
      </div>

      <div class="nc-section-label">{{ t('group.members') }}</div>
      <!-- 画布 .mem-grid：5 列、gap 14 8、padding 16 10、白卡 radius 10、底部 16 -->
      <div class="g-mem-grid">
        <button
          v-for="m in visibleMembers"
          :key="m.pubkey"
          class="g-mem"
          @click="m.pubkey === store.myPub ? router.push('/me') : router.push(`/contacts/${m.pubkey}`)"
        >
          <span class="nc-avatar g-mem__av">
            <img v-if="avatarOf(m.pubkey)" :src="avatarOf(m.pubkey)" :alt="nameOf(m.pubkey)" />
            <template v-else>{{ nameOf(m.pubkey).slice(0, 1) }}</template>
          </span>
          <span class="g-mem__name">{{ nameOf(m.pubkey) }}</span>
        </button>
        <button class="g-mem" @click="go('invite')">
          <span class="nc-avatar g-mem__av g-mem__av--add">
            <NcIcon name="plus" :size="20" />
          </span>
          <span class="g-mem__name">{{ t('group.info.addMember') }}</span>
        </button>
      </div>
      <button v-if="memberCount > 8" type="button" class="g-mem-more" @click="router.push(`/group/${gid}/members`)">
        {{ t('group.memberCount', { count: memberCount }) }} ›
      </button>

      <div class="nc-cellgrp">
        <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('notice')">
          <span class="nc-cell__label">{{ t('group.notice') }}</span>
          <span class="nc-cell__value">{{ t('common.view') }}<NcIcon name="chevron-right" :size="14" /></span>
        </div>
        <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('nickname')">
          <span class="nc-cell__label">{{ t('group.myNickname') }}</span>
          <span class="nc-cell__value">{{ myNick || t('common.unset') }}<NcIcon name="chevron-right" :size="14" /></span>
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('group.mute') }}</span>
          <button class="g-toggle" :class="{ 'g-toggle--on': prefs.mute }" role="switch" :aria-checked="prefs.mute" @click="toggle('mute')"><span></span></button>
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('group.pinned') }}</span>
          <button class="g-toggle" :class="{ 'g-toggle--on': prefs.pinned }" role="switch" :aria-checked="prefs.pinned" @click="toggle('pinned')"><span></span></button>
        </div>
      </div>

      <!-- 画布 .btn-line：整宽、白底、--brand-deep 字、--brand-line 描边；本页按画布改红字红边 -->
      <button v-if="isOwner" class="g-btn-line" @click="go('manage')">{{ t('group.manage.title') }}</button>

      <!-- #1093：页眉不放图标；原三点菜单的「群二维码 / 退出群聊」改为页内行 -->
      <div class="nc-cellgrp g-links">
        <div class="nc-cell nc-u-cursor" role="button" tabindex="0" @click="go('qr')">
          <span class="nc-cell__label">{{ t('group.qrCode') }}</span>
          <NcIcon name="chevron-right" :size="14" class="nc-cell__chev" />
        </div>
        <div class="nc-cell nc-u-cursor g-link-danger" role="button" tabindex="0" @click="openLeave">
          <span class="nc-cell__label">{{ t('group.info.leave') }}</span>
          <NcIcon name="chevron-right" :size="14" class="nc-cell__chev" />
        </div>
      </div>

      <p class="g-e2e">{{ t('group.info.e2e') }}</p>
    </div>


    <!-- 退群二次确认（危险操作独立确认；取消回到群资料） -->
    <div v-if="leaveOpen" class="nc-overlay nc-overlay--center" role="dialog" aria-modal="true" @click.self="closeLeave">
      <div class="nc-sheet g-leave">
        <div class="g-leave__title">{{ t('group.leave.title') }}</div>
        <p class="g-leave__desc">{{ t('group.leave.desc1') }}<br />{{ t('group.leave.desc2') }}</p>
        <div class="g-leave__btns">
          <button class="g-leave__btn" :disabled="leaving" @click="closeLeave">{{ t('group.leave.cancel') }}</button>
          <button class="g-leave__btn g-leave__btn--danger" :disabled="leaving" @click="confirmLeave">{{ t('group.leave.confirm') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.g-body { padding: 16px; }
.g-e2e { margin: 18px 4px 0; text-align: center; font-size: calc(12px * var(--font-scale)); line-height: 1.6; color: var(--text-tertiary); }
.g-links { margin-top: 16px; }
.g-link-danger .nc-cell__label { color: var(--danger); }

.g-hero__av { background: var(--bg-subtle); }
.g-hero__av svg { width: 100%; height: 100%; }

/* P2-B：成员九宫格（3 列），公告置顶提示 */
.g-notice-banner {
  display: flex; align-items: center; gap: 8px; width: 100%;
  min-height: 46px; margin-bottom: 12px; padding: 10px 12px;
  border: 1px solid var(--border); border-radius: 12px;
  background: var(--surface-tint); color: var(--text); text-align: left;
  font-family: inherit; font-size: calc(13px * var(--font-scale)); cursor: pointer;
}
.g-notice-banner__label { flex: none; color: var(--primary); font-weight: 600; }
.g-notice-banner__text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.g-mem-more {
  display: block; width: 100%; margin: -6px 0 16px; padding: 8px;
  border: 0; background: transparent; color: var(--text-secondary);
  font-family: inherit; font-size: calc(13px * var(--font-scale)); cursor: pointer;
}

/* 画布 .mem-grid / .mem / .mav / .mn */
.g-mem-grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px 8px; padding: 16px 10px;
  background: var(--surface); border-radius: 12px; margin-bottom: 16px;
}
.g-mem {
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  border: 0; background: transparent; padding: 0; cursor: pointer; font-family: inherit;
}
.g-mem__av { width: 44px; height: 44px; flex: 0 0 44px; border-radius: 8px; font-size: var(--font-sm); }
.g-mem__av--add { background: var(--bg-subtle); color: var(--text-secondary); }
.g-mem__name {
  font-size: calc(11px * var(--font-scale)); color: var(--text-secondary);
  max-width: 54px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 画布 .toggle：44×26、radius 13、关 --chip-border、开 --green、白圆 20 */
.g-toggle {
  width: 44px; height: 26px; flex: 0 0 44px; padding: 0;
  border: 0; border-radius: 12px; background: var(--border-strong);
  position: relative; cursor: pointer; transition: background .18s ease;
}
.g-toggle span {
  position: absolute; top: 3px; left: 3px; width: 20px; height: 20px;
  border-radius: 50%; background: var(--switch-knob); transition: left .18s ease;
}
.g-toggle--on { background: var(--success); }
.g-toggle--on span { left: 21px; }

/* 画布 .btn-line（本页红字红边）：整宽、radius 10、padding 13、15-600 */
.g-btn-line {
  width: 100%; background: var(--surface); color: var(--danger);
  border: 1px solid var(--danger); border-radius: 12px; padding: 13px;
  font-size: calc(15px * var(--font-scale)); font-weight: 600; text-align: center; cursor: pointer; font-family: inherit;
}
.g-menu-danger { color: var(--danger); }

/* 退群确认弹层（NC-412）：居中 310×216、圆角 14、遮罩用 .nc-overlay */
.g-leave { width: min(310px, calc(100vw - 48px)); min-height: 216px; padding: 28px 20px 20px; border-radius: 14px; text-align: center; display: flex; flex-direction: column; }
.g-leave__title { font-size: calc(17px * var(--font-scale)); font-weight: 700; color: var(--text); }
.g-leave__desc { margin: 10px 0 0; font-size: calc(13px * var(--font-scale)); line-height: 1.7; color: var(--text-secondary); }
.g-leave__btns { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: auto; padding-top: 20px; }
.g-leave__btn { min-height: 44px; border: 0; border-radius: 10px; background: var(--bg-subtle); color: var(--text); font: inherit; font-size: calc(15px * var(--font-scale)); font-weight: 600; cursor: pointer; }
.g-leave__btn:disabled { opacity: .5; cursor: default; }
.g-leave__btn--danger { background: #E5484D; color: #fff; }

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

.g-mem-grid { border-radius: 12px; border: 1px solid var(--border); }
.g-mem__av { border-radius: 8px; }
.g-btn-line { border-radius: 8px; min-height: 46px; }
</style>
