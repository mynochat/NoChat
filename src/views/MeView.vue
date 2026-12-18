<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
import { ref, computed, onMounted, onUnmounted, onActivated } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { getProfile } from '../core/db'
import { checkUpdate, VERSION, type UpdateInfo } from '../core/update'
import UpgradeFlow from '../components/UpgradeFlow.vue'
import { getTurnConfig, saveTurnConfig, clearTurnConfig, testTurnConnection, type TurnConfig } from '../core/call-turn'
import { isP2PRelayEnabled, setP2PRelayEnabled, runP2PRelayPoC } from '../core/p2p-relay-poc'
import { probeNetworkVersion } from '../core/version-beacon'
import { relay } from '../core/relay'
import { useI18n } from '../i18n/composables/useI18n'
import { areaShort } from '../core/meet-area'
import { deviceType } from '../core/device'

const store = useAppStore()
const router = useRouter()
/** 消费端越权：PC/平板不展示扫一扫入口（仅手机端可用相机） */
const isPhone = deviceType() === 'phone'
const { t } = useI18n()
const checking = ref(false)
const updateInfo = ref<UpdateInfo | null>(null)
const toast = ref('')
const aboutOpen = ref(false)
const myName = ref('')
const myBio = ref('')
const myAvatar = ref('')
const notifyState = ref('')
const displayNC = computed(() => store.myNC)
const meetBadge = computed(() => store.meetBadge?.total || 0)
const meetSub = computed(() => {
  const st = store.meetStatus
  if (!st || st.status === 'never') return t('meet.sub.never')
  if (st.status === 'offline') return t('meet.sub.offline')
  if (st.status === 'revoked') return t('meet.sub.revoked')
  if (st.status === 'expired') return t('meet.sub.expired')
  const area = areaShort(st.area)
  return st.hours <= 1
    ? t('meet.sub.onlineLess', { area })
    : t('meet.sub.online', { area, n: st.hours })
})
function openMeet() {
  const status = store.meetStatus?.status
  if (status === 'online') router.push('/meet')
  else router.push('/meet/setup')
}
const relayStatus = ref(relay.getStatus())
const relayCounts = ref(relay.getStatusCounts())
let relayTimer: ReturnType<typeof setInterval> | null = null

// 层 1：Web Push 来电通知
const pushOn = computed(() => store.pushEnabled)
const pushBusy = ref(false)
const pushDiag = computed(() => store.pushDiag)
const pushNodeDraft = ref('')
const pushNodeSaving = ref(false)
const pushTestBusy = ref(false)

const pushPermissionText = computed(() => {
  const p = pushDiag.value?.permission
  if (p === 'granted') return '已允许'
  if (p === 'denied') return '已拒绝'
  if (p === 'default') return '未申请'
  return '不支持'
})
const pushReadyText = (v?: boolean) => (v ? '正常' : '未就绪')
const pushLastTestText = computed(() => {
  const lt = store.pushLastTest || pushDiag.value?.lastTest
  if (!lt) return '尚未测试'
  return lt.ok ? '成功' : store.pushReasonText(lt.reason)
})
// P0-2：TURN 自填
const turnUrls = ref('')
const turnUsername = ref('')
const turnCredential = ref('')
const turnTesting = ref(false)
const turnTestResult = ref('')
// P3：用户互助转话站（实验，默认关）
const p2pOn = ref(false)
const p2pTesting = ref(false)
const p2pResult = ref('')

async function loadP2P() { p2pOn.value = await isP2PRelayEnabled() }
async function toggleP2P() {
  p2pOn.value = !p2pOn.value
  await setP2PRelayEnabled(p2pOn.value)
}
async function testP2P() {
  if (p2pTesting.value) return
  p2pTesting.value = true
  p2pResult.value = ''
  try {
    const r = await runP2PRelayPoC(5000)
    p2pResult.value = r.ok ? t('me.p2p.testOk', { ms: r.elapsedMs || 0 }) : t('me.p2p.testFail')
  } finally { p2pTesting.value = false }
}

