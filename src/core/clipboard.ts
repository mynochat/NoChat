export function filesFromPasteEvent(e: ClipboardEvent): File[] {
  const out: File[] = []
  const items = Array.from(e.clipboardData?.items || [])
  for (const item of items) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) out.push(file)
  }
  return out
}

function dataUrlToFile(dataUrl: string, name: string): File | null {
  const m = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl)
  if (!m) return null
  const bin = atob(m[2])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], name, { type: m[1] })
}

export async function readClipboardImageFile(): Promise<File | null> {
  const bridge = (window as unknown as { nochatDesktop?: { readClipboard?: () => Promise<{ text?: string; imageDataUrl?: string }> } }).nochatDesktop
  if (!bridge?.readClipboard) return null
  try {
    const r = await bridge.readClipboard()
    return r?.imageDataUrl ? dataUrlToFile(r.imageDataUrl, 'pasted-image.png') : null
  } catch { return null }
}
