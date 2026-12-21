<script setup lang="ts">
// PC 截图编辑器：DefuSnap 核心体验融合进 NoChat。
// 全屏选区、矩形/箭头/画笔/文字/马赛克、撤销、复制到剪贴板、发送到当前聊天。
// 全部在本地 canvas 处理，不上传任何截图服务。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import NcIcon from './NcIcon.vue'

type Tool = 'select' | 'rect' | 'arrow' | 'brush' | 'text' | 'mosaic'
interface Rect { x: number; y: number; w: number; h: number }
type Shape =
  | { kind: 'rect'; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: 'brush'; points: [number, number][]; color: string; width: number }
  | { kind: 'text'; x: number; y: number; text: string; color: string; size: number }
  | { kind: 'mosaic'; x: number; y: number; w: number; h: number }

const props = withDefaults(defineProps<{ src: string; width?: number; height?: number }>(), { width: 0, height: 0 })
const emit = defineEmits<{ (e: 'close'): void; (e: 'send', file: File): void; (e: 'copy', dataUrl: string): void }>()

const canvasRef = ref<HTMLCanvasElement | null>(null)
const tool = ref<Tool>('select')
const color = ref('#ff3b30')
const textDraft = ref('')
const sel = ref<Rect | null>(null)
const shapes = ref<Shape[]>([])
const notice = ref('')
const busy = ref(false)
let image: HTMLImageElement | null = null
let view = { x: 0, y: 0, w: 1, h: 1 }
let dpr = 1
let pointerStart: { x: number; y: number } | null = null
let active: Shape | null = null

const TOOLS: { key: Tool; label: string }[] = [
  { key: 'select', label: '框选' }, { key: 'rect', label: '矩形' }, { key: 'arrow', label: '箭头' },
  { key: 'brush', label: '画笔' }, { key: 'text', label: '文字' }, { key: 'mosaic', label: '马赛克' }
]
const COLORS = ['#ff3b30', '#ffd60a', '#0a84ff', '#34c759', '#ffffff', '#111111']
const canEdit = computed(() => !!sel.value && sel.value.w > 4 && sel.value.h > 4)

function flash(msg: string) {
  notice.value = msg
  setTimeout(() => { if (notice.value === msg) notice.value = '' }, 1800)
}

function imageSize(): { w: number; h: number } {
  return { w: Math.max(1, image?.naturalWidth || props.width || 1), h: Math.max(1, image?.naturalHeight || props.height || 1) }
}

function fitView() {
  const canvas = canvasRef.value
  if (!canvas) return
  const vw = window.innerWidth
  const vh = window.innerHeight
  dpr = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.max(1, Math.round(vw * dpr))
  canvas.height = Math.max(1, Math.round(vh * dpr))
  canvas.style.width = `${vw}px`
  canvas.style.height = `${vh}px`
  const { w: iw, h: ih } = imageSize()
  const scale = Math.min((vw - 24) / iw, (vh - 100) / ih)
  view = { x: (vw - iw * scale) / 2, y: Math.max(8, (vh - ih * scale - 64) / 2), w: iw * scale, h: ih * scale }
}

function toImage(e: PointerEvent): { x: number; y: number } {
  const canvas = canvasRef.value!
  const r = canvas.getBoundingClientRect()
  const { w: iw, h: ih } = imageSize()
  const x = ((e.clientX - r.left) - view.x) / view.w * iw
  const y = ((e.clientY - r.top) - view.y) / view.h * ih
  return { x: Math.max(0, Math.min(iw, x)), y: Math.max(0, Math.min(ih, y)) }
}

