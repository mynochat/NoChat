import { ref } from 'vue'
import { placeContextMenu } from '../core/context-menu'

type InputEl = HTMLTextAreaElement | HTMLInputElement | null

export function useInputContextMenu(getEl: () => InputEl) {
  const visible = ref(false)
  const x = ref(0)
  const y = ref(0)
  const hasSelection = ref(false)
  const canPaste = ref(false)

  async function readClipboardText(): Promise<string> {
    const bridge = (window as unknown as { nochatDesktop?: { readClipboard?: () => Promise<{ text?: string }> } }).nochatDesktop
    if (bridge?.readClipboard) {
      try { const r = await bridge.readClipboard(); return String(r?.text || '') } catch {}
    }
    try { return await navigator.clipboard.readText() } catch { return '' }
  }

  async function open(e: MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    const el = getEl()
    if (!el) return
    el.focus()
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    hasSelection.value = start !== end
    canPaste.value = !!(await readClipboardText())
    const h = hasSelection.value ? 178 : 134
    const pos = placeContextMenu({ x: e.clientX, y: e.clientY, width: 132, height: h, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, margin: 8 })
    x.value = pos.x
    y.value = pos.y
    visible.value = true
  }

  function close() { visible.value = false }
  function selectedText(el: InputEl): string { return el && hasSelection.value ? String(el.value).slice(el.selectionStart ?? 0, el.selectionEnd ?? 0) : '' }
  function emitInput(el: NonNullable<InputEl>) { el.dispatchEvent(new Event('input', { bubbles: true })) }
  async function writeClipboard(text: string) {
    try { await navigator.clipboard.writeText(text); return true } catch {}
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch {}
    ta.remove()
    return ok
  }
  async function copy() { const el = getEl(); const text = selectedText(el); if (text) await writeClipboard(text); close() }
  async function cut() {
    const el = getEl()
    if (!el) return close()
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    if (start !== end) {
      await writeClipboard(String(el.value).slice(start, end))
      el.setRangeText('', start, end, 'end')
      emitInput(el)
    }
    close()
  }
  async function paste() {
    const el = getEl()
    if (!el) return close()
    const text = await readClipboardText()
    if (text) {
      const start = el.selectionStart ?? el.value.length
      const end = el.selectionEnd ?? start
      el.setRangeText(text, start, end, 'end')
      emitInput(el)
    }
    close()
  }
  function selectAll() { const el = getEl(); if (el) { el.focus(); el.select() } close() }

  return { visible, x, y, hasSelection, canPaste, open, close, copy, cut, paste, selectAll }
}
