import { VERSION, compareVersion } from './update'
import { purgeCaches, unregisterServiceWorkerForUpgrade } from './cache-guard'
// 静默自动更新：后台检查新 Service Worker，安全时自动刷新页面。
// 不显示升级卡片、不要求用户点“更新”、不把用户送出当前 App。
export const SW_SKIP_WAITING_MESSAGE = { type: 'nochat:skip-waiting' } as const
export const PWA_UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000
const RELOAD_DELAY_MS = 700
const RETRY_RELOAD_MS = 2000

export interface PwaUpdateOptions {
  intervalMs?: number
  reloadDelayMs?: number
  retryDelayMs?: number
}
export interface PwaUpdateHandle {
  registration: ServiceWorkerRegistration | null
  checkNow(): Promise<void>
  dispose(): void
}

/** 当前输入框是否留有未发送内容（只检查当前聚焦元素与聊天输入框）。 */
export function hasActiveDraft(doc: Document = document): boolean {
  try {
    const active = doc?.activeElement as HTMLElement | null
    const filled = (el: HTMLElement | null) => {
      if (!el) return false
      const tag = el.tagName
      if (tag === 'TEXTAREA') return !!String((el as HTMLTextAreaElement).value || '').trim()
      if (tag === 'INPUT') {
        const input = el as HTMLInputElement
        const type = String(input.type || 'text').toLowerCase()
        return ['text', 'search', 'email', 'url', 'tel'].includes(type) && !!String(input.value || '').trim()
      }
      return !!(el as HTMLElement).isContentEditable && !!String(el.textContent || '').trim()
    }
    if (filled(active)) return true
    const nodes = doc?.querySelectorAll?.('.nc-compose__input, textarea') || []
    for (const el of Array.from(nodes) as HTMLElement[]) {
      if (filled(el)) return true
    }
  } catch { /* 无 DOM 环境 */ }
  return false
}

/** 是否可以在不中断通话/编辑的前提下静默重载。后台时仍须避开通话。 */
export function canApplyUpdateSilently(doc: Document = document): boolean {
  try {
    if (doc?.documentElement?.dataset?.nochatCallActive === '1') return false
    if (doc?.hidden || doc?.visibilityState === 'hidden') return true
    return !hasActiveDraft(doc)
  } catch {
    return true
  }
}

/** 通知等待中的新 SW 立即接管。SW 自身也会 skipWaiting，这里兜底。 */
export function activateWaitingWorker(
  reg: Pick<ServiceWorkerRegistration, 'waiting' | 'installing'> | null | undefined,
): void {
  if (!reg) return
  const skip = (worker: ServiceWorker | null | undefined) => {
    if (!worker) return
    try { worker.postMessage(SW_SKIP_WAITING_MESSAGE) } catch { /* worker 已退出 */ }
  }
  if (reg.waiting) { skip(reg.waiting); return }
  const installing = reg.installing
  if (!installing) return
  const onState = () => {
    if (reg.waiting) {
      try { installing.removeEventListener?.('statechange', onState) } catch { /* noop */ }
      skip(reg.waiting)
    } else if (installing.state === 'installed') {
      skip(installing)
    }
  }
  try {
    installing.addEventListener?.('statechange', onState)
    if (installing.state === 'installed') onState()
  } catch { /* 老浏览器无 addEventListener */ }
}