async function loadTurnConfig() {
  const c = await getTurnConfig()
  if (c) {
    turnUrls.value = c.urls.join('\n')
    turnUsername.value = c.username
    turnCredential.value = c.credential
  }
}

async function saveTurn() {
  const urls = turnUrls.value.split(/[\n,]/).map(u => u.trim()).filter(Boolean)
  await saveTurnConfig({ urls, username: turnUsername.value.trim(), credential: turnCredential.value.trim() })
  flash(t('call.turn.saved'))
}

async function clearTurn() {
  await clearTurnConfig()
  turnUrls.value = ''
  turnUsername.value = ''
  turnCredential.value = ''
  turnTestResult.value = ''
  flash(t('call.turn.cleared'))
}

async function testTurn() {
  if (turnTesting.value) return
  turnTesting.value = true
  turnTestResult.value = ''
  try {
    // 先保存再测试
    const urls = turnUrls.value.split(/[\n,]/).map(u => u.trim()).filter(Boolean)
    await saveTurnConfig({ urls, username: turnUsername.value.trim(), credential: turnCredential.value.trim() })
    const r = await testTurnConnection()
    turnTestResult.value = r.detail
    flash(r.ok ? r.detail : 'TURN 测试失败')
  } finally { turnTesting.value = false }
}
async function loadPushPanel() {
  const [, nodes] = await Promise.all([store.pushDiagnostics(), store.getPushNodes()])
  pushNodeDraft.value = nodes.join('\n')
}

async function togglePush() {
  if (pushBusy.value) return
  pushBusy.value = true
  try {
    if (pushOn.value) {
      await store.unsubscribePush()
      flash('已关闭离线提醒')
    } else {
      const r = await store.subscribePush()
      flash(r.ok ? '离线提醒已开启' : store.pushReasonText(r.reason))
    }
    await loadPushPanel()
  } finally { pushBusy.value = false }
}

async function savePushNodes() {
  const nodes = store.parsePushNodes(pushNodeDraft.value)
  if (!nodes.length) { flash('请至少填写一位推送节点公钥'); return }
  pushNodeSaving.value = true
  try {
    await store.setPushNodes(nodes)
    flash('推送节点已保存并重新订阅')
    await loadPushPanel()
  } finally { pushNodeSaving.value = false }
}

async function doPushTest() {
  pushTestBusy.value = true
  try {
    const r = await store.testPushDetailed()
    flash(r.ok ? '测试推送已送达' : store.pushReasonText(r.reason))
    await store.pushDiagnostics()
  } finally { pushTestBusy.value = false }
}

// 一级页只显示转话站连通状态，配置一律去 /settings/network，不在「我」里铺开表单。
const relayStatusText = computed(() => {
  const { online, total } = relayCounts.value
  const s = relayStatus.value
  if (s === 'connected') return t('network.status.connected', { online, total })
  if (s === 'partial') return t('network.status.partial', { online, total })
  if (s === 'connecting') return t('network.status.connecting')
  return t('network.status.offline')
})

function refreshNotifyState() {
  if (typeof Notification === 'undefined') { notifyState.value = t('me.notify.unsupportedShort'); return }
  notifyState.value = Notification.permission === 'granted' ? t('me.notify.onDevice')
    : Notification.permission === 'denied' ? t('me.notify.browserOff') : t('common.unset')
}

// 进入「我」页时若浏览器权限还是默认态，主动请求一次（在用户手势链里，拒绝也不打扰）。
async function autoEnableNotify() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  try {
    const ok = await store.requestNotifyPermission()
    if (ok) refreshNotifyState()
  } catch { /* 用户拒绝或浏览器不支持，静默 */ }
}

