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

function reqProm<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
}

/**
 * 老 origin 隐藏窗口：把本机 IndexedDB 全量导出并 POST 给主进程临时服务。
 * 注意：绝不能 open('nochat', 3)（无 upgrade）——对不存在的库会创建一个「v3 但没有任何表」的坏库，
 * 之后正式代码 openDB('nochat', 3) 因版本相同不触发 upgrade → 所有读写全挂。
 * 这里用不带版本号的 open 只读取已有库，并逐表容错。
 */
export async function runOriginExportMode(): Promise<boolean> {
  if (typeof location === 'undefined' || !location.search.includes('migrate=export')) return false
  let d: IDBDatabase | null = null
  try {
    try {
      const dbs = await indexedDB.databases?.()
      if (Array.isArray(dbs) && !dbs.some(x => x.name === 'nochat')) return false
    } catch { /* 老浏览器无 databases()，继续尝试 open */ }
    const req = indexedDB.open('nochat')
    d = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
      req.onblocked = () => reject(new Error('blocked'))
    })
    if (!d.objectStoreNames.contains('kv')) return false
    const stores: OriginDump['stores'] = {}
    for (const name of STORES) {
      if (!d.objectStoreNames.contains(name)) continue
      try {
        const tx = d.transaction(name, 'readonly')
        const os = tx.objectStore(name)
        const keys = await reqProm(os.getAllKeys())
        const vals = await reqProm(os.getAll())
        stores[name] = keys.map((k, i) => [k, vals[i]])
      } catch { /* 单表失败跳过 */ }
    }
    const dump: OriginDump = { v: 1, from: location.origin, ts: Date.now(), stores }
    const r = await fetch('/__migrate-export', { method: 'POST', body: JSON.stringify(dump) })
    return r.ok
  } catch {
    return false
  } finally {
    try { d?.close() } catch { /* ignore */ }
  }
}

/** 固定 origin 启动：导入主进程落盘的 __migrate.json（幂等，只补本机缺失数据，不覆盖新数据）。 */
export async function applyPendingOriginMigration(): Promise<boolean> {
  if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return false
  let d: Awaited<ReturnType<typeof openDB<MigrationDB>>> | null = null
  try {
    const r = await fetch('./__migrate.json', { cache: 'no-store' })
    if (!r.ok) return false
    const dump = (await r.json()) as OriginDump
    if (!dump || dump.v !== 1 || !dump.stores) return false
    d = await openDB<MigrationDB>('nochat', 3)
    let imported = 0
    for (const name of STORES) {
      const pairs = dump.stores[name]
      if (!Array.isArray(pairs) || !pairs.length) continue
      try {
        const tx = d.transaction(name, 'readwrite')
        for (const [key, val] of pairs) {
          const exists = await tx.store.getKey(key as string)
          if (exists === undefined) { await tx.store.put(val, key as string); imported++ }
        }
        await tx.done
      } catch { /* 单表失败（如索引冲突）不阻断其他表与清理 */ }
    }
    return imported >= 0
  } catch {
    return false
  } finally {
    try { d?.close() } catch { /* ignore */ }
    // 无论导入结果如何都通知主进程删除 dump：避免每次启动重复导入已删除的数据
    try { await fetch('./__migrate-done', { method: 'POST' }) } catch { /* ignore */ }
  }
}
