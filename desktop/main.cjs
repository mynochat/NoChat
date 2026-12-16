// NoChat 桌面托盘壳（#1051）：网页/PWA 的右上角 × 受浏览器限制无法拦截；
// 桌面壳里把 × 改成「隐藏到右下角托盘」继续联网，托盘可恢复窗口或真正退出。
const { app, BrowserWindow, Tray, Menu, nativeImage } = require('electron')
const path = require('node:path')

const APP_URL = process.env.NOCHAT_URL || 'https://mynochat.github.io/NoChat/'
const ICON = path.join(__dirname, 'assets', 'icon.png')

let win = null
let tray = null
let quitting = false

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())

  function showWindow() {
    if (!win) { createWindow(); return }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 360,
      minHeight: 560,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: '#2F6FED',
      icon: ICON,
      title: 'NoChat',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    })
    win.loadURL(APP_URL)
    win.once('ready-to-show', () => win.show())
    // 关键：点右上角 × 不退出，只隐藏到托盘 → 页面/WebSocket 保持在线
    win.on('close', (event) => {
      if (quitting) return
      event.preventDefault()
      win.hide()
    })
    win.on('closed', () => { win = null })
  }

  function createTray() {
    const img = nativeImage.createFromPath(ICON)
    tray = new Tray(img.isEmpty() ? img : img.resize({ width: 16, height: 16 }))
    tray.setToolTip('NoChat · 在线中（点此打开）')
    const rebuild = () => {
      const autoStart = app.getLoginItemSettings().openAtLogin
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: '打开 NoChat', click: () => showWindow() },
        {
          label: '开机自动启动（托盘常驻）',
          type: 'checkbox',
          checked: autoStart,
          click: (item) => app.setLoginItemSettings({ openAtLogin: !!item.checked }),
        },
        { type: 'separator' },
        { label: '退出 NoChat（会离线）', click: () => { quitting = true; app.quit() } },
      ]))
    }
    tray.on('click', () => showWindow())
    tray.on('double-click', () => showWindow())
    tray.on('right-click', () => rebuild())
    rebuild()
  }

  app.whenReady().then(() => {
    createWindow()
    createTray()
  })

  // 关掉窗口后仍驻留托盘，不退出
  app.on('window-all-closed', () => { /* keep alive in tray */ })
  app.on('before-quit', () => { quitting = true })
  app.on('activate', () => showWindow())
}