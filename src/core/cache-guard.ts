// 缓存自愈守卫（2026-12-14 老板实测后新增）
//
// 现场问题：手机上删掉桌面图标、用浏览器重新打开站点，页面还是老逻辑（直接把人推到「创建身份」）。
// 根因有两层：
//   1) Service Worker 旧缓存还在 → 页面加载的是旧包（新版路由/页面根本不存在）；
//   2) 老包里的落地分支还是旧口径。
// 所以这里做一件铁事：**页面启动时拿服务器上的 version.json 和本包 VERSION 比**，
// 服务器更新 → 清掉所有 Cache Storage + 反注册旧 SW + 重载一次（只重载一次，防死循环）。
// 只做「服务器比本机新」这一种情况；本机比服务器新（灰度/离线种子）不动。
import { VERSION, compareVersion } from './update'

/** 是否需要清缓存：服务器版本比本机新。纯函数，便于单测。 */
export function needPurge(local: string, remote: string): boolean {
  if (!remote) return false
  return compareVersion(remote, local) > 0
}

/** 清掉所有 Cache Storage 与旧 SW 注册。失败静默（隐私模式/老浏览器没有 caches）。 */
export async function purgeCaches(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys()
      await Promise.all(keys.map(k => caches.delete(k)))
    }
  } catch { /* ignore */ }

}

/**
 * 仅供明确的新版本 SW 替换流程调用。
 * 调用方必须立即重新注册 SW 并重新校验推送订阅；普通浏览器关闭/新会话清理禁止调用。
 */
export async function unregisterServiceWorkerForUpgrade(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const regs = await navigator.serviceWorker.getRegistrations()
  await Promise.all(regs.map(r => r.unregister()))
}
const GUARD_FLAG = 'nochat:cache-guard-reloaded'

/**
 * 启动时跑一次：服务器版本更新 → 清缓存并重载。
 * 用 sessionStorage 打标，保证同一次会话只重载一次，避免「版本一直对不上」时死循环。
 */
export async function runCacheGuard(): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return
  // 更新入口带 from=update：这是从已装 PWA 跳到浏览器的新窗口，先强制清一次旧缓存/SW 再刷新。
  let fromUpdate = false
  try { fromUpdate = /(?:^|[?&])from=update(?:&|$)/.test(location.search) } catch { /* ignore */ }
  if (fromUpdate) {
    try {
      const key = 'nochat:update-clean-reloaded'
      if (sessionStorage.getItem(key) !== '1') {
        sessionStorage.setItem(key, '1')
        await purgeCaches()
        location.replace(location.pathname + location.hash)
        return
      }
    } catch { /* ignore */ }
  }
  let reloaded = false
  try { reloaded = sessionStorage.getItem(GUARD_FLAG) === '1' } catch { /* ignore */ }
  if (reloaded) return
  let remote = ''
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}version.json`, { cache: 'no-store' })
    if (!r.ok) return
    const j = await r.json() as { version?: string }
    remote = String(j?.version || '')
  } catch { return }
  if (!needPurge(VERSION, remote)) return
  try { sessionStorage.setItem(GUARD_FLAG, '1') } catch { /* ignore */ }
  await purgeCaches()
  try { window.location.reload() } catch { /* ignore */ }
}


/** 是否运行在「装到桌面」的独立窗口里（PWA standalone / iOS 主屏图标）。 */
export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  if ((window as unknown as { nochatDesktop?: { isDesktop?: boolean } }).nochatDesktop?.isDesktop) return true
  try {
    if (typeof window.matchMedia === 'function') {
      if (window.matchMedia('(display-mode: standalone)').matches) return true
      if (window.matchMedia('(display-mode: fullscreen)').matches) return true
    }
  } catch { /* 老浏览器 */ }
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
}

const BROWSER_SESSION_FLAG = 'nochat:browser-session'

/**
 * 浏览器标签页缓存管理（2026-12-14 晚 老板要求「关闭浏览器后马上清除缓存」）：
 *  - 关闭 / 离开页面（pagehide、beforeunload）→ 立刻清掉 Cache Storage 并反注册 SW；
 *  - 下次新开浏览器（sessionStorage 无标记）→ 再兜底清一遍上次没来得及删的残留缓存。
 * 已安装 PWA（standalone）不清，保留离线缓存。
 */
export async function purgeOnFreshBrowserSession(): Promise<void> {
  if (typeof window === 'undefined') return
  if (isStandaloneDisplay()) return
  try {
    if (sessionStorage.getItem(BROWSER_SESSION_FLAG) === '1') return
    sessionStorage.setItem(BROWSER_SESSION_FLAG, '1')
  } catch { return }
  await purgeCaches()
}

export function installBrowserCloseCleanup(): void {
  if (typeof window === 'undefined') return
  if (isStandaloneDisplay()) return
  const clean = () => { void purgeCaches() }
  window.addEventListener('pagehide', clean)
  window.addEventListener('beforeunload', clean)
}

