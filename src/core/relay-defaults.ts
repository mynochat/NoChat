// 启动时自动配置并连接全部默认转话站：不依赖用户手动设置。
import { defaultRelays } from './config'
import { listRelays, putRelay } from './db'

/**
 * 确保默认转话站池全部启用且存在。
 * 用户历史里曾关闭过默认项，也按现行“默认全部连接”的成品口径重新启用；
 * 用户额外自建/添加的转话站保持原状。
 */
export async function ensureDefaultRelaysEnabled(): Promise<void> {
  const defaults = defaultRelays()
  if (!defaults.length) return
  const current = await listRelays()
  const byUrl = new Map(current.map(r => [r.url, r]))
  let changed = false
  for (const d of defaults) {
    const cur = byUrl.get(d.url)
    if (!cur) {
      await putRelay({ url: d.url, enabled: true })
      changed = true
    } else if (cur.enabled === false) {
      await putRelay({ url: cur.url, enabled: true })
      changed = true
    }
  }
  if (changed) return
}

/** 返回所有已启用转话站；启动自动连接用。 */
export async function activeRelays() {
  return (await listRelays()).filter(r => r.enabled)
}
