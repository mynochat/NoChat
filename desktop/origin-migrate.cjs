// 固定回环端口 + 老数据迁移（0.8.24）
// Chromium 的 IndexedDB/localStorage/SW/Web Push 全按 origin（scheme+host+port）隔离。
// 旧桌面壳 localServer.listen(0) 每次随机端口 → 每次重启都是空库（所有用户都会丢登录态）。
// 现固定端口 51845（备选 51846/51847）；老用户升级时通过「老 origin 隐藏窗口导出 → 新 origin 导入」
// 的正统 IndexedDB API 迁移，不直接拷贝 LevelDB 文件（后者会丢数据）。
const fs = require('fs')
const path = require('path')
const http = require('http')

const LOOPBACK_PORTS = [51845, 51846, 51847]
const FIXED_LOOPBACK_PORT = LOOPBACK_PORTS[0]
const ORIGIN_RE = /^http_127\.0\.0\.1_(\d+)\.indexeddb\.leveldb$/i

function originDirName(port) { return `http_127.0.0.1_${port}.indexeddb.leveldb` }

function dirHasIdentity(full) {
  try {
    for (const f of fs.readdirSync(full)) {
      const fp = path.join(full, f)
      try {
        const st = fs.statSync(fp)
        if (!st.isFile()) continue
        if (fs.readFileSync(fp).includes(Buffer.from('seedHex'))) return true
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return false
}

function dirMtime(full) {
  let m = 0
  try { for (const f of fs.readdirSync(full)) { try { m = Math.max(m, fs.statSync(path.join(full, f)).mtimeMs) } catch { /* ignore */ } } } catch { /* ignore */ }
  return m
}

/** 找出含身份的老随机端口 origin（按最近修改倒序），幂等纯函数。 */
function findLegacyOrigins(userDataDir, ports = LOOPBACK_PORTS) {
  if (!userDataDir) return []
  const idbRoot = path.join(userDataDir, 'IndexedDB')
  if (!fs.existsSync(idbRoot)) return []
  const fixedNames = new Set(ports.map(originDirName))
  const out = []
  for (const name of fs.readdirSync(idbRoot)) {
    const m = ORIGIN_RE.exec(name)
    if (!m || fixedNames.has(name)) continue
    const full = path.join(idbRoot, name)
    try { if (!fs.statSync(full).isDirectory()) continue } catch { continue }
    if (!dirHasIdentity(full)) continue
    out.push({ name, port: Number(m[1]), full, mtime: dirMtime(full) })
  }
  out.sort((a, b) => b.mtime - a.mtime)
  return out
}

function createTempExportServer(port, distRoot, dumpPath, onDone) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && (req.url === '/__migrate-export' || req.url === '/__migrate-done')) {
        const chunks = []
        req.on('data', c => chunks.push(c))
        req.on('end', () => {
          try {
            if (req.url === '/__migrate-export') {
              const body = Buffer.concat(chunks)
              fs.writeFileSync(dumpPath, body)
              res.writeHead(200); res.end('ok')
            } else {
              try { fs.rmSync(dumpPath, { force: true }) } catch { /* ignore */ }
              res.writeHead(200); res.end('ok')
            }
            onDone()
          } catch (e) { res.writeHead(500); res.end(String(e)) }
        })
        return
      }
      const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname)
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
      const target = path.resolve(distRoot, rel)
      if (target !== distRoot && !target.startsWith(distRoot + path.sep)) { res.writeHead(403); res.end('forbidden'); return }
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) { res.writeHead(404); res.end('not found'); return }
      const ext = path.extname(target).toLowerCase()
      const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[ext] || 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' })
      fs.createReadStream(target).pipe(res)
    })
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

/**
 * 通过老 origin 的隐藏窗口，用 IndexedDB API 导出数据到 __migrate.json。
 * 主窗口随后在固定 origin 启动，由 src/core/origin-migration.ts 导入并调用 /__migrate-done 清理。
 */
async function migrateLegacyOriginData(options) {
  const { userDataDir, distRoot, port, ports = LOOPBACK_PORTS, BrowserWindow, preloadPath, onLog = () => {} } = options
  if (!userDataDir || !distRoot || !BrowserWindow) return { migrated: false }
  // 固定 origin 已经有身份数据 → 已完成迁移，不再每次启动重复导出（幂等）
  try {
    if (dirHasIdentity(path.join(userDataDir, 'IndexedDB', originDirName(port)))) return { migrated: false }
  } catch { /* ignore */ }
  const dumpPath = path.join(userDataDir, '__migrate.json')
  if (fs.existsSync(dumpPath)) { try { fs.rmSync(dumpPath, { force: true }) } catch { /* ignore */ } }
  const candidates = findLegacyOrigins(userDataDir, ports).slice(0, 1)
  for (const cand of candidates) {
    let server = null
    let win = null
    let done = false
    const waitExport = new Promise(resolve => {
      const timer = setTimeout(() => { done = true; resolve(false) }, 8000)
      const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(true) }
      createTempExportServer(cand.port, distRoot, dumpPath, finish)
        .then(s => { server = s; return true })
        .catch(() => { finish(); return false })
        .then(ok => {
          if (!ok || done) return
          win = new BrowserWindow({
            show: false, width: 400, height: 300,
            webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true }
          })
          win.loadURL(`http://127.0.0.1:${cand.port}/?migrate=export`).catch(() => { finish() })
          win.on('closed', () => { win = null; finish() })
        })
    })
    const ok = await waitExport
    try { if (win && !win.isDestroyed()) win.destroy() } catch { /* ignore */ }
    try { if (server) server.close() } catch { /* ignore */ }
    if (ok && fs.existsSync(dumpPath) && fs.statSync(dumpPath).size > 64) {
      onLog(`ORIGIN_MIGRATED ${cand.name} -> http_127.0.0.1_${port}`)
      return { migrated: true, from: cand.name, to: originDirName(port) }
    }
  }
  return { migrated: false }
}

module.exports = {
  LOOPBACK_PORTS, FIXED_LOOPBACK_PORT, originDirName,
  dirHasIdentity, findLegacyOrigins, migrateLegacyOriginData
}
