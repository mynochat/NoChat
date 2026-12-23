// NoChat 桌面壳预加载桥：只暴露本机通知/截图/剪贴板能力，不开放 Node.js / 文件系统给网页。
// 注意：sandbox:true 下预加载不能 require('os')/相对 JSON；主机信息从主进程同步 IPC 取。
const { contextBridge, ipcRenderer } = require('electron')
let deviceInfo = { name: '我的电脑', platform: process.platform, arch: process.arch, version: '' }
try {
  const info = ipcRenderer.sendSync('nochat:device-info')
  if (info && typeof info === 'object') deviceInfo = { ...deviceInfo, ...info }
} catch { /* IPC 不可用时退回安全默认值 */ }

contextBridge.exposeInMainWorld('nochatDesktop', {
  isDesktop: true,
  platform: deviceInfo.platform || process.platform,
  deviceInfo: {
    name: deviceInfo.name || '我的电脑',
    platform: deviceInfo.platform || process.platform,
    arch: deviceInfo.arch || process.arch,
    version: deviceInfo.version || ''
  },
  setCallActive: (active) => ipcRenderer.send('nochat:call-state', !!active),
  /** 扫码页/登录页立即触发主进程检查新版本（自动下载并静默升级） */
  checkUpdate: () => ipcRenderer.send('nochat:check-update'),
  diag: (msg) => { try { ipcRenderer.send('nochat:diag', msg) } catch { /* ignore */ } },
  notify: (payload) => {
    ipcRenderer.send('nochat:notify', {
      body: payload && typeof payload.body === 'string' ? payload.body : '',
      path: payload && typeof payload.path === 'string' ? payload.path : '/messages'
    })
  },
  setBadgeCount: (count) => ipcRenderer.send('nochat:badge', { count }),
  getPushVapidPublicKey: () => ipcRenderer.invoke('nochat:push-vapid-public-key'),
  sendWebPush: (payload) => ipcRenderer.invoke('nochat:webpush-send', payload),
  captureScreen: () => ipcRenderer.invoke('nochat:capture-screen'),
  copyImage: (dataUrl) => ipcRenderer.invoke('nochat:copy-image', dataUrl),
  readClipboard: () => ipcRenderer.invoke('nochat:read-clipboard'),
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

