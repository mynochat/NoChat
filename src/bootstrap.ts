// 主应用引导：从 main.ts 动态 import，确保启动守卫已先行放行。
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { installBrowserCloseCleanup, purgeOnFreshBrowserSession } from './core/cache-guard'
import { installPwaAutoUpdate } from './core/pwa-update'
import { runOriginExportMode, applyPendingOriginMigration } from './core/origin-migration'
import { startInstallWatch } from './core/install'
import router from './router'
import './styles/theme.css'
import { i18n } from './i18n'
startInstallWatch()
// 浏览器标签页（非已装 PWA）：关闭/离开页面只清缓存，不注销 SW（保住 Web Push 订阅）。
installBrowserCloseCleanup()

// 桌面端 origin 迁移：老随机端口窗口负责导出；固定端口启动先导入老数据再挂载应用（保证 store.init 读得到身份）。
// 迁移必须 await 完成后再 mount，避免 store.init 与导入竞态。
void (async () => {
  try {
    if (await runOriginExportMode()) return
    await applyPendingOriginMigration()
  } catch { /* 迁移失败不拦启动 */ }
  createApp(App).use(createPinia()).use(router).use(i18n).mount('#app')
  // PWA 静默自动更新：后台检查 sw.js，进入/回前台/恢复网络时也会查；新 SW 接管后空闲自动刷新。
  void installPwaAutoUpdate()
  const purgeAfterLoad = () => { void purgeOnFreshBrowserSession() }
  if (document.readyState === 'complete') purgeAfterLoad()
  else window.addEventListener('load', purgeAfterLoad, { once: true })
})()
