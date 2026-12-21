// NoChat 桌面壳预加载桥：只暴露本机通知能力，不开放 Node.js / 文件系统给网页。
const { contextBridge, ipcRenderer } = require('electron')
const os = require('os')
let appVersion = ''
try { appVersion = require('./package.json').version } catch { /* 打包后取不到就用空串 */ }

contextBridge.exposeInMainWorld('nochatDesktop', {
  isDesktop: true,
  platform: process.platform,
  deviceInfo: { name: os.hostname() || '我的电脑', platform: process.platform, arch: process.arch, version: appVersion },
  setCallActive: (active) => ipcRenderer.send('nochat:call-state', !!active),
  notify: (payload) => {
    ipcRenderer.send('nochat:notify', {
      body: payload && typeof payload.body === 'string' ? payload.body : '',
      path: payload && typeof payload.path === 'string' ? payload.path : '/messages'
    })
  },
  setBadgeCount: (count) => ipcRenderer.send('nochat:badge', { count }),
  captureScreen: () => ipcRenderer.invoke('nochat:capture-screen'),
  copyImage: (dataUrl) => ipcRenderer.invoke('nochat:copy-image', dataUrl),
  onScreenshotShortcut: (callback) => {
    const handler = () => { try { callback() } catch { /* 页面回调错误不影响主进程 */ } }
    ipcRenderer.on('nochat:screenshot-shortcut', handler)
    return () => ipcRenderer.removeListener('nochat:screenshot-shortcut', handler)
  },
  onNotificationClick: (callback) => {
    const handler = (_event, payload) => {
      try { callback(payload || {}) } catch { /* 页面回调错误不影响主进程 */ }
    }
    ipcRenderer.on('nochat:notification-click', handler)
    return () => ipcRenderer.removeListener('nochat:notification-click', handler)
  }
})
