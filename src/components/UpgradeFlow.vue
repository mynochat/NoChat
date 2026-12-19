<script setup lang="ts">
// 应用内升级四态卡片（NC-403 发现新版本 / NC-404 更新中 / NC-405 更新完成 / NC-406 更新失败）
//
// 只有一个实现：AboutView「检查更新」与 MeView「升级卡片」都挂这个组件，
// 流程与状态不复制第二份（铁律：升级永远在本 App 内完成，绝不开外部浏览器）。
// 进度只反映能观测到的真实阶段（download → verify → install），不编假百分比；
// 「更新完成」只在重载后真实 VERSION 确实变了且达到目标版本时才出现（见 core/upgrade.ts）。
import { computed, ref, watch } from 'vue'
import NcIcon from './NcIcon.vue'
import { useI18n } from '../i18n/composables/useI18n'
import type { MessageKey } from '../i18n/types'
import type { UpdateInfo } from '../core/update'
import { VERSION } from '../core/update'
import {
  resolveUpgradeDone,
  runUpgrade,
  type UpgradeFailure,
  type UpgradeStage,
} from '../core/upgrade'

const props = defineProps<{ info?: UpdateInfo | null }>()

const { t } = useI18n()

type Phase = 'idle' | 'confirm' | 'running' | 'done' | 'failed'

/** 三步顺序＝真实阶段顺序，用来做「更新中」的高亮与进度行 */
const STEPS: readonly { stage: UpgradeStage; key: MessageKey }[] = [
  { stage: 'downloading', key: 'about.upgrade.step1' },
  { stage: 'verifying', key: 'about.upgrade.step2' },
  { stage: 'installing', key: 'about.upgrade.step3' },
]

/** 重载回来的第一眼就判断「这次升级到底成没成」——靠标记 + 真实版本，不靠猜。 */
const doneVersion = ref(resolveUpgradeDone(VERSION) || '')
const phase = ref<Phase>(doneVersion.value ? 'done' : 'idle')
const stage = ref<UpgradeStage | null>(null)
const targetVersion = ref('')
const failedReason = ref<UpgradeFailure | ''>('')

const currentVersion = computed(() => props.info?.current || VERSION)
const latestVersion = computed(() => props.info?.latest || targetVersion.value)
const stageIndex = computed(() => (stage.value ? STEPS.findIndex(s => s.stage === stage.value) : -1))

const progressText = computed(() => {
  const idx = stageIndex.value
  if (idx < 0) return ''
  return t('about.upgrade.step', { i: idx + 1, n: STEPS.length, name: t(STEPS[idx].key) })
})

watch(
  () => props.info,
  next => {
    if (!next?.hasUpdate) return
    targetVersion.value = next.latest
    // 用户已经点了「稍后」或正在跑流程时，不再把卡片重新弹出来
    if (phase.value === 'idle') phase.value = 'confirm'
  },
  { immediate: true },
)

/** 开始 / 重试：同一条流程，失败态点「重试」走的也是这里 */
async function start() {
  if (phase.value === 'running') return
  failedReason.value = ''
  stage.value = 'downloading'
  phase.value = 'running'
  const r = await runUpgrade({
    targetVersion: targetVersion.value || VERSION,
    onStage: next => { stage.value = next },
  })
  if (r.ok) return // 页面即将被同源重载替换；完成态由重载后的标记判定
  failedReason.value = r.reason
  stage.value = null
  phase.value = 'failed'
}

/** 「稍后」/「稍后再说」：收起卡片，回到普通页面 */
function dismiss() {
  phase.value = 'idle'
  stage.value = null
}

/** 「重启应用」：完成态只剩一次同源刷新（不跳外部浏览器） */
function restart() {
  try {
    location.reload()
  } catch { /* 极端环境：什么都不做，绝不跳外部 */ }
}
</script>

