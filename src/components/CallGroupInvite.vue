<script setup lang="ts">
// CALL-28：群来电入口。
// 消费 call-group 的 onGroupInvite / getPendingGroupInvite；只提示，不自动接听、不偷偷开麦。
// 用户点「加入群通话」才跳进 /call/<groupId>，由 CallView 的群 mesh 流程真正入会。
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import {
  clearPendingGroupInvite, getPendingGroupInvite, onGroupInvite,
  type GroupIncoming,
} from '../core/call-group'

const router = useRouter()
const store = useAppStore()
const invite = ref<GroupIncoming | null>(getPendingGroupInvite())
let offInvite: (() => void) | null = null

const group = computed(() => invite.value ? store.groupList.find(g => g.id === invite.value!.groupId) : null)
const groupName = computed(() => group.value?.name || invite.value?.groupId || '群聊')
const fromName = computed(() => {
  const pub = invite.value?.fromPub
  const contact = pub ? store.contactList.find(c => c.pubkey === pub) : null
  return contact?.remark || contact?.profile?.displayName || invite.value?.name || '群成员'
})
const kindText = computed(() => invite.value?.video ? '视频通话' : '语音通话')

function joinGroupCall() {
  const current = invite.value
  if (!current) return
  clearPendingGroupInvite()
  invite.value = null
  router.push({ path: `/call/${current.groupId}`, query: current.video ? { video: '1' } : {} })
}

function dismiss() {
  clearPendingGroupInvite()
  invite.value = null
}

onMounted(() => {
  offInvite = onGroupInvite(next => { invite.value = next })
  if (!invite.value) invite.value = getPendingGroupInvite()
})
onUnmounted(() => { offInvite?.(); offInvite = null })
</script>

<template>
  <div v-if="invite" class="group-invite" role="status" aria-live="polite">
    <div class="group-invite__body">
      <div class="group-invite__title">{{ fromName }} 邀请你加入群通话</div>
      <div class="group-invite__sub">{{ groupName }} · {{ kindText }} · 端到端加密</div>
    </div>
    <div class="group-invite__acts">
      <button class="group-invite__dismiss" type="button" @click="dismiss">稍后</button>
      <button class="group-invite__join" type="button" @click="joinGroupCall">加入群通话</button>
    </div>
  </div>
</template>

<style scoped>
.group-invite {
  position: fixed; left: 12px; right: 12px; top: calc(12px + var(--safe-top, 0px));
  z-index: 260; display: flex; align-items: center; gap: 12px;
  padding: 12px 14px; border-radius: 14px;
  background: var(--surface); border: 1px solid var(--border-strong);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
}
.group-invite__body { flex: 1 1 auto; min-width: 0; }
.group-invite__title { font-size: calc(14px * var(--font-scale)); font-weight: 600; color: var(--text); }
.group-invite__sub {
  margin-top: 3px; font-size: calc(12px * var(--font-scale)); color: var(--muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.group-invite__acts { flex: none; display: flex; gap: 8px; }
.group-invite__dismiss, .group-invite__join {
  height: 34px; padding: 0 12px; border-radius: 17px; font-size: calc(13px * var(--font-scale)); cursor: pointer;
}
.group-invite__dismiss { border: 1px solid var(--border-strong); background: var(--surface); color: var(--text-secondary); }
.group-invite__join { border: 0; background: var(--primary); color: var(--on-primary); }
</style>
