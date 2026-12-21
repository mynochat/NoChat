<script setup lang="ts">
// P2-D：群来电列表。
// 消费 call-group 的 onGroupInvites / getPendingGroupInvites；多条来电并列展示，不互相覆盖。
// 点「加入群通话」只带着 sid/from 路由到 /call/<groupId>，由 CallView 沿用同一会话入会；
// 点「稍后」真发 leave 给邀请者，而不是只把本地横幅关掉。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import * as callCore from '../core/call'
import * as groupCall from '../core/call-group'
import type { GroupIncoming } from '../core/call-group'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const invites = ref<GroupIncoming[]>([])
let offInvite: (() => void) | null = null
let offInvites: (() => void) | null = null

function sameInvite(a: GroupIncoming, b: GroupIncoming): boolean {
  return a.groupId === b.groupId && a.fromPub === b.fromPub
}

function readInvites(): GroupIncoming[] {
  if (typeof groupCall.getPendingGroupInvites === 'function') return groupCall.getPendingGroupInvites()
  const one = typeof groupCall.getPendingGroupInvite === 'function' ? groupCall.getPendingGroupInvite() : null
  return one ? [one] : []
}

function sync() {
  invites.value = readInvites()
}

/** 事件回调直接带邀请对象，避免旧 mock/旧实现只读 pending 时漏掉即时来电。 */
function upsert(invite: GroupIncoming) {
  invites.value = [invite, ...invites.value.filter(i => !sameInvite(i, invite))]
}

/** 已经进入该群通话页时不再重复显示来电横幅。 */
const visibleInvites = computed(() => invites.value.filter(i => String(route.params.convId || '') !== i.groupId))

const pwaHint = computed(() => {
  if (typeof callCore.callAnswerSurface !== 'function') return 'PWA 请打开应用接听'
  return callCore.callAnswerSurface() === 'native-fullscreen'
    ? '原生壳显示全屏来电页'
    : 'PWA 请打开应用接听'
})

function groupOf(invite: GroupIncoming) {
  return store.groupList.find(g => g.id === invite.groupId) || null
}
function groupName(invite: GroupIncoming): string {
  return groupOf(invite)?.name || invite.groupId || '群聊'
}
function fromName(invite: GroupIncoming): string {
  const contact = store.contactList.find(c => c.pubkey === invite.fromPub)
  return contact?.remark || contact?.profile?.displayName || invite.name || '群成员'
}
function kindText(invite: GroupIncoming): string {
  return invite.video ? '视频通话' : '语音通话'
}

function joinGroupCall(invite: GroupIncoming) {
  if (typeof groupCall.clearPendingGroupInvite === 'function') groupCall.clearPendingGroupInvite(invite)
  router.push({
    path: `/call/${invite.groupId}`,
    query: {
      ...(invite.video ? { video: '1' } : {}),
      incoming: '1',
      groupInvite: '1',
      sid: invite.sid,
      from: invite.fromPub
    }
  })
}

async function dismiss(invite: GroupIncoming) {
  if (typeof groupCall.declineGroupInvite === 'function') {
    await groupCall.declineGroupInvite(invite)
  } else if (typeof groupCall.clearPendingGroupInvite === 'function') {
    groupCall.clearPendingGroupInvite(invite)
  }
  sync()
}

onMounted(() => {
  if (typeof groupCall.onGroupInvite === 'function') offInvite = groupCall.onGroupInvite(next => upsert(next))
  if (typeof groupCall.onGroupInvites === 'function') offInvites = groupCall.onGroupInvites(() => sync())
  sync()
})
onUnmounted(() => {
  offInvite?.(); offInvite = null
  offInvites?.(); offInvites = null
})
</script>

<template>
  <div v-if="visibleInvites.length" class="group-invite" role="region" aria-label="群来电列表" aria-live="polite">
    <div v-for="invite in visibleInvites" :key="invite.groupId + '|' + invite.fromPub" class="group-invite__item">
      <span class="group-invite__avatar" aria-hidden="true">{{ fromName(invite).slice(0, 1) }}</span>
      <div class="group-invite__body">
        <div class="group-invite__title">{{ fromName(invite) }} 邀请你加入群通话</div>
        <div class="group-invite__sub">{{ groupName(invite) }} · {{ kindText(invite) }} · 端到端加密</div>
        <div class="group-invite__hint">{{ pwaHint }}</div>
      </div>
      <div class="group-invite__acts">
        <button class="group-invite__dismiss" type="button" @click="dismiss(invite)">稍后</button>
        <button class="group-invite__join" type="button" @click="joinGroupCall(invite)">加入群通话</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.group-invite {
  position: fixed; left: 12px; right: 12px; top: calc(12px + var(--safe-top, 0px));
  z-index: 260; display: flex; flex-direction: column; gap: 8px;
  pointer-events: none;
}
.group-invite__item {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 14px; border-radius: 12px;
  background: var(--surface); border: 1px solid var(--border-strong);
  pointer-events: auto;
}
.group-invite__avatar {
  width: 40px; height: 40px; flex: none; border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-soft); color: var(--primary);
  font-size: calc(16px * var(--font-scale)); font-weight: 600;
}
.group-invite__body { flex: 1 1 auto; min-width: 0; }
.group-invite__title { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); }
.group-invite__sub {
  margin-top: 3px; font-size: calc(12px * var(--font-scale)); color: var(--muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.group-invite__hint { margin-top: 2px; font-size: calc(11px * var(--font-scale)); color: var(--primary); }
.group-invite__acts { flex: none; display: flex; gap: 8px; }
.group-invite__dismiss, .group-invite__join {
  height: 34px; padding: 0 12px; border-radius: 17px; font-size: calc(13px * var(--font-scale)); cursor: pointer;
}
.group-invite__dismiss { border: 1px solid var(--border-strong); background: var(--surface); color: var(--text-secondary); }
.group-invite__join { border: 0; background: var(--primary); color: var(--on-primary); }
</style>