async function enableNotify() {
  if (typeof Notification === 'undefined') { flash(t('settings.notify.unsupported')); return }
  if (Notification.permission === 'denied') { flash(t('settings.notify.deniedHint')); return }
  if (Notification.permission === 'granted') { flash(t('me.notify.alreadyOn')); return }
  notifyState.value = t('me.notify.applying')
  try {
    const ok = await store.requestNotifyPermission()
    refreshNotifyState()
    flash(ok ? t('settings.notify.on') : t('settings.notify.noPermission'))
  } catch {
    refreshNotifyState()
    flash(t('settings.notify.permissionError'))
  }
}

function flash(msg: string) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

async function doCheck() {
  checking.value = true
  updateInfo.value = await checkUpdate()
  if (!updateInfo.value) {
    updateInfo.value = await new Promise<UpdateInfo | null>(resolve => {
      let done = false
      probeNetworkVersion(info => {
        if (done) return
        done = true
        resolve({ current: VERSION, latest: info.version, url: info.url, hasUpdate: true, source: t('me.network.status', { n: info.signals }) })
      }, 7000)
      setTimeout(() => { if (!done) { done = true; resolve(null) } }, 8000)
    })
  }
  checking.value = false
  if (!updateInfo.value) flash(t('about.check.fail'))
}

