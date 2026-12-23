// 启动时自动配置并连接全部默认转话站：不依赖用户手动设置。
import { defaultRelays } from './config'
import { listRelays, setRelayVault } from './db'

/**
 * 确保默认转话站池全部启用且存在。
 * 用户历史里曾关闭过默认项，也按现行“默认全部连接”的成品口径重新启用；
 * 用户额外自建/添加的转话站保持原状。
 */
// 2026-12-19 实测：这 4 个旧默认站分别直接拒收 NoChat 事件（coinos/nostr.info/highlighter）
// 或从不回执也不落库（nostr.net），留在默认池只会拖慢发布与重连，老用户库也要清掉。
const DEAD_DEFAULT_HOSTS = new Set([
  'relay.coinos.io',
  'relay.nostr.info',
  'relay.nostr.net',
  'relay.highlighter.com'
])

export async function ensureDefaultRelaysEnabled(): Promise<void> {
  const defaults = defaultRelays()
  if (!defaults.length) return
  const current = await listRelays()
  const byUrl = new Map(current.map(r => [r.url, r]))
  const next: Array<{ url: string; enabled: boolean }> = []
  let changed = false
  for (const cur of current) {
    const host = cur.url.replace(/^wss?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()
    if (DEAD_DEFAULT_HOSTS.has(host)) { changed = true; continue }
    const d = byUrl.get(cur.url)
    if (d && cur.enabled === false) {
      next.push({ url: cur.url, enabled: true })
      changed = true
    } else {
      next.push({ url: cur.url, enabled: cur.enabled !== false })
    }
  }
  const seen = new Set(next.map(r => r.url))
  for (const d of defaults) {
    if (!seen.has(d.url)) {
      next.push({ url: d.url, enabled: true })
      changed = true
    }
  }
  if (changed) await setRelayVault(next)
}

/** 返回所有已启用转话站；启动自动连接用。 */
export async function activeRelays() {
  return (await listRelays()).filter(r => r.enabled)
}
