// 附件工具：把消息里的 dataURL 转成可打开 / 可保存 / 可系统分享的 Blob。
// 全部在本地完成，不上传任何服务；Web Share Files 不可用时回退下载。

export interface DataUrlMeta {
  mime: string
  base64: boolean
  body: string
}

export function parseDataUrl(dataUrl: string): DataUrlMeta {
  const raw = String(dataUrl || '')
  const comma = raw.indexOf(',')
  if (comma < 0) return { mime: 'application/octet-stream', base64: false, body: raw }
  const meta = raw.slice(0, comma)
  const body = raw.slice(comma + 1)
  const m = /^data:([^;,]*)/i.exec(meta)
  return {
    mime: (m && m[1]) || 'application/octet-stream',
    base64: /;base64/i.test(meta),
    body,
  }
}

export function dataUrlMime(dataUrl: string): string {
  return parseDataUrl(dataUrl).mime || 'application/octet-stream'
}

export function dataUrlBytes(dataUrl: string): number {
  const { base64, body } = parseDataUrl(dataUrl)
  if (!base64) return body.length
  if (!body.length) return 0
  let pad = 0
  if (body.endsWith('==')) pad = 2
  else if (body.endsWith('=')) pad = 1
  return Math.max(0, Math.floor(body.length * 3 / 4) - pad)
}

export function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0)
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function dataUrlToBlob(dataUrl: string): Blob {
  try {
    const { mime, base64, body } = parseDataUrl(dataUrl)
    if (base64) {
      if (typeof atob !== 'function') return new Blob([String(dataUrl || '')], { type: 'text/plain;charset=utf-8' })
      const binary = atob(body.replace(/\s+/g, ''))
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      return new Blob([bytes], { type: mime || 'application/octet-stream' })
    }
    return new Blob([decodeURIComponent(body)], { type: mime || 'application/octet-stream' })
  } catch {
    return new Blob([String(dataUrl || '')], { type: 'text/plain;charset=utf-8' })
  }
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'audio/webm': 'webm',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
  'application/zip': 'zip',
  'application/json': 'json',
}

function safeFileName(fileName: string | undefined, mime: string): string {
  const clean = String(fileName || '').trim().replace(/[\\/:*?"<>|]+/g, '_')
  if (clean) return clean
  const base = String(mime || 'application/octet-stream').split(';')[0].trim().toLowerCase()
  const ext = MIME_EXT[base] || (base.startsWith('image/') ? base.slice(6).replace('+xml', '') : 'bin')
  return `nochat-${Date.now()}.${ext}`
}

/** 触发浏览器下载；移动端无法下载时回退到新窗口打开。 */
export function downloadDataUrl(dataUrl: string, fileName?: string, mime?: string): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  const blob = dataUrlToBlob(dataUrl)
  const type = mime || blob.type || dataUrlMime(dataUrl)
  const name = safeFileName(fileName, type)
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      a.rel = 'noopener'
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => {
        try { URL.revokeObjectURL(url) } catch { /* 已释放 */ }
      }, 30000)
      return
    }
  } catch { /* 走兜底 */ }
  try { window.open(dataUrl, '_blank', 'noopener,noreferrer') } catch { /* 忽略 */ }
}

/** 在新窗口/新标签打开附件；被拦截时回退下载。 */
export function openDataUrl(dataUrl: string, fileName?: string, mime?: string): void {
  if (typeof window === 'undefined') return
  const blob = dataUrlToBlob(dataUrl)
  const type = mime || blob.type || dataUrlMime(dataUrl)
  const name = safeFileName(fileName, type)
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(blob)
      const win = window.open(url, '_blank')
      if (win) {
        try { win.opener = null } catch { /* 忽略 */ }
        window.setTimeout(() => {
          try { URL.revokeObjectURL(url) } catch { /* 已释放 */ }
        }, 60000)
        return
      }
      try { URL.revokeObjectURL(url) } catch { /* 已释放 */ }
    }
  } catch { /* 走兜底 */ }
  downloadDataUrl(dataUrl, name, type)
}

interface ShareFilePayload {
  files: File[]
  title?: string
  text?: string
}

interface ShareNavigator {
  canShare?: (data: ShareFilePayload) => boolean
  share?: (data: ShareFilePayload) => Promise<void>
}

/** 优先调用系统分享（Web Share Files）；用户取消不报错，不支持则回退下载。 */
export async function shareDataUrl(dataUrl: string, fileName?: string, mime?: string): Promise<void> {
  const blob = dataUrlToBlob(dataUrl)
  const type = mime || blob.type || dataUrlMime(dataUrl)
  const name = safeFileName(fileName, type)
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as unknown as ShareNavigator | undefined
  if (nav && typeof nav.share === 'function' && typeof File !== 'undefined') {
    try {
      const file = new File([blob], name, { type })
      const payload: ShareFilePayload = { files: [file], title: name }
      const canShare = typeof nav.canShare === 'function' ? nav.canShare(payload) : true
      if (canShare) {
        await nav.share(payload)
        return
      }
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return
    }
  }
  downloadDataUrl(dataUrl, name, type)
}