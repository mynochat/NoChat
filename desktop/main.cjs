// NoChat Windows 桌面端（Electron）：
// - 打包 dist 到本地，启动 127.0.0.1 回环静态服务，离线可打开界面
// - ?pwa=1 让前端进入已安装态，不再展示“安装到电脑”引导页
// - 关窗隐藏到托盘，保持页面与 WebSocket 在线；托盘可恢复、开机自启或真正退出
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, ipcMain, Notification, desktopCapturer, screen, clipboard, globalShortcut } = require('electron')
const { autoUpdater } = require('electron-updater')
const { LOOPBACK_PORTS, FIXED_LOOPBACK_PORT, migrateLegacyOriginData } = require('./origin-migrate.cjs')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const webpush = require('web-push')
const os = require('node:os')

// 桌面壳设备信息：sandbox 预加载不能 require('os')，改由主进程给同步 IPC。
ipcMain.on('nochat:device-info', (event) => {
  event.returnValue = {
    name: os.hostname() || '我的电脑',
    platform: process.platform,
    arch: process.arch,
    version: app.getVersion()
  }
})

const SMOKE = process.argv.includes('--smoke')
const UPDATE_CHECK_ONLY = process.argv.includes('--update-check')
// 通知、任务栏分组、窗口图标共用同一应用身份，行为对齐微信的“一个应用一个入口”。
// 操作系统不开放微信私有气泡样式，这里只保证 appId / 图标 / 角标一致。
const APP_ID = 'app.nochat.desktop'
const APP_NAME = 'NoChat'
const ICON = path.join(__dirname, 'assets', 'icon.png')
const NOTIFY_ICON = nativeImage.createFromPath(ICON)
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'
}

let win = null
let tray = null
let quitting = false
let localServer = null
let callActive = false
let pendingUpdateVersion = ''
let rebuildTrayMenu = null
let updateTimers = []
// 渲染层（扫码页）可主动触发一次立即查更新，不必等定时器
let triggerUpdateCheck = () => {}

function distRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app-dist')
    : path.resolve(__dirname, '..', 'dist')
}

function startLocalServer() {
  const root = path.resolve(distRoot())
  if (!fs.existsSync(path.join(root, 'index.html'))) {
    return Promise.reject(new Error('dist/index.html 不存在，请先运行 pnpm build'))
  }
  return new Promise((resolve, reject) => {
    localServer = http.createServer((req, res) => {
      try {
        const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname)
        const dumpPath = path.join(app.getPath('userData'), '__migrate.json')
        if (pathname === '/__migrate.json') {
          if (!fs.existsSync(dumpPath)) { res.writeHead(404); res.end('not found'); return }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          fs.createReadStream(dumpPath).pipe(res); return
        }
        if (pathname === '/__migrate-done' && req.method === 'POST') {
          try { fs.rmSync(dumpPath, { force: true }) } catch { /* ignore */ }
          res.writeHead(200); res.end('ok'); return
        }
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
        const target = path.resolve(root, rel)
        if (target !== root && !target.startsWith(root + path.sep)) {
          res.writeHead(403); res.end('forbidden'); return
        }
        let file = target
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
        if (!fs.existsSync(file) && !path.extname(rel)) file = path.join(root, 'index.html')
        if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return }
        const ext = path.extname(file).toLowerCase()
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=0'
        })
        fs.createReadStream(file).pipe(res)
      } catch (e) {
        res.writeHead(500); res.end(String(e && e.message || e))
      }
    })
    // 固定回环端口（0.8.24）：origin 稳定 → IndexedDB/localStorage/SW/Web Push 跨重启不丢。
    // 早期 listen(0) 每次随机端口会让所有用户“重启即空库/重新登录”。
    let idx = 0
    const tryListen = () => {
      if (idx >= LOOPBACK_PORTS.length) { reject(new Error('loopback ports unavailable')); return }
      const port = LOOPBACK_PORTS[idx++]
      const onErr = (e) => {
        try { localServer.removeListener('error', onErr) } catch { /* ignore */ }
        if (e && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) { tryListen(); return }
        reject(e)
      }
      localServer.once('error', onErr)
      localServer.listen(port, '127.0.0.1', () => {
        try { localServer.removeListener('error', onErr) } catch { /* ignore */ }
        // 迁移在主窗口启动前完成（见 app.whenReady），此处只返回固定源
        resolve(`http://127.0.0.1:${port}/`)
      })
    }
    tryListen()
  })
}

