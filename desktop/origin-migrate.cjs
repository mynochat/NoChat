// 固定回环端口 + 老数据迁移（0.8.24）
// 背景：旧桌面壳用 localServer.listen(0) 随机端口加载页面；Chromium 的 IndexedDB / localStorage /
// Service Worker / Web Push 全按 origin（scheme+host+port）隔离 → 每次重启都是全新空库，
// 扫码登录恢复的身份写进上一次端口，重启就丢（所有桌面用户都会中招）。
// 现改为固定端口 51845（备选 51846/51847），并在首次启动时把最近一次含身份的老 origin 库迁过来。
const fs = require('fs')
const path = require('path')

const LOOPBACK_PORTS = [51845, 51846, 51847]
const FIXED_LOOPBACK_PORT = LOOPBACK_PORTS[0]
const ORIGIN_RE = /^http_127\.0\.0\.1_(\d+)\.indexeddb\.leveldb$/i

function originDirName(port) {
  return `http_127.0.0.1_${port}.indexeddb.leveldb`
}

function dirHasIdentity(full) {
  try {
    for (const f of fs.readdirSync(full)) {
      const fp = path.join(full, f)
      try {
        const st = fs.statSync(fp)
        if (!st.isFile()) continue
        const buf = fs.readFileSync(fp)
        // IndexedDB kv 里的身份记录含 seedHex 字段键名
        if (buf.includes(Buffer.from('seedHex'))) return true
      } catch { /* 单文件读失败继续 */ }
    }
  } catch { /* 目录读失败 */ }
  return false
}

function dirMtime(full) {
  let m = 0
  try {
    for (const f of fs.readdirSync(full)) {
      try { m = Math.max(m, fs.statSync(path.join(full, f)).mtimeMs) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return m
}

/**
 * 把最近一次含「身份」的老随机端口 IndexedDB 库迁到固定端口 origin 下。
 * 只在目标库不存在时执行（幂等、不覆盖新数据）。
 * @returns {{ migrated: boolean, from?: string, to?: string }}
 */
function migrateLegacyOriginData(options = {}) {
  const userDataDir = options.userDataDir
  const port = options.port || FIXED_LOOPBACK_PORT
  const ports = options.ports || LOOPBACK_PORTS
  if (!userDataDir) return { migrated: false }
  const idbRoot = path.join(userDataDir, 'IndexedDB')
  const targetName = originDirName(port)
  const targetDir = path.join(idbRoot, targetName)
  if (fs.existsSync(targetDir)) return { migrated: false, to: targetName }
  if (!fs.existsSync(idbRoot)) return { migrated: false }
  const fixedNames = new Set(ports.map(originDirName))
  const candidates = []
  for (const name of fs.readdirSync(idbRoot)) {
    if (!ORIGIN_RE.test(name) || fixedNames.has(name)) continue
    const full = path.join(idbRoot, name)
    try { if (!fs.statSync(full).isDirectory()) continue } catch { continue }
    if (!dirHasIdentity(full)) continue
    candidates.push({ name, full, mtime: dirMtime(full) })
  }
  if (!candidates.length) return { migrated: false }
  candidates.sort((a, b) => b.mtime - a.mtime)
  const best = candidates[0]
  fs.mkdirSync(targetDir, { recursive: true })
  for (const f of fs.readdirSync(best.full)) {
    const src = path.join(best.full, f)
    try { if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(targetDir, f)) } catch { /* ignore */ }
  }
  const legacyBlob = best.full.replace(/\.leveldb$/, '.blob')
  const targetBlob = targetDir.replace(/\.leveldb$/, '.blob')
  if (fs.existsSync(legacyBlob) && !fs.existsSync(targetBlob)) {
    fs.mkdirSync(targetBlob, { recursive: true })
    for (const f of fs.readdirSync(legacyBlob)) {
      const src = path.join(legacyBlob, f)
      try { if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(targetBlob, f)) } catch { /* ignore */ }
    }
  }
  return { migrated: true, from: best.name, to: targetName }
}

module.exports = { LOOPBACK_PORTS, FIXED_LOOPBACK_PORT, originDirName, migrateLegacyOriginData }
