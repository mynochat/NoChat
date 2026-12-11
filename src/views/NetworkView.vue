<script setup lang="ts">
// 网络与转话站（02 篇 §3.2 第 54 条 / §8.4 / §8.8；画布没有独立锚点）
//
// 这一屏要回答三件事，且都不能糊：
//   1. 现在连上了没有 —— 三色状态点 + 「x/y 条在线」，2 秒刷新一次；
//   2. 境内/近场路由是否可用 —— 分布式可达：靠用户自助添加中继 + 公共种子中继 + P2P 直连，
//      没有任何主体办 ICP 的义务；ICP 只是个别节点的可选展示信息，不作为启用门槛；
//   3. 这条挂了怎么办 —— 列出每个节点 + 失败时给「换一个」。
//
// 视图不许 import core，所有默认池/体检结果都由 store 出（relayPool / relayPresets /
// relayGaps / domesticRelayReady / failoverRelay）。
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { relay } from '../core/relay'
import type { RelayHealth, RelayStatus } from '../core/relay'
import type { RelayPreset } from '../core/config'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const store = useAppStore()
const { t, locale } = useI18n()

const health = ref<RelayHealth[]>([])
const status = ref<RelayStatus>(relay.getStatus())
const counts = ref(relay.getStatusCounts())
const toast = ref('')
let timer: ReturnType<typeof setInterval> | null = null

const presets = computed<RelayPreset[]>(() => store.relayPresets())
const gaps = computed<string[]>(() => store.relayGaps())
const domesticReady = computed(() => store.domesticRelayReady())

/** 每个节点一行：预置信息（境内/境外、实测）+ 实时健康度/失败原因 */
const rows = computed(() => presets.value.map(p => {
  const h = health.value.find(x => x.url === p.url)
  return {
    preset: p,
    state: h?.state ?? 'offline',
    reason: h?.reason ?? '',
    verified: p.verified,
    reconnectCount: h?.reconnectCount ?? 0
  }
}))

const statusText = computed(() => {
  if (status.value === 'connected') return t('network.status.connected', { online: counts.value.online, total: counts.value.total })
  if (status.value === 'partial') return t('network.status.partial', { online: counts.value.online, total: counts.value.total })
  if (status.value === 'connecting') return t('network.status.connecting')
  return t('network.status.offline')
})
const statusDot = computed(() => {
  if (status.value === 'connected') return 'nc-relay-dot--ok'
  if (status.value === 'partial' || status.value === 'connecting') return 'nc-relay-dot--wait'
  return 'nc-relay-dot--off'
})

function stateText(s: RelayHealth['state']) {
  if (s === 'connected') return t('network.node.online')
  if (s === 'connecting') return t('network.node.connecting')
  return t('network.status.offline')
}
function stateDot(s: RelayHealth['state']) {
  if (s === 'connected') return 'nc-relay-dot--ok'
  if (s === 'connecting') return 'nc-relay-dot--wait'
  return 'nc-relay-dot--off'
}

/** 节点短名：wss://relay.damus.io → relay.damus.io */
function hostOf(url: string) {
  return url.replace(/^wss?:\/\//, '').replace(/\/.*$/, '')
}

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3200)
}

function refresh() {
  health.value = relay.getHealth()
  status.value = relay.getStatus()
  counts.value = relay.getStatusCounts()
}

function retry() {
  // 立刻清退避重建连接；只 configure 不建连，按钮点了等于没点
  relay.reconnect()
  store.configureRelay()
  refresh()
  setTimeout(refresh, 300)
  flash(t('network.retry.toast'))
}

/** 换一个：真正切到下一条候选节点，不能再只弹提示不动作。 */
function switchAway(url: string) {
  const next = store.failoverRelay(url, [])
  if (!next) { flash(t('network.switch.empty')); return }
  relay.switchRelay(url, next.url)
  refresh()
  setTimeout(refresh, 300)
  flash(t('network.switch.done', { host: hostOf(next.url) }))
}

onMounted(() => {
  refresh()
  timer = setInterval(refresh, 2000)
})
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <section class="nc-page nc-page--form">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.back()">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
      </button>
      <span class="nc-header__title">{{ t('network.title') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body nc-page__scroll w-body">
      <!-- 总状态 -->
      <div class="nc-cellgrp">
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('network.status.label') }}</span>
          <span class="nc-cell__value">
            <span class="nc-relay-dot" :class="statusDot"></span>{{ statusText }}
          </span>
        </div>
        <div class="nc-cell">
          <span class="nc-cell__label">{{ t('network.domestic.label') }}</span>
          <span class="nc-cell__value">{{ domesticReady ? t('network.domestic.enabled') : t('network.domestic.disabled') }}</span>
        </div>
      </div>

      <!-- 节点清单 -->
      <div class="nc-cellgrp">
        <div v-for="r in rows" :key="r.preset.url" class="nc-cell w-node">
          <span class="w-node__main">
            <span class="w-node__host">
              <span class="nc-relay-dot" :class="stateDot(r.state)"></span>{{ hostOf(r.preset.url) }}
            </span>
            <span class="w-node__meta">
              {{ r.preset.region === 'cn' ? t('network.region.cn') : t('network.region.overseas') }}
              <template v-if="r.preset.region === 'cn'">
                · {{ r.preset.icp ? t('network.node.filing', { icp: r.preset.icp }) : t('network.node.selfBuilt') }}
              </template>
              · {{ stateText(r.state) }}<template v-if="r.verified"> · 已实测可达</template><template v-if="r.state === 'offline' && r.reason"> · {{ r.reason }}</template>
            </span>
          </span>
          <button v-if="r.state !== 'connected'" class="nc-cell__act" @click="switchAway(r.preset.url)">{{ t('network.node.switch') }}</button>
        </div>
      </div>

      <button class="nc-btn nc-btn--secondary nc-btn--block" @click="retry">{{ t('network.reconnect') }}</button>

      <!-- 体检缺口：路由冗余不足时如实说出来（分布式口径，不查 ICP） -->
      <div v-if="gaps.length" class="w-gap">
        <p v-for="g in gaps" :key="g" class="w-gap__line">{{ g }}</p>
        <p class="w-gap__line">{{ t('network.gap.notice') }}</p>
      </div>

      <div class="nc-honest nc-u-mt-4">
        <p class="nc-honest__lead">{{ t('network.honest.lead') }}</p>
        <p>{{ t('network.honest.relay') }}</p>
        <p>{{ t('network.honest.failover') }}</p>
      </div>
    </div>

    <div v-if="toast" class="nc-toast">{{ toast }}</div>
  </section>
</template>

<style scoped>
/* 画布 .formpage：底 --form-bg、padding 16 */
.w-body { padding: 16px; }

/* 节点行：上下两行（地址 + 元信息），右侧留按钮 */
.w-node { align-items: flex-start; gap: 10px; }
.w-node__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.w-node__host {
  display: flex; align-items: center;
  font-size: 15px; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.w-node__meta { font-size: 12px; color: var(--text-tertiary); }

/* 体检缺口提示条：画布 .banner--warn 的语义色，这里只做文字块 */
.w-gap {
  margin-top: 12px; padding: 12px 14px;
  background: var(--danger-soft); border: 1px solid var(--danger-border); border-radius: 10px;
  font-size: 13px; line-height: 1.6; color: var(--danger-ink);
}
.w-gap__line { margin: 0 0 6px; }
.w-gap__line:last-child { margin-bottom: 0; }
</style>