function appendUpdateLog(message) {
  try {
    const dir = app.getPath('userData')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'updates.log'), `[${new Date().toISOString()}] ${message}\n`)
  } catch { /* 日志失败不影响主流程 */ }
  try { console.log(message) } catch { /* noop */ }
}

function showNativeNotice(title, body, onClick) {
  try {
    if (!Notification.isSupported()) return false
    const notice = new Notification({
      title,
      body,
      appId: APP_ID,
      icon: NOTIFY_ICON.isEmpty() ? undefined : NOTIFY_ICON,
      silent: false
    })
    if (typeof onClick === 'function') notice.on('click', onClick)
    notice.show()
    return true
  } catch (e) {
    console.error('NOTIFY_FAIL', e && e.message || e)
    return false
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())

  // 渲染进程收到后台消息时调用：即使窗口已隐藏到托盘，也由本机弹出 Windows 系统通知。
  ipcMain.on('nochat:notify', (event, payload) => {
    if (!win || event.sender !== win.webContents) return
    const rawBody = payload && typeof payload.body === 'string' ? payload.body.trim() : ''
    const body = (rawBody || '你有新消息').slice(0, 120)
    const path = payload && typeof payload.path === 'string' && payload.path.startsWith('/') && !payload.path.startsWith('//')
      ? payload.path
      : '/messages'
    showNativeNotice('NoChat', body, () => {
      showWindow()
      if (win) win.webContents.send('nochat:notification-click', { path })
    })
  })

  // 渲染层按本地未读汇聚设置任务角标；Windows 下由 Electron 映射为任务栏覆盖图标。
  ipcMain.on('nochat:badge', (event, payload) => {
    if (!win || event.sender !== win.webContents) return
    const raw = Number(payload && payload.count)
    const count = Number.isFinite(raw) ? Math.max(0, Math.min(99, Math.trunc(raw))) : 0
    try { app.setBadgeCount(count) } catch { /* 平台不支持角标时静默 */ }
  })

  // PC 截图：Electron desktopCapturer 取全屏原图，交给渲染层选区/标注；
  // 截图只在本地处理与剪贴板/当前聊天使用，不上传任何截图服务。
  ipcMain.handle('nochat:capture-screen', async () => {
    const display = screen.getPrimaryDisplay()
    const scale = display.scaleFactor || 1
    const width = Math.max(1, Math.round(display.size.width * scale))
    const height = Math.max(1, Math.round(display.size.height * scale))
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false })
    const source = sources.find(s => String(s.display_id) === String(display.id)) || sources[0]
    if (!source) throw new Error('no screen source')
    const size = source.thumbnail.getSize()
    return { dataUrl: source.thumbnail.toDataURL(), width: size.width, height: size.height }
  })
  ipcMain.handle('nochat:read-clipboard', () => {
    const img = clipboard.readImage()
    return { text: clipboard.readText(), imageDataUrl: img.isEmpty() ? '' : img.toDataURL() }
  })
  ipcMain.handle('nochat:copy-image', (_event, dataUrl) => {
    if (typeof dataUrl !== 'string' || !/^data:image\//.test(dataUrl)) return false
    const img = nativeImage.createFromDataURL(dataUrl)
    if (img.isEmpty()) return false
    clipboard.writeImage(img)
    return true
  })

  // 本机 Web Push 服务点：桌面端在线时可作为好友/同号设备的零内容推送节点。
  let pushVapidCache = null
  function ensurePushVapid() {
    if (pushVapidCache) return pushVapidCache
    const file = path.join(app.getPath('userData'), 'push-vapid.json')
    try {
      if (fs.existsSync(file)) {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (j && j.publicKey && j.privateKey) { pushVapidCache = j; return j }
      }
    } catch { /* 损坏则重建 */ }
    const keys = webpush.generateVAPIDKeys()
    const vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: 'mailto:nochat@localhost', createdAt: Date.now() }
    try { fs.writeFileSync(file, JSON.stringify(vapid), { mode: 0o600 }) } catch { /* ignore */ }
    pushVapidCache = vapid
    return vapid
  }
  ipcMain.handle('nochat:push-vapid-public-key', () => {
    try { return { ok: true, publicKey: ensurePushVapid().publicKey } } catch (e) { return { ok: false, reason: String(e && e.message || e) } }
  })
  ipcMain.handle('nochat:webpush-send', async (event, payload) => {
    if (!win || event.sender !== win.webContents) return { ok: false, reason: 'unauthorized' }
    try {
      const grant = payload && payload.grant
      const body = payload && payload.payload
      if (!grant || typeof grant.endpoint !== 'string' || !grant.keys || !grant.keys.p256dh || !grant.keys.auth || !body) return { ok: false, reason: 'bad-request' }
      const vapid = ensurePushVapid()
      webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey)
      const result = await webpush.sendNotification(
        { endpoint: grant.endpoint, keys: grant.keys },
        JSON.stringify(body),
        { TTL: Number(body.ttl) || 30, urgency: body.type === 'call' ? 'high' : 'normal' }
      )
      return { ok: true, statusCode: Number(result && result.statusCode) || 201 }
    } catch (e) {
      return { ok: false, statusCode: Number(e && e.statusCode) || 0, reason: String(e && e.message || e) }
    }
  })

  // 自动更新静默安装前避开正在通话的时段：由渲染层上报是否在通话/来电中。
  // 登录链路诊断日志（只写短标记，不写身份/消息内容）
  ipcMain.on('nochat:diag', (_event, msg) => {
    try {
      fs.appendFileSync(path.join(app.getPath('userData'), 'handoff.log'),
        '[' + new Date().toISOString() + '] ' + String(msg || '').slice(0, 300) + '\n')
    } catch { /* ignore */ }
  })
  ipcMain.on('nochat:check-update', () => {
    try { triggerUpdateCheck() } catch { /* 检查失败静默 */ }
  })
  ipcMain.on('nochat:call-state', (event, active) => {
    if (win && event.sender === win.webContents) callActive = !!active
  })

  function showWindow() {
    if (!win) { createWindow(); return }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  function openExternalIfSafe(url) {
    try {
      const u = new URL(url)
      if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') shell.openExternal(url)
    } catch { /* ignore */ }
  }

  function createWindow(origin) {
    win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 360,
      minHeight: 560,
      show: !SMOKE,
      autoHideMenuBar: true,
      backgroundColor: '#2F6FED',
      icon: NOTIFY_ICON.isEmpty() ? ICON : NOTIFY_ICON,
      title: APP_NAME,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    win.webContents.setWindowOpenHandler(({ url }) => {
      openExternalIfSafe(url)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (event, url) => {
      if (origin && !url.startsWith(origin)) {
        event.preventDefault()
        openExternalIfSafe(url)
      }
    })
    win.loadURL(`${origin}?pwa=1`)
    if (!SMOKE) {
      win.once('ready-to-show', () => win.show())
      win.on('close', (event) => {
        if (quitting) return
        event.preventDefault()
        win.hide()
      })
    }
    win.on('closed', () => { win = null; callActive = false })
    if (SMOKE) {
      const timer = setTimeout(() => { console.error('SMOKE_TIMEOUT'); app.exit(1) }, 15000)
      win.webContents.once('did-finish-load', async () => {
        clearTimeout(timer)
        try {
          const result = await win.webContents.executeJavaScript(`({ title: document.title, url: location.href, mounted: !!document.querySelector('#app')?.children?.length, desktopBridge: typeof window.nochatDesktop?.notify === 'function' })`)
          console.log('SMOKE_OK ' + JSON.stringify(result))
          app.exit(result && result.mounted && result.desktopBridge ? 0 : 2)
        } catch (e) {
          console.error('SMOKE_FAIL ' + (e && e.message || e))
          app.exit(3)
        }
      })
    }
  }

  function installUpdateNow() {
    if (!pendingUpdateVersion || quitting) return
    quitting = true
    console.log('UPDATE_INSTALLING', pendingUpdateVersion)
    try {
      autoUpdater.quitAndInstall(true, true)
    } catch (e) {
      quitting = false
      console.error('UPDATE_INSTALL_FAIL', e && e.message || e)
    }
  }

  function setupAutoUpdater() {
    if (!app.isPackaged || SMOKE) return
    autoUpdater.logger = {
      info: msg => appendUpdateLog(`UPDATE_INFO ${msg}`),
      warn: msg => appendUpdateLog(`UPDATE_WARN ${msg}`),
      error: msg => appendUpdateLog(`UPDATE_ERROR ${msg}`),
      debug: () => {}
    }
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.autoRunAppAfterInstall = true
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    autoUpdater.on('error', err => appendUpdateLog(`UPDATE_ERROR ${err && err.message || err}`))
    autoUpdater.on('update-available', info => appendUpdateLog(`UPDATE_AVAILABLE ${info && info.version}`))
    autoUpdater.on('update-not-available', info => appendUpdateLog(`UPDATE_NONE ${info && info.version}`))
    autoUpdater.on('update-downloaded', info => {
      pendingUpdateVersion = String(info && info.version || '')
      appendUpdateLog(`UPDATE_DOWNLOADED ${pendingUpdateVersion}`)
      if (pendingUpdateVersion) {
        if (rebuildTrayMenu) rebuildTrayMenu()
        // 老板口径（0.8.23）：有新版就自动静默升级，不让用户手动点。
        // 不打断通话；没在通话时 2 秒后自动 quitAndInstall（自动重启进新版）。
        if (!callActive) {
          const t = setTimeout(() => { if (!quitting && !callActive) installUpdateNow() }, 2000)
          updateTimers.push(t)
        }
      }
    })
    const check = () => {
      if (quitting) return
      autoUpdater.checkForUpdates()
        .then(result => {
          if (result) appendUpdateLog(`UPDATE_CHECK_OK latest=${result.updateInfo && result.updateInfo.version || 'unknown'} available=${!!result.isUpdateAvailable}`)
        })
        .catch(e => appendUpdateLog(`UPDATE_CHECK_FAIL ${e && e.message || e}`))
    }
    // 打开后第一时间查更新（0.8.23：原来等 8 秒太久）。
    triggerUpdateCheck = check
    const firstCheck = setTimeout(check, 300)
    const pollCheck = setInterval(check, 30 * 60 * 1000)
    // 下载完等空闲自动升级：每 5 秒看一次，不在通话就立刻静默安装（不再要求窗口隐藏）。
    const autoInstallWhenIdle = setInterval(() => {
      if (!pendingUpdateVersion || quitting || callActive) return
      installUpdateNow()
    }, 5 * 1000)
    updateTimers.push(firstCheck, pollCheck, autoInstallWhenIdle)
  }

  async function runUpdateCheckOnly() {
    if (!app.isPackaged) {
      appendUpdateLog('UPDATE_CHECK_FAIL not-packaged')
      app.exit(3)
      return
    }
    autoUpdater.logger = {
      info: msg => appendUpdateLog(`UPDATE_INFO ${msg}`),
      warn: msg => appendUpdateLog(`UPDATE_WARN ${msg}`),
      error: msg => appendUpdateLog(`UPDATE_ERROR ${msg}`),
      debug: () => {}
    }
    autoUpdater.autoDownload = false
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false
    try {
      const result = await autoUpdater.checkForUpdates()
      appendUpdateLog(`UPDATE_CHECK_OK latest=${result && result.updateInfo && result.updateInfo.version || 'unknown'} available=${!!(result && result.isUpdateAvailable)}`)
      app.exit(0)
    } catch (e) {
      appendUpdateLog(`UPDATE_CHECK_FAIL ${e && e.message || e}`)
      app.exit(1)
    }
  }

  function createTray() {
    const img = NOTIFY_ICON
    tray = new Tray(img.isEmpty() ? img : img.resize({ width: 16, height: 16 }))
    tray.setToolTip('NoChat · 在线中（点此打开）')
    rebuildTrayMenu = () => {
      if (!tray) return
      const autoStart = app.getLoginItemSettings().openAtLogin
      const items = []
      if (pendingUpdateVersion) {
        items.push({
          label: `立即重启并升级到 v${pendingUpdateVersion}`,
          click: () => installUpdateNow()
        })
        items.push({ type: 'separator' })
      }
      items.push(
        { label: '打开 NoChat', click: () => showWindow() },
        { label: '开机自动启动（托盘常驻）', type: 'checkbox', checked: autoStart, click: (item) => app.setLoginItemSettings({ openAtLogin: !!item.checked }) },
        { type: 'separator' },
        { label: '退出 NoChat（会离线）', click: () => { quitting = true; app.quit() } }
      )
      tray.setContextMenu(Menu.buildFromTemplate(items))
    }
    tray.on('click', () => showWindow())
    tray.on('double-click', () => showWindow())
    tray.on('right-click', () => rebuildTrayMenu && rebuildTrayMenu())
    rebuildTrayMenu()
  }

  app.whenReady().then(async () => {
    if (UPDATE_CHECK_ONLY) { await runUpdateCheckOnly(); return }
    // 版本变化时清理旧 Service Worker / CacheStorage（0.8.30）：
    // 防止桌面端升级安装后仍被旧 SW 缓存的旧版页面/脚本接管（扫码登录等新修复不生效）。
    try {
      const { session } = require('electron')
      const verFile = path.join(app.getPath('userData'), 'nochat-client-version')
      const ver = app.getVersion()
      let prev = ''
      try { prev = fs.readFileSync(verFile, 'utf8').trim() } catch { /* noop */ }
      if (prev !== ver) {
        try { fs.writeFileSync(verFile, ver) } catch { /* noop */ }
        await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
        appendUpdateLog('SW_CACHE_RESET ' + (prev || 'none') + ' -> ' + ver)
      }
    } catch (e) { appendUpdateLog('SW_CACHE_RESET_FAIL ' + (e && e.message || e)) }
    try {
      const origin = process.env.NOCHAT_URL || await startLocalServer()
      if (!process.env.NOCHAT_URL) {
        try {
          await migrateLegacyOriginData({
            userDataDir: app.getPath('userData'),
            distRoot: distRoot(),
            port: new URL(origin).port,
            ports: LOOPBACK_PORTS,
            BrowserWindow,
            preloadPath: path.join(__dirname, 'preload.cjs'),
            onLog: appendUpdateLog
          })
        } catch (e) { appendUpdateLog(`ORIGIN_MIGRATE_FAIL ${e && e.message || e}`) }
      }
      createWindow(origin.endsWith('/') ? origin : origin + '/')
      if (!SMOKE) {
        createTray(); setupAutoUpdater()
        // 微信式截图快捷键：窗口在托盘时也能唤起 NoChat 并进入截图。
        try {
          globalShortcut.register('CommandOrControl+Alt+S', () => {
            showWindow()
            if (win) win.webContents.send('nochat:screenshot-shortcut')
          })
        } catch { /* 快捷键被占用时不阻断应用 */ }
      }
    } catch (e) {
      console.error(e)
      if (SMOKE) app.exit(4)
    }
  })

  app.on('window-all-closed', () => { if (!SMOKE) { /* keep alive in tray */ } })
  app.on('before-quit', () => { quitting = true; for (const t of updateTimers) { clearTimeout(t); clearInterval(t) } updateTimers = []; try { globalShortcut.unregisterAll() } catch {} try { app.setBadgeCount(0) } catch {} try { localServer && localServer.close() } catch {} })
  app.on('activate', () => showWindow())
}

