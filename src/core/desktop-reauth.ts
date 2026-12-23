// PC 桌面端登录态超时复核：连续 12 小时未使用/关闭后，下次打开必须重新手机扫码确认。
export const DESKTOP_REAUTH_KEY = 'nochat:desktop-last-active-at'
export const DESKTOP_REAUTH_INTERVAL_MS = 12 * 60 * 60 * 1000
export const DESKTOP_REAUTH_FLAG = 'nochat_desktop_reauth'

type KV = { getItem(key: string): string | null; setItem(key: string, value: string): void }

export function isDesktopShellRuntime(): boolean {
  try { return typeof window !== 'undefined' && !!(window as unknown as { nochatDesktop?: { isDesktop?: boolean } }).nochatDesktop?.isDesktop } catch { return false }
}

export function readDesktopLastActive(storage: KV = localStorage): number {
  try { return Number(storage.getItem(DESKTOP_REAUTH_KEY) || 0) || 0 } catch { return 0 }
}

export function markDesktopActive(now = Date.now(), storage: KV = localStorage): void {
  if (!isDesktopShellRuntime()) return
  try { storage.setItem(DESKTOP_REAUTH_KEY, String(now)) } catch { /* 存储失败不影响启动 */ }
}

/** 有历史活跃时间且间隔超过 12 小时，才要求扫码；首次安装无记录不拦。 */
export function shouldRequireDesktopReauth(now = Date.now(), storage: KV = localStorage): boolean {
  if (!isDesktopShellRuntime()) return false
  const last = readDesktopLastActive(storage)
  return last > 0 && now - last > DESKTOP_REAUTH_INTERVAL_MS
}