// 应用内升级：四态（发现新版本 / 更新中 / 更新完成 / 更新失败）统一由 UpgradeFlow 组件负责，
// 与 AboutView 的「检查更新」共用同一份实现——升级永远在本 App 内完成，绝不开外部浏览器。
function loadMyProfile() {
  if (!store.myPub) return
  getProfile(store.myPub).then(p => {
    myName.value = p?.displayName || ''
    myAvatar.value = p?.avatar || ''
    myBio.value = p?.bio || ''
  }).catch(() => { /* 还没资料 */ })
}
onMounted(() => {
  refreshNotifyState()
  void loadPushPanel()
  void loadTurnConfig()
  void loadP2P()
  autoEnableNotify()
  loadMyProfile()
  relayTimer = setInterval(() => { relayStatus.value = relay.getStatus(); relayCounts.value = relay.getStatusCounts() }, 2000)
})
onUnmounted(() => { if (relayTimer) clearInterval(relayTimer) })
onActivated(() => { loadMyProfile(); void store.meetRefresh() })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--top"><span class="nc-header__title">{{ t('me.title') }}</span></header>

    <div class="nc-page__body nc-page__scroll nc-me__body">
      <!-- 头像区 = 我的资料；编辑资料仍是独立入口，两者不再互相打架 -->
      <div class="nc-profile-hero nc-u-cursor" @click="router.push('/me/profile')">
        <span class="nc-avatar nc-avatar--lg">
          <img v-if="myAvatar" :src="myAvatar" :alt="t('me.avatar')" />
          <template v-else>{{ myName ? myName.slice(0, 1) : t('me.title') }}</template>
        </span>
        <div class="nc-profile-hero__meta">
          <div class="nc-profile-hero__name">{{ myName || t('me.title') }}</div>
          <div class="nc-profile-hero__id">{{ displayNC ? `${t('me.nc.label')} · ${displayNC}` : myBio }}</div>
        </div>
      </div>

      <!-- 分组一：身份资料 -->
      <div class="nc-cellgrp nc-u-mt-3">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/profile/edit')">
          <span class="nc-cell__label">{{ t('profile.edit.title') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/nc')">
          <span class="nc-cell__label">{{ t('me.myNC') }}</span>
          <span class="nc-cell__value">{{ displayNC }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/phrase')">
          <span class="nc-cell__label">{{ t('me.identityCode') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/me/qr')">
          <span class="nc-cell__label">{{ t('me.myQr') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 设置总入口 / 账号安全 / 隐私 / 设备：审计发现手机端原先无入口 -->
      <div class="nc-cellgrp nc-u-mt-3">
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings')">
          <span class="nc-cell__label">设置</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/account/security')">
          <span class="nc-cell__label">账号与安全</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/privacy')">
          <span class="nc-cell__label">隐私</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/devices')">
          <span class="nc-cell__label">我的设备</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 分组二：设置与工具 -->
      <div class="nc-cellgrp">

        <!-- 通知权限（浏览器基础） -->
        <div class="nc-cell" role="button" tabindex="0" @click="enableNotify">
          <span class="nc-cell__label">{{ t('me.notify.title') }}</span>
          <span class="nc-cell__value">{{ notifyState }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <!-- 层 1：来电通知（Web Push） -->
        <div class="nc-cell nc-push-cell">
          <span class="nc-cell__label">开启离线提醒</span>
          <span class="nc-cell__value">{{ pushOn ? t('me.push.on') : t('me.push.off') }}</span>
          <button
            class="nc-push-switch"
            :class="{ 'is-on': pushOn }"
            :disabled="pushBusy"
            :aria-label="pushOn ? t('me.push.off') : t('me.push.on')"
            @click="togglePush"
          ><span class="nc-push-switch__dot"></span></button>
        </div>
        <div class="nc-push-note">开启离线提醒至少需要一位好友，或你自己的其他设备运行推送节点。NoChat 没有中心网关，也不会把消息内容交给提醒服务。</div>
        <div class="nc-push-diag">
          <div class="nc-push-diag__row"><span>通知权限</span><b>{{ pushPermissionText }}</b></div>
          <div class="nc-push-diag__row"><span>Service Worker</span><b>{{ pushReadyText(pushDiag?.swRegistered) }}</b></div>
          <div class="nc-push-diag__row"><span>浏览器订阅</span><b>{{ pushReadyText(pushDiag?.browserSubscribed) }}</b></div>
          <div class="nc-push-diag__row"><span>本地授权有效性</span><b>{{ pushReadyText(pushDiag?.localSubscriptionValid) }}</b></div>
          <div class="nc-push-diag__row"><span>中继数量</span><b>{{ pushDiag?.relayCount ?? 0 }}</b></div>
          <div class="nc-push-diag__row"><span>服务节点数量</span><b>{{ pushDiag?.nodeCount ?? 0 }}</b></div>
          <div class="nc-push-diag__row"><span>首选节点</span><b class="nc-push-diag__mono">{{ pushDiag?.primaryNode || '未设置' }}</b></div>
          <div class="nc-push-diag__row"><span>最近测试推送结果</span><b>{{ pushLastTestText }}</b></div>
          <div v-if="pushDiag?.platformNotes?.length" class="nc-push-diag__notes">
            <span>平台能力说明</span>
            <p v-for="(note, idx) in pushDiag.platformNotes" :key="idx">{{ note }}</p>
          </div>
        </div>
        <div class="nc-push-node">
          <label>推送节点公钥（逗号或换行分隔）</label>
          <textarea v-model="pushNodeDraft" rows="3" placeholder="填写好友或自己其他设备的公钥"></textarea>
          <div class="nc-push-node__actions">
            <button class="nc-btn nc-btn--sm" :disabled="pushNodeSaving" @click="savePushNodes">{{ pushNodeSaving ? '保存中…' : '保存并重新订阅' }}</button>
            <button class="nc-btn nc-btn--ghost nc-btn--sm" :disabled="pushTestBusy" @click="doPushTest">{{ pushTestBusy ? '测试中…' : '测试推送' }}</button>
          </div>
        </div>
        <div v-if="isPhone" class="nc-cell" role="button" tabindex="0" @click="router.push('/add-friend/scan')">
          <span class="nc-cell__label">{{ t('friend.scan.title') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/appearance')">
          <span class="nc-cell__label">{{ t('me.theme.title') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/language')">
          <span class="nc-cell__label">{{ t('settings.language') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
        <!-- P0-2：通话 TURN 中继 -->
        <!-- P3：用户互助转话站（opt-in，救命备份） -->
        <div class="nc-cell nc-push-cell">
          <span class="nc-cell__label">{{ t('me.p2p.title') }}</span>
          <span class="nc-cell__value">{{ p2pOn ? t('me.p2p.on') : t('me.p2p.off') }}</span>
          <button class="nc-push-switch" :class="{ 'is-on': p2pOn }" :aria-label="t('me.p2p.title')" @click="toggleP2P"><span class="nc-push-switch__dot"></span></button>
        </div>
        <div v-if="p2pOn" class="nc-turn-detail">
          <p class="nc-turn-hint">{{ t('me.p2p.warn') }}</p>
          <div class="nc-turn-actions">
            <button class="nc-btn nc-btn--primary nc-btn--sm" :disabled="p2pTesting" @click="testP2P">{{ p2pTesting ? t('common.loading') : t('me.p2p.test') }}</button>
          </div>
          <p v-if="p2pResult" class="nc-turn-result">{{ p2pResult }}</p>
        </div>

        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/network')">
          <span class="nc-cell__label">{{ t('call.turn.title') }}</span>
          <span class="nc-cell__value">{{ turnUrls ? t('call.turn.on') : t('call.turn.off') }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>

        <!-- TURN 详情：只在配置了或展开时显示 -->
        <div v-if="turnUrls || turnUsername" class="nc-turn-detail">
          <div class="nc-turn-row">
            <span class="nc-turn-label">{{ t('call.turn.urls') }}</span>
            <textarea v-model="turnUrls" class="nc-input nc-turn-textarea" rows="2" placeholder="turn:host:3478" />
          </div>
          <div class="nc-turn-row">
            <span class="nc-turn-label">{{ t('call.turn.username') }}</span>
            <input v-model="turnUsername" class="nc-input" placeholder="TURN 用户名" />
          </div>
          <div class="nc-turn-row">
            <span class="nc-turn-label">{{ t('call.turn.password') }}</span>
            <input v-model="turnCredential" class="nc-input" type="password" placeholder="TURN 密码" />
          </div>
          <div class="nc-turn-actions">
            <button class="nc-btn nc-btn--primary nc-btn--sm" :disabled="turnTesting" @click="testTurn">{{ turnTesting ? t('common.loading') : t('call.turn.test') }}</button>
            <button class="nc-btn nc-btn--ghost nc-btn--sm" @click="saveTurn">{{ t('call.turn.save') }}</button>
            <button class="nc-btn nc-btn--ghost nc-btn--sm" @click="clearTurn">{{ t('call.turn.clear') }}</button>
          </div>
          <p v-if="turnTestResult" class="nc-turn-result">{{ turnTestResult }}</p>
          <p class="nc-turn-hint">{{ t('call.turn.hint') }}</p>
        </div>

        <div class="nc-cell" role="button" tabindex="0" @click="router.push('/settings/network')">
          <span class="nc-cell__label">{{ t('settings.relayStation') }}</span>
          <span class="nc-cell__value">
            <span v-if="relayStatus === 'connected'" class="nc-relay-dot nc-relay-dot--ok"></span>
            <span v-else-if="relayStatus === 'partial' || relayStatus === 'connecting'" class="nc-relay-dot nc-relay-dot--wait"></span>
            <span v-else class="nc-relay-dot nc-relay-dot--off"></span>
            {{ relayStatusText }}
          </span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 分组三：关于 -->
      <div class="nc-cellgrp">
        <div class="nc-cell" role="button" tabindex="0" @click="doCheck">
          <span class="nc-cell__label">{{ t('me.update.check') }}</span>
          <span class="nc-cell__value">{{ checking ? t('about.check.checking') : '' }}</span>
        </div>
        <div class="nc-cell" role="button" tabindex="0" @click="aboutOpen = true">
          <span class="nc-cell__label">{{ t('settings.about') }}</span>
          <span class="nc-cell__value">v{{ VERSION }}</span>
          <NcIcon class="nc-cell__chev" name="chevron-right" :size="18" />
        </div>
      </div>

      <!-- 检查结果：只在有结果时出现，不再铺长文 -->
      <div v-if="updateInfo" class="nc-card nc-u-mt-4">
        <!-- 2026-12-14：升级一律在 App 内做，绝不开外部浏览器（那边没身份，会落到安装/创建页） -->
        <div v-if="updateInfo.hasUpdate" class="nc-u-title-primary">{{ t('about.check.available', { version: updateInfo.latest }) }}</div>
        <div v-else class="nc-u-success nc-u-strong">{{ t('about.check.latest') }} · v{{ updateInfo.current }}</div>
      </div>
      <!-- 升级四态卡片：重载回来（说明本次升级可能已生效）时即便没有检查结果也要显示完成态 -->
      <UpgradeFlow class="nc-u-mt-3" :info="updateInfo" />
    </div>

    <!-- 关于 -->
    <div v-if="aboutOpen" class="nc-overlay" @click.self="aboutOpen = false">
      <div class="nc-sheet nc-u-center">
        <div class="nc-onboard__brand nc-u-title-primary">{{ t('settings.about') }}</div>
        <p class="nc-hint">{{ t('about.version') }} {{ VERSION }}</p>
        <p class="nc-hint">{{ t('about.e2ee') }} · {{ t('about.e2ee.desc') }}</p>
        <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-2" @click="aboutOpen = false">{{ t('common.close') }}</button>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 批次2视觉接线 */

.nc-profile-hero { border: 1px solid var(--border); border-radius: 12px; }
.nc-cellgrp .nc-cell { min-height: 52px; }
.nc-push-cell { display: flex; align-items: center; }
.nc-push-switch { width: 44px; height: 26px; margin-left: auto; padding: 0; border: 0; border-radius: 13px; background: var(--border-strong); cursor: pointer; position: relative; transition: background 0.2s; flex: none; }
.nc-push-switch.is-on { background: var(--primary); }
.nc-push-switch__dot { position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: left 0.2s; }
.nc-push-switch.is-on .nc-push-switch__dot { left: 21px; }
.nc-push-gw { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nc-turn-detail { padding: 12px 16px; background: var(--surface-tint); border-top: 1px solid var(--row-line); }
.nc-turn-row { margin-bottom: 10px; }
.nc-turn-label { display: block; margin-bottom: 4px; font-size: 11px; color: var(--text-tertiary); }
.nc-turn-textarea { min-height: 60px; resize: vertical; font-family: monospace; font-size: 12px; }
.nc-turn-actions { display: flex; gap: 8px; }
.nc-turn-result { margin: 8px 0 0; font-size: 12px; color: var(--text-secondary); }
.nc-turn-hint { margin: 8px 0 0; font-size: 11px; color: var(--text-tertiary); line-height: 1.4; }
.nc-push-test { margin-left: 8px; border: 0; background: transparent; color: var(--primary); font-size: 12px; cursor: pointer; flex: none; }


.nc-push-note { padding: 6px 16px 8px; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.nc-push-diag { padding: 0 16px 8px; }
.nc-push-diag__row { display: flex; gap: 12px; justify-content: space-between; min-height: 30px; align-items: center; font-size: 13px; color: var(--text-secondary); }
.nc-push-diag__row b { color: var(--text); font-weight: 600; }
.nc-push-diag__mono { max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: monospace; font-size: 11px; }
.nc-push-diag__notes { margin-top: 6px; font-size: 12px; color: var(--text-secondary); }
.nc-push-diag__notes p { margin: 4px 0; line-height: 1.5; }
.nc-push-node { padding: 8px 16px 14px; }
.nc-push-node label { display: block; margin-bottom: 6px; font-size: 12px; color: var(--text-secondary); }
.nc-push-node textarea { width: 100%; box-sizing: border-box; padding: 10px; resize: vertical; font-family: monospace; font-size: 12px; }
.nc-push-node__actions { display: flex; gap: 8px; margin-top: 8px; }
.nc-push-node__actions .nc-btn { flex: 1; min-height: 40px; }
</style>

