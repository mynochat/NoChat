// NoChat 桌面壳预加载桥：只暴露本机通知能力，不开放 Node.js / 文件系统给网页。
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('nochatDesktop', {
  isDesktop: true,
  platform: process.platform,
  setCallActive: (active) => ipcRenderer.send('nochat:call-state', !!active),
  notify: (payload) => {
    ipcRenderer.send('nochat:notify', {
      body: payload && typeof payload.body === 'string' ? payload.body : '',
      path: payload && typeof payload.path === 'string' ? payload.path : '/messages'
    })
  },
  onNotificationClick: (callback) => {
    const handler = (_event, payload) => {
      try { callback(payload || {}) } catch { /* 页面回调错误不影响主进程 */ }
    }
    ipcRenderer.on('nochat:notification-click', handler)
    return () => ipcRenderer.removeListener('nochat:notification-click', handler)
  }
})