function normalize(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

function drawMosaic(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, rect: { x: number; y: number; w: number; h: number }, map: (x: number, y: number) => { x: number; y: number }, scale: number) {
  if (!image || rect.w < 2 || rect.h < 2) return
  const { w: iw, h: ih } = imageSize()
  const sx = Math.max(0, Math.min(iw, rect.x))
  const sy = Math.max(0, Math.min(ih, rect.y))
  const sw = Math.max(1, Math.min(iw - sx, rect.w))
  const sh = Math.max(1, Math.min(ih - sy, rect.h))
  const small = document.createElement('canvas')
  small.width = Math.max(1, Math.round(sw / 12))
  small.height = Math.max(1, Math.round(sh / 12))
  const sctx = small.getContext('2d')
  if (!sctx) return
  sctx.drawImage(image, sx, sy, sw, sh, 0, 0, small.width, small.height)
  const p = map(sx, sy)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(small, 0, 0, small.width, small.height, p.x, p.y, sw * scale, sh * scale)
  ctx.imageSmoothingEnabled = true
}

function drawShape(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, shape: Shape, map: (x: number, y: number) => { x: number; y: number }, scale: number) {
  if (shape.kind === 'mosaic') { drawMosaic(ctx, shape, map, scale); return }
  if (shape.kind === 'rect') {
    const a = map(shape.x1, shape.y1); const b = map(shape.x2, shape.y2)
    ctx.strokeStyle = shape.color; ctx.lineWidth = Math.max(1, shape.width * scale)
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y))
    return
  }
  if (shape.kind === 'arrow') {
    const a = map(shape.x1, shape.y1); const b = map(shape.x2, shape.y2)
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    const head = Math.max(10, 14 * scale)
    ctx.strokeStyle = shape.color; ctx.fillStyle = shape.color; ctx.lineWidth = Math.max(1, shape.width * scale)
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - head * Math.cos(angle - 0.55), b.y - head * Math.sin(angle - 0.55)); ctx.lineTo(b.x - head * Math.cos(angle + 0.55), b.y - head * Math.sin(angle + 0.55)); ctx.closePath(); ctx.fill()
    return
  }
  if (shape.kind === 'brush') {
    ctx.strokeStyle = shape.color; ctx.lineWidth = Math.max(1, shape.width * scale); ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    ctx.beginPath()
    shape.points.forEach((pt, i) => { const p = map(pt[0], pt[1]); if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y) })
    ctx.stroke(); return
  }
  if (shape.kind === 'text') {
    const p = map(shape.x, shape.y)
    const size = Math.max(14, shape.size * scale)
    ctx.font = `600 ${size}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
    ctx.fillStyle = shape.color
    ctx.fillText(shape.text, p.x, p.y)
  }
}

function draw() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const vw = window.innerWidth
  const vh = window.innerHeight
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, vw, vh)
  ctx.fillStyle = 'rgba(0,0,0,.82)'
  ctx.fillRect(0, 0, vw, vh)
  if (!image) return
  ctx.drawImage(image, view.x, view.y, view.w, view.h)
  const { w: iw, h: ih } = imageSize()
  const st = view.w / iw
  const map = (x: number, y: number) => ({ x: view.x + x * st, y: view.y + y * st })
  const s = sel.value
  if (s) {
    ctx.fillStyle = 'rgba(0,0,0,.12)'
    ctx.fillRect(view.x, view.y, view.w, view.h)
    ctx.save()
    const p1 = map(s.x, s.y)
    ctx.beginPath(); ctx.rect(p1.x, p1.y, s.w * st, s.h * st); ctx.clip()
    ctx.drawImage(image, view.x, view.y, view.w, view.h)
    for (const sh of shapes.value) drawShape(ctx, sh, map, st)
    if (active) drawShape(ctx, active, map, st)
    ctx.restore()
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.5
    ctx.strokeRect(p1.x, p1.y, s.w * st, s.h * st)
  }
}

function onPointerDown(e: PointerEvent) {
  const canvas = canvasRef.value
  if (!canvas || busy.value) return
  const p = toImage(e)
  pointerStart = p
  if (tool.value === 'select') {
    sel.value = { x: p.x, y: p.y, w: 0, h: 0 }
    shapes.value = []
    active = null
  } else if (!sel.value) {
    flash('先拖动框选截图区域'); return
  } else if (tool.value === 'text') {
    if (!textDraft.value.trim()) { flash('先输入文字内容'); return }
    const s = sel.value
    shapes.value.push({ kind: 'text', x: Math.max(s.x, Math.min(s.x + s.w, p.x)), y: Math.max(s.y, Math.min(s.y + s.h, p.y)), text: textDraft.value.trim(), color: color.value, size: Math.max(18, s.h / 18) })
    textDraft.value = ''
  } else if (tool.value === 'brush') {
    active = { kind: 'brush', points: [[p.x, p.y]], color: color.value, width: Math.max(2, Math.min(8, view.w / 260)) }
  } else if (tool.value === 'mosaic') {
    active = { kind: 'mosaic', x: p.x, y: p.y, w: 0, h: 0 }
  } else {
    active = { kind: tool.value as 'rect' | 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, color: color.value, width: Math.max(2, Math.min(7, view.w / 280)) }
  }
  canvas.setPointerCapture?.(e.pointerId)
  draw()
}

function onPointerMove(e: PointerEvent) {
  if (!pointerStart) return
  const p = toImage(e)
  if (tool.value === 'select') {
    sel.value = normalize(pointerStart.x, pointerStart.y, p.x, p.y)
  } else if (active?.kind === 'brush') {
    active.points.push([p.x, p.y])
  } else if (active?.kind === 'mosaic') {
    const r = normalize(active.x, active.y, p.x, p.y); active.x = r.x; active.y = r.y; active.w = r.w; active.h = r.h
  } else if (active && (active.kind === 'rect' || active.kind === 'arrow')) {
    active.x2 = p.x; active.y2 = p.y
  }
  draw()
}

function onPointerUp(e: PointerEvent) {
  if (!pointerStart) return
  pointerStart = null
  if (tool.value === 'select') {
    const s = sel.value
    if (!s || s.w < 4 || s.h < 4) { sel.value = null; tool.value = 'select' } else { tool.value = 'rect' }
  } else if (active) {
    if (active.kind === 'mosaic' && (active.w < 3 || active.h < 3)) active = null
    else if (active.kind === 'brush' && active.points.length < 2) active = null
    else shapes.value.push(active)
    active = null
  }
  canvasRef.value?.releasePointerCapture?.(e.pointerId)
  draw()
}

function undo() { if (active) active = null; else shapes.value.pop(); draw() }
function clearShapes() { shapes.value = []; active = null; draw() }
function reselect() { sel.value = null; shapes.value = []; tool.value = 'select'; draw() }

function outputCanvas(): HTMLCanvasElement | null {
  if (!image || !sel.value || !canEdit.value) return null
  const s = sel.value
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.round(s.w)); out.height = Math.max(1, Math.round(s.h))
  const ctx = out.getContext('2d'); if (!ctx) return null
  ctx.drawImage(image, s.x, s.y, s.w, s.h, 0, 0, out.width, out.height)
  const map = (x: number, y: number) => ({ x: x - s.x, y: y - s.y })
  for (const sh of shapes.value) drawShape(ctx, sh, map, 1)
  return out
}

async function copyImage() {
  const out = outputCanvas(); if (!out || busy.value) return
  busy.value = true
  try {
    const dataUrl = out.toDataURL('image/png')
    const desktop = (window as unknown as { nochatDesktop?: { copyImage?: (d: string) => Promise<boolean> } }).nochatDesktop
    if (desktop?.copyImage) await desktop.copyImage(dataUrl)
    else if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
      const blob = await new Promise<Blob | null>(r => out.toBlob(r, 'image/png'))
      if (blob) await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    } else throw new Error('clipboard unavailable')
    emit('copy', dataUrl)
    emit('close')
  } catch { flash('复制失败：当前平台不支持剪贴板图片') } finally { busy.value = false }
}

async function sendImage() {
  const out = outputCanvas(); if (!out || busy.value) return
  busy.value = true
  try {
    const blob = await new Promise<Blob | null>(r => out.toBlob(r, 'image/png'))
    if (!blob) throw new Error('empty')
    const file = new File([blob], `截图-${Date.now()}.png`, { type: 'image/png' })
    emit('send', file); emit('close')
  } catch { flash('截图生成失败') } finally { busy.value = false }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); emit('close'); return }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); if (image) { sel.value = { x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight }; tool.value = 'rect'; draw() } return }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { e.preventDefault(); void copyImage(); return }
  if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement)?.tagName !== 'INPUT') { e.preventDefault(); void copyImage() }
}

onMounted(async () => {
  image = new Image()
  image.src = props.src
  try { await image.decode() } catch { /* onload fallback */ }
  await nextTick()
  fitView(); draw()
  window.addEventListener('resize', fitView); window.addEventListener('keydown', onKey)
})
onUnmounted(() => { window.removeEventListener('resize', fitView); window.removeEventListener('keydown', onKey) })
</script>

<template>
  <div class="shot" role="dialog" aria-modal="true" aria-label="截图编辑">
    <canvas ref="canvasRef" class="shot__canvas" @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp"></canvas>
    <div v-if="!sel" class="shot__hint">拖动框选区域 · Esc 取消</div>
    <div v-if="sel" class="shot__bar">
      <div class="shot__tools">
        <button v-for="item in TOOLS" :key="item.key" type="button" :class="{ 'is-on': tool === item.key }" @click="tool = item.key">{{ item.label }}</button>
        <input v-if="tool === 'text'" v-model="textDraft" class="shot__text" placeholder="输入文字" />
        <span class="shot__size">{{ Math.round(sel.w) }} × {{ Math.round(sel.h) }}</span>
      </div>
      <div class="shot__row">
        <div class="shot__colors"><button v-for="c in COLORS" :key="c" type="button" class="shot__color" :class="{ 'is-on': color === c }" :style="{ background: c }" @click="color = c"></button></div>
        <button type="button" @click="undo">撤销</button>
        <button type="button" @click="clearShapes">清空</button>
        <button type="button" @click="reselect">重选</button>
        <button type="button" class="shot__primary" :disabled="busy" @click="copyImage"><NcIcon name="copy" :size="16" /> 复制</button>
        <button type="button" class="shot__send" :disabled="busy" @click="sendImage"><NcIcon name="send" :size="16" /> 发送</button>
        <button type="button" @click="emit('close')">取消</button>
      </div>
    </div>
    <div v-if="notice" class="shot__notice">{{ notice }}</div>
  </div>
</template>

<style scoped>
.shot { position: fixed; inset: 0; z-index: 500; background: #0b0b0b; user-select: none; }
.shot__canvas { display: block; width: 100vw; height: 100vh; cursor: crosshair; touch-action: none; }
.shot__hint { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); padding: 8px 14px; border-radius: 999px; background: rgba(0,0,0,.72); color: #fff; font-size: 13px; pointer-events: none; }
.shot__bar { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); width: min(860px, calc(100vw - 24px)); padding: 10px 12px; border-radius: 14px; background: rgba(24,24,28,.96); border: 1px solid rgba(255,255,255,.16); color: #fff; box-shadow: 0 18px 50px rgba(0,0,0,.45); }
.shot__tools, .shot__row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.shot__row { margin-top: 8px; }
.shot__bar button { min-height: 34px; padding: 0 10px; border: 1px solid rgba(255,255,255,.16); border-radius: 8px; background: rgba(255,255,255,.08); color: #fff; font-family: inherit; font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.shot__bar button.is-on { background: #2f6fed; border-color: #2f6fed; }
.shot__bar button:disabled { opacity: .5; cursor: default; }
.shot__bar .shot__primary { background: #2f6fed; border-color: #2f6fed; }
.shot__bar .shot__send { background: #16a37b; border-color: #16a37b; }
.shot__text { width: 130px; height: 34px; padding: 0 8px; border: 1px solid rgba(255,255,255,.2); border-radius: 8px; background: rgba(255,255,255,.08); color: #fff; font-size: 13px; }
.shot__size { margin-left: auto; font-size: 12px; color: #aab2bd; white-space: nowrap; }
.shot__colors { display: flex; gap: 5px; margin-right: 4px; }
.shot__color { width: 22px !important; min-height: 22px !important; padding: 0 !important; border-radius: 50% !important; border: 2px solid rgba(255,255,255,.25) !important; }
.shot__color.is-on { border-color: #fff !important; transform: scale(1.12); }
.shot__notice { position: fixed; left: 50%; top: 20px; transform: translateX(-50%); padding: 8px 14px; border-radius: 999px; background: rgba(0,0,0,.78); color: #fff; font-size: 13px; }
</style>