/** 注册 Service Worker 并开启静默更新循环。失败静默返回 null。 */
export async function installPwaAutoUpdate(options: PwaUpdateOptions = {}): Promise<PwaUpdateHandle | null> {
  // 桌面安装版由 electron-updater 静默升级；SW 自动 reload 会在扫码登录 RESTORE_OK 后掐断流程（0.8.32 实测）
  if (typeof window !== 'undefined'
    && (window as unknown as { nochatDesktop?: { isDesktop?: boolean } }).nochatDesktop?.isDesktop) return null
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  // 版本强制对齐（0.8.34）：手机 PWA 若仍缓存旧版页面（旧版入口纠偏会把登录码弹回消息页），
  // 发现服务器版本更新 → 清 CacheStorage + 反注册旧 SW + 重载一次（sessionStorage 防循环）。
  try {
    const flag = 'nochat:pwa-version-reloaded'
    if (sessionStorage.getItem(flag) !== '1') {
      // 加随机查询：老 SW 曾把 version.json 写入 precache，普通请求会被旧缓存拦住，永远看不到新版本。
      const r = await fetch(`./version.json?nochat-check=${Date.now()}`, { cache: 'no-store' })
      if (r.ok) {
        const remote = String((await r.json() as { version?: string }).version || '')
        if (compareVersion(remote, VERSION) > 0) {
          sessionStorage.setItem(flag, '1')
          await purgeCaches()
          await unregisterServiceWorkerForUpgrade()
          window.location.reload()
          return null
        }
      }
    }
  } catch { /* 离线/异常静默继续 */ }
  const sw = navigator.serviceWorker
  if (!sw || typeof sw.register !== 'function') return null
  if (typeof document === 'undefined' || typeof window === 'undefined') return null

  const intervalMs = options.intervalMs ?? PWA_UPDATE_CHECK_INTERVAL_MS
  const reloadDelayMs = options.reloadDelayMs ?? RELOAD_DELAY_MS
  const retryDelayMs = options.retryDelayMs ?? RETRY_RELOAD_MS

  let registration: ServiceWorkerRegistration | null = null
  let disposed = false
  let reloaded = false
  let pendingReload = false
  let sawController = !!sw.controller
  let checking: Promise<void> | null = null
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setInterval> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  const disposers: Array<() => void> = []

  const clearReloadTimers = () => {
    if (reloadTimer) { clearTimeout(reloadTimer); reloadTimer = null }
    if (retryTimer) { clearInterval(retryTimer); retryTimer = null }
  }
  const performReload = () => {
    if (disposed || reloaded || !pendingReload) return
    if (!canApplyUpdateSilently(document)) return
    reloaded = true
    pendingReload = false
    clearReloadTimers()
    try { window.location.reload() } catch { reloaded = false }
  }
  const armReloadRetry = () => {
    if (retryTimer || disposed || reloaded) return
    retryTimer = setInterval(() => {
      if (disposed || !pendingReload) return
      if (canApplyUpdateSilently(document)) performReload()
    }, retryDelayMs)
  }
  const scheduleSilentReload = () => {
    if (disposed || reloaded || !pendingReload) return
    if (!canApplyUpdateSilently(document)) { armReloadRetry(); return }
    if (reloadTimer) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(performReload, reloadDelayMs)
  }
  const onControllerChange = () => {
    // 首次安装由 clients.claim() 也会触发 controllerchange；此时不重载。
    if (!sawController) { sawController = true; return }
    pendingReload = true
    scheduleSilentReload()
  }
  const addListener = (target: EventTarget | undefined | null, type: string, fn: EventListener) => {
    if (!target || typeof target.addEventListener !== 'function') return
    try {
      target.addEventListener(type, fn)
      disposers.push(() => { try { target.removeEventListener(type, fn) } catch { /* noop */ } })
    } catch { /* 老浏览器 */ }
  }

  addListener(sw as unknown as EventTarget, 'controllerchange', onControllerChange as EventListener)
  addListener(document, 'visibilitychange', (() => {
    if (document.visibilityState === 'visible') { void checkNow(); scheduleSilentReload() }
    else performReload()
  }) as EventListener)
  addListener(document, 'focusout', (() => {
    if (pendingReload) setTimeout(scheduleSilentReload, 0)
  }) as EventListener)
  addListener(window, 'online', (() => { void checkNow() }) as EventListener)
  // 切回窗口（focus）也查一次：多端在不同时间打开，都能尽快拿到新版
  addListener(window, 'focus', (() => { void checkNow(); if (pendingReload) scheduleSilentReload() }) as EventListener)
  addListener(window, 'pageshow', (() => {
    void checkNow()
    if (pendingReload) scheduleSilentReload()
  }) as EventListener)

  async function checkNow(): Promise<void> {
    if (disposed) return
    if (checking) return checking
    const run = (async () => {
      try {
        const reg = registration || (await sw.getRegistration?.())
        if (!reg) return
        registration = reg
        await reg.update()
        activateWaitingWorker(reg)
      } catch { /* 离线静默 */ }
    })()
    checking = run.finally(() => { checking = null })
    return checking
  }

  try {
    registration = await sw.register('./sw.js', { scope: './', updateViaCache: 'none' } as RegistrationOptions)
    if (disposed) return null
    const reg = registration
    addListener(reg as unknown as EventTarget, 'updatefound', (() => { activateWaitingWorker(reg) }) as EventListener)
    if (reg.waiting || reg.installing) activateWaitingWorker(reg)
    pollTimer = setInterval(() => { void checkNow() }, intervalMs)
    const bootCheck = setTimeout(() => { void checkNow() }, 300)
    disposers.push(() => clearTimeout(bootCheck))
    return {
      registration,
      checkNow,
      dispose() {
        disposed = true
        if (pollTimer) clearInterval(pollTimer)
        clearReloadTimers()
        for (const off of disposers.splice(0)) off()
      },
    }
  } catch (err) {
    try { console.warn('[NoChat] Service Worker 注册失败：', err) } catch { /* ignore */ }
    return null
  }
}
