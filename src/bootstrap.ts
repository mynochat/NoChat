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
// 桌面端 origin 迁移：老随机端口窗口负责导出；固定端口启动先导入老数据再挂载应用（保证 store.init 读得到身份）
void (async () => {
  if (await runOriginExportMode()) return
  await applyPendingOriginMigration()
})()
// 浏览器标签页（非已装 PWA）：关闭/离开页面只清缓存，不注销 SW（保住 Web Push 订阅）。
installBrowserCloseCleanup()
createApp(App).use(createPinia()).use(router).use(i18n).mount('#app')

// PWA 静默自动更新：后台检查 sw.js，进入/回前台/恢复网络时也会查；新 SW 接管后空闲自动刷新。
// 动态 import 后 load 可能已触发；readyState=complete 时立即执行。
// SW 不等 load：首包慢时也要尽快接管缓存，下一次打开直接离线秒开。
void installPwaAutoUpdate()
const purgeAfterLoad = () => { void purgeOnFreshBrowserSession() }
if (document.readyState === 'complete') purgeAfterLoad()
else window.addEventListener('load', purgeAfterLoad, { once: true })
