<script setup lang="ts">
import NcIcon from '../components/NcIcon.vue'
// 身份入口页 · 严格对齐画布 **NC-147｜浅色｜身份入口**（2026-12-14 重做）
//
// 画布实测（390×844，图层坐标直接换算成 CSS）：
//   logo      70×70  @ y150
//   标题      22px  @ y254「创建或接入身份」
//   副标题    14px/22 @ y292、y314 两行（#5f6772）
//   主按钮    326×48 @ y406 底 #2f6fed 白字 16-600，**无图标**
//   次按钮    326×48 @ y464 底 #ededed 深字 16-600，**无图标**
//   提示行    12px  @ y546（#7e858f）「已有 12 个词，或旧设备还在手上，都可以接进来。」
//   说明卡    342×92 @ y584 白底 1px 描边，18px 盾牌图标 + 两行 12px（#5f6772）
//   版本号    12px  @ y790 居中（#7e858f）
//
// 与旧版的差别（老板 2026-12-14 指出）：旧版两个按钮都带图标、次按钮是白底蓝字描边、
// 且缺「12 个词」提示行与安全说明卡 —— 全部按画布改掉。铁律：按钮内不放图标。
import { useRouter } from 'vue-router'
import { VERSION } from '../core/update'
import { canCreateIdentity } from '../core/device'
import { useI18n } from '../i18n/composables/useI18n'

const router = useRouter()
const { t } = useI18n()
const logoSrc = (window as any).__NC_LOGO__ || (import.meta.env.BASE_URL + 'nc-logo-vector.svg')

// 消费端硬闸（2026-12-15 全局审查）：PC / 平板不能在本机新建身份，只能接入已有身份。
const canCreate = canCreateIdentity()

function create() { router.push('/identity/create') }
/** 已有身份 → 直接输入 12 词身份码（#1022：手机「我已有身份」不再绕道等待旧设备扫码页） */
function existing() { router.push('/identity/input') }
/** PC / 平板接入：本机出登录码，手机扫码批准 */
function scanIn() { router.push('/add-device?role=new') }
/** PC / 平板接入：直接输入 12 词身份码 */
function inputCode() { router.push('/identity/input') }
</script>

<template>
  <section class="nc-page nc-page--list identity">
    <img class="identity__logo" :src="logoSrc" alt="NoChat" />

    <!-- PC / 平板：不能在本机创建身份，只能接入已有身份 -->
    <template v-if="!canCreate">
      <h2 class="identity__h2">这台电脑还不能创建身份</h2>
      <p class="identity__tag" style="display:none">身份只能在手机上创建。这台电脑请用手机扫码接入，或输入 12 词身份码。</p>

      <button class="identity__main" @click="scanIn">用手机扫码接入</button>
      <button class="identity__sub" @click="inputCode">输入身份码</button>

      <p class="identity__hint" style="display:none">已有 12 个词？直接输入即可接入；通讯录会同步，聊天记录不会。</p>
    </template>

    <template v-else>
      <h2 class="identity__h2">{{ t('identity.create.title') }}</h2>
      <p class="identity__tag" style="display:none">{{ t('identity.create.desc') }}</p>

      <button class="identity__main" @click="create">{{ t('identity.create.cta') }}</button>
      <button class="identity__sub" @click="existing">{{ t('identity.create.have') }}</button>

      <p class="identity__hint" style="display:none">{{ t('identity.create.hint') }}</p>
    </template>

    <div class="identity__note" style="display:none">
      <NcIcon name="shield" :size="18" class="identity__note-ico" />
      <div class="identity__note-body">
        <span>{{ t('identity.create.note1') }}</span>
        <span>{{ t('identity.create.note2') }}</span>
      </div>
    </div>

    <div class="identity__version">{{ t('identity.version', { version: VERSION }) }}</div>
  </section>
</template>

<style scoped>
.identity {
  flex: 1; display: flex; flex-direction: column; align-items: center;
  /* 画布 y150 减去设计稿状态栏 44 = 106 */
  padding: 106px 24px 24px; text-align: center;
  /* 身份入口是浅色画布：低版本 iPhone 跟随系统深色会看不清按钮，强制浅色语义色。 */
  color-scheme: light;
  background: #f7f7f9; color: #111318;
  --text: #111318; --text-secondary: #5f6772; --text-tertiary: #7e858f;
  --primary: #2f6fed; --on-primary: #ffffff; --surface: #ffffff;
  --surface-tint: #ededed; --bg-subtle: #f7f7f9; --list-bg: #f7f7f9;
  --border: #e5e9f2; --row-line: #e5e9f2;
}

.identity__logo { width: 70px; height: 70px; border-radius: 16px; flex: none; }

/* y254：logo 底 220 + 34 */
.identity__h2 {
  margin: 34px 0 0; font-size: calc(22px * var(--font-scale)); line-height: 29px; font-weight: 700;
  color: var(--text); letter-spacing: 0;
}

/* y292：标题底 283 + 9；两行，宽 308 居中 */
.identity__tag {
  margin: 9px 0 0; max-width: 308px;
  font-size: calc(14px * var(--font-scale)); line-height: 22px; color: var(--text-secondary);
}

/* y406：副标题底 332 + 74；326 宽 = 342 - 8×2 */
.identity__main {
  width: calc(100% - 16px); min-height: 48px; margin-top: 74px;
  display: flex; align-items: center; justify-content: center;
  background: #2f6fed; color: #ffffff;
  -webkit-appearance: none; appearance: none;
  border: none; border-radius: 12px;
  font-size: calc(16px * var(--font-scale)); font-weight: 600; font-family: inherit; cursor: pointer;
}

/* y464：主按钮底 454 + 10 */
.identity__sub {
  width: calc(100% - 16px); min-height: 48px; margin-top: 10px;
  display: flex; align-items: center; justify-content: center;
  background: #ededed; color: #111318;
  -webkit-appearance: none; appearance: none;
  border: none; border-radius: 12px;
  font-size: calc(16px * var(--font-scale)); font-weight: 600; font-family: inherit; cursor: pointer;
}

/* y546：次按钮底 512 + 34 */
.identity__hint {
  margin: 34px 0 0; max-width: 274px;
  font-size: calc(12px * var(--font-scale)); line-height: 16px; color: var(--text-tertiary);
}

/* y584：提示行底 562 + 22；342×92，白底 1px 描边。
   内边距按画布量：左 15 / 右 10 / 上下 18，图标 18 + 间距 11 → 文案区正好 288 宽（设计稿两行）。 */
.identity__note {
  width: 100%; min-height: 92px; margin-top: 22px; padding: 18px 10px 18px 15px;
  display: flex; align-items: flex-start; gap: 11px; text-align: left;
  background: var(--surface); border: 1px solid var(--border); border-radius: 12px;
}
.identity__note-ico { flex: none; color: var(--primary); margin-top: 1px; }
.identity__note-body {
  display: flex; flex-direction: column; gap: 3px;
  font-size: calc(12px * var(--font-scale)); line-height: 16px; color: var(--text-secondary);
}

.identity__version {
  margin-top: auto; padding-top: 28px;
  font-size: calc(12px * var(--font-scale)); color: var(--text-tertiary); letter-spacing: .5px;
}
</style>
