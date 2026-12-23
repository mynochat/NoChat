// 桌面端 origin 迁移（0.8.24）：老版随机回环端口 → 固定端口。
// 直接拷贝 LevelDB 目录不可靠（Chromium 在 IndexedDB 内部按 origin 隔离键），
// 必须由老 origin 自己用 IndexedDB API 导出，再由新 origin 用同一 API 导入。
import { openDB } from 'idb'
import type { DBSchema } from 'idb'

interface MigrationDB extends DBSchema {
  kv: { key: string; value: any }
  contacts: { key: string; value: any }
  groups: { key: string; value: any }
  messages: { key: string; value: any }
  relays: { key: string; value: any }
  profiles: { key: string; value: any }
}

export interface OriginDump {
  v: 1
  from?: string
  ts: number
  stores: Record<string, Array<[IDBValidKey, any]>>
}

const STORES = ['kv', 'contacts', 'groups', 'messages', 'relays', 'profiles'] as const

/** 老 origin 隐藏窗口：把本机 IndexedDB 全量导出并 POST 给主进程临时服务。 */
export async function runOriginExportMode(): Promise<boolean> {
  if (typeof location === 'undefined' || !location.search.includes('migrate=export')) return false
  try {
    const d = await openDB<MigrationDB>('nochat', 3)
    const stores: OriginDump['stores'] = {}
    for (const name of STORES) {
      const tx = d.transaction(name, 'readonly')
      const keys = await tx.store.getAllKeys()
      const vals = await tx.store.getAll()
      stores[name] = keys.map((k, i) => [k, vals[i]])
    }
    d.close()
    const dump: OriginDump = { v: 1, from: location.origin, ts: Date.now(), stores }
    const r = await fetch('/__migrate-export', { method: 'POST', body: JSON.stringify(dump) })
    return r.ok
  } catch {
    return false
  }
}

/** 固定 origin 启动：导入主进程落盘的 __migrate.json（幂等，只补本机缺失数据，不覆盖新数据）。 */
export async function applyPendingOriginMigration(): Promise<boolean> {
  if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return false
  try {
    const r = await fetch('./__migrate.json', { cache: 'no-store' })
    if (!r.ok) return false
    const dump = (await r.json()) as OriginDump
    if (!dump || dump.v !== 1 || !dump.stores) return false
    const d = await openDB<MigrationDB>('nochat', 3)
    for (const name of STORES) {
      const pairs = dump.stores[name]
      if (!Array.isArray(pairs) || !pairs.length) continue
      const tx = d.transaction(name, 'readwrite')
      for (const [key, val] of pairs) {
        const exists = await tx.store.getKey(key as string)
        if (exists === undefined) await tx.store.put(val, key as string)
      }
      await tx.done
    }
    d.close()
    try { await fetch('./__migrate-done', { method: 'POST' }) } catch { /* ignore */ }
    return true
  } catch {
    return false
  }
}