<template>
  <section v-if="phase !== 'idle'" class="uf" :data-phase="phase">
    <!-- ① NC-403 发现新版本 -->
    <template v-if="phase === 'confirm'">
      <h3 class="uf__title">{{ t('about.upgrade.title') }}</h3>
      <p class="uf__sub">{{ t('about.upgrade.sub') }}</p>
      <div class="uf__flow">
        <span class="uf__ver">{{ 'v' + currentVersion }}</span>
        <NcIcon class="uf__arrow" name="chevron-right" :size="16" />
        <span class="uf__ver uf__ver--new">{{ 'v' + latestVersion }}</span>
      </div>
      <div class="uf__panel">
        <p class="uf__panel-title">{{ t('about.upgrade.thisUpdate') }}</p>
        <ul class="uf__list">
          <li>{{ t('about.upgrade.b1') }}</li>
          <li>{{ t('about.upgrade.b2') }}</li>
        </ul>
      </div>
      <div class="uf__actions">
        <button class="nc-btn nc-btn--primary nc-btn--block uf__primary" @click="start">
          {{ t('about.upgrade.now') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block" @click="dismiss">
          {{ t('about.upgrade.later') }}
        </button>
      </div>
    </template>

    <!-- ② NC-404 更新中 -->
    <template v-else-if="phase === 'running'">
      <h3 class="uf__title">{{ t('about.upgrade.doing') }}</h3>
      <p class="uf__sub">{{ t('about.upgrade.keepForeground') }}</p>
      <p v-if="stage === 'downloading'" class="uf__downloading">{{ t('about.upgrade.downloading') }}</p>
      <ol class="uf__steps">
        <li
          v-for="(step, i) in STEPS"
          :key="step.stage"
          class="uf__step"
          :class="{ 'is-done': stageIndex > i, 'is-active': stageIndex === i }"
        >
          <span class="uf__step-idx">
            <NcIcon v-if="stageIndex > i" name="check" :size="14" />
            <template v-else>{{ i + 1 }}</template>
          </span>
          <span class="uf__step-name">{{ t(step.key) }}</span>
        </li>
      </ol>
      <p v-if="progressText" class="uf__progress">{{ progressText }}</p>
    </template>

    <!-- ③ NC-405 更新完成（只有真实版本变了才会走到这里） -->
    <template v-else-if="phase === 'done'">
      <div class="uf__badge uf__badge--ok"><NcIcon name="check" :size="18" /></div>
      <h3 class="uf__title">{{ t('about.upgrade.done') }}</h3>
      <p class="uf__sub uf__sub--strong">{{ t('about.upgrade.doneTo', { version: doneVersion }) }}</p>
      <p class="uf__sub">{{ t('about.upgrade.doneSub') }}</p>
      <div class="uf__actions">
        <button class="nc-btn nc-btn--primary nc-btn--block uf__primary" @click="restart">
          {{ t('about.upgrade.restart') }}
        </button>
      </div>
    </template>

    <!-- ④ NC-406 更新失败 -->
    <template v-else>
      <div class="uf__badge uf__badge--fail"><NcIcon name="alert-circle" :size="18" /></div>
      <h3 class="uf__title">{{ t('about.upgrade.failed') }}</h3>
      <p class="uf__sub">{{ t('about.upgrade.failedSub') }}</p>
      <div class="uf__panel uf__panel--fail">
        <p class="uf__panel-title">{{ t('about.upgrade.failedTitle') }}</p>
        <p class="uf__panel-note">{{ t('about.upgrade.failedNote') }}</p>
      </div>
      <div class="uf__actions">
        <button class="nc-btn nc-btn--primary nc-btn--block uf__primary" @click="start">
          {{ t('about.upgrade.retry') }}
        </button>
        <button class="nc-btn nc-btn--ghost nc-btn--block" @click="dismiss">
          {{ t('about.upgrade.later2') }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.uf {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: var(--space-4);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  text-align: center;
}
.uf__badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-bottom: var(--space-2);
  border-radius: 50%;
}
.uf__badge--ok { background: var(--success-soft); color: var(--success); }
.uf__badge--fail { background: var(--danger-soft); color: var(--danger); }
.uf__title { margin: 0; font-size: calc(18px * var(--font-scale)); line-height: 24px; font-weight: 700; color: var(--text); }
.uf__sub { margin: var(--space-2) 0 0; font-size: calc(13px * var(--font-scale)); line-height: 20px; color: var(--text-secondary); }
.uf__sub--strong { color: var(--text); font-weight: 600; }
.uf__flow {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
.uf__ver {
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--surface-tint);
  color: var(--text-tertiary);
  font-size: calc(13px * var(--font-scale));
  font-weight: 600;
}
.uf__ver--new { background: var(--primary-soft); color: var(--primary); }
.uf__arrow { color: var(--text-tertiary); }
.uf__panel {
  width: 100%;
  margin-top: var(--space-4);
  padding: var(--space-3);
  background: var(--surface-tint);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  text-align: left;
}
.uf__panel--fail { background: var(--danger-soft); border-color: var(--danger-border); }
.uf__panel-title { margin: 0; font-size: calc(13px * var(--font-scale)); font-weight: 600; color: var(--text); }
.uf__panel-note { margin: var(--space-1) 0 0; font-size: calc(12px * var(--font-scale)); line-height: 18px; color: var(--text-secondary); }
.uf__list { margin: var(--space-2) 0 0; padding-left: 18px; font-size: calc(12px * var(--font-scale)); line-height: 20px; color: var(--text-secondary); }
.uf__downloading { margin: var(--space-3) 0 0; font-size: calc(13px * var(--font-scale)); color: var(--primary); font-weight: 600; }
.uf__steps { width: 100%; margin: var(--space-4) 0 0; padding: 0; list-style: none; }
.uf__step {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 40px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
  color: var(--text-tertiary);
  font-size: calc(13px * var(--font-scale));
}
.uf__step.is-active { background: var(--primary-soft); color: var(--primary); font-weight: 600; }
.uf__step.is-done { color: var(--text-secondary); }
.uf__step-idx {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 50%;
  background: var(--surface-tint);
  font-size: calc(11px * var(--font-scale));
  font-weight: 700;
}
.uf__step.is-active .uf__step-idx { background: var(--primary); color: var(--on-primary); }
.uf__step.is-done .uf__step-idx { background: var(--success-soft); color: var(--success); }
.uf__step-name { min-width: 0; }
.uf__progress { margin: var(--space-3) 0 0; font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); }
.uf__actions { width: 100%; margin-top: var(--space-4); display: flex; flex-direction: column; gap: var(--space-2); }
.uf__primary { min-height: 48px; border-radius: var(--radius-md); }
</style>
