<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import NcIcon from './NcIcon.vue'
import { useI18n } from '../i18n/composables/useI18n'
import {
  dataUrlBytes, dataUrlMime, downloadDataUrl, formatBytes, openDataUrl, shareDataUrl,
} from '../core/attachment'

const props = withDefaults(defineProps<{
  dataUrl: string
  fileName?: string
  mime?: string
  isImage?: boolean
}>(), {
  fileName: '',
  mime: '',
  isImage: false,
})

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const mimeText = computed(() => (props.mime || dataUrlMime(props.dataUrl) || 'application/octet-stream').split(';')[0])
const displayName = computed(() => {
  if (props.fileName) return props.fileName
  return props.isImage ? t('chat.image.alt') : t('chat.file.defaultName')
})
const sizeText = computed(() => formatBytes(dataUrlBytes(props.dataUrl)))

function onOpen() { openDataUrl(props.dataUrl, displayName.value, mimeText.value) }
function onSave() { downloadDataUrl(props.dataUrl, displayName.value, mimeText.value) }
function onShare() { void shareDataUrl(props.dataUrl, displayName.value, mimeText.value) }
function onKey(e: KeyboardEvent) { if (e.key === 'Escape') emit('close') }

/** 大图页长按/右键图片直接保存，省一步点击底部按钮。 */
let imagePressTimer: number | undefined
function startImagePress() {
  if (!isPressSupported()) return
  endImagePress()
  imagePressTimer = window.setTimeout(() => { imagePressTimer = undefined; onSave() }, 600)
}
function endImagePress() {
  if (imagePressTimer) { window.clearTimeout(imagePressTimer); imagePressTimer = undefined }
}
function isPressSupported(): boolean { return typeof window !== 'undefined' && props.isImage }

onMounted(() => { if (typeof window !== 'undefined') window.addEventListener('keydown', onKey) })
onUnmounted(() => {
  endImagePress()
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div class="av" role="dialog" aria-modal="true" :aria-label="displayName" @click.self="emit('close')">
    <div class="av__bar">
      <span class="av__title">{{ displayName }}</span>
      <button type="button" class="av__close" :aria-label="t('common.close')" @click="emit('close')">
        <NcIcon name="x" :size="22" />
      </button>
    </div>

    <div class="av__stage" @click.self="emit('close')">
      <img v-if="isImage" class="av__image" :src="dataUrl" :alt="displayName" @touchstart.passive="startImagePress" @touchmove.passive="endImagePress" @touchend.passive="endImagePress" @touchcancel.passive="endImagePress" @contextmenu.prevent="onSave" />
      <div v-else class="av__filecard">
        <span class="av__fileicon"><NcIcon name="file" :size="34" /></span>
        <span class="av__filename">{{ displayName }}</span>
        <span class="av__filemeta">{{ sizeText }} · {{ mimeText }}</span>
      </div>
    </div>

    <div class="av__actions">
      <button type="button" class="av__action" @click="onOpen">
        <NcIcon name="chevron-right" :size="18" />
        <span>{{ t('common.view') }}</span>
      </button>
      <button type="button" class="av__action" @click="onSave">
        <NcIcon name="download" :size="18" />
        <span>{{ t('common.save') }}</span>
      </button>
      <button type="button" class="av__action" @click="onShare">
        <NcIcon name="share" :size="18" />
        <span>分享</span>
      </button>
      <button type="button" class="av__action av__action--close" @click="emit('close')">
        <NcIcon name="x" :size="18" />
        <span>{{ t('common.close') }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.av {
  position: fixed; inset: 0; z-index: 120;
  display: flex; flex-direction: column;
  padding: calc(8px + env(safe-area-inset-top, 0px)) 12px calc(10px + env(safe-area-inset-bottom, 0px));
  background: rgba(0, 0, 0, .88); color: #fff;
  box-sizing: border-box;
}
.av__bar { flex: none; display: flex; align-items: center; gap: 10px; min-height: 44px; }
.av__title {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: calc(15px * var(--font-scale)); font-weight: 600;
}
.av__close {
  width: 40px; height: 40px; flex: none; display: grid; place-items: center;
  border: 0; border-radius: 50%; background: rgba(255, 255, 255, .12); color: #fff; cursor: pointer;
}
.av__stage {
  flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
  padding: 12px 0; overflow: auto;
}
.av__image {
  display: block; max-width: 100%; max-height: 100%; object-fit: contain;
  border-radius: 8px; box-shadow: 0 10px 40px rgba(0, 0, 0, .45);
}
.av__filecard {
  display: flex; flex-direction: column; align-items: center; gap: 10px;
  max-width: 86%; padding: 24px 20px; border-radius: 16px;
  background: rgba(255, 255, 255, .1); border: 1px solid rgba(255, 255, 255, .16);
  text-align: center;
}
.av__fileicon {
  width: 64px; height: 64px; display: grid; place-items: center;
  border-radius: 16px; background: #e74c3c; color: #fff;
}
.av__filename {
  max-width: 100%; font-size: calc(15px * var(--font-scale)); font-weight: 600; word-break: break-all;
}
.av__filemeta { font-size: calc(12px * var(--font-scale)); color: rgba(255, 255, 255, .72); }
.av__actions {
  flex: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; padding-top: 8px;
}
.av__action {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  min-height: 52px; padding: 8px 4px; border: 1px solid rgba(255, 255, 255, .16); border-radius: 12px;
  background: rgba(255, 255, 255, .12); color: #fff;
  font-size: calc(12px * var(--font-scale)); cursor: pointer;
}
.av__action:hover { background: rgba(255, 255, 255, .2); }
.av__action--close { background: rgba(255, 255, 255, .06); }
</style>