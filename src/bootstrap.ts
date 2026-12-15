// 主应用引导：从 main.ts 动态 import，确保启动守卫已先行放行。
// 这里保留原来的挂载逻辑，一行未改语义。
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { runCacheGuard, installBrowserCloseCleanup, purgeOnFreshBrowserSession } from './core/cache-guard'
import { startInstallWatch } from './core/install'
import router from './router'
import './styles/theme.css'
import { i18n } from './i18n' // i18n 挂载：唯一一处入口修改，视图模板不动

startInstallWatch()
// 浏览器标签页（非已装 PWA）：关闭/离开页面立刻清缓存；新开浏览器会话时再兜底清一次。
installBrowserCloseCleanup()
createApp(App).use(createPinia()).use(router).use(i18n).mount('#app')

// 层 1：注册 Service Worker（Web Push 必需；injectManifest 模式下需手动注册）。
// iOS PWA 必须从「主屏幕图标」打开才允许推送；普通标签页注册会被浏览器忽略，不报错。
// 2026-12-14 修「老用户卡在旧版本」：原来只 register 不检查更新，新包永远装不上。
// 现在：updateViaCache:'none' 强制每次绕过 HTTP 缓存取 sw.js；回到前台/每 15 分钟主动查更新；
// 新 SW 接管（controllerchange）后自动刷新一次，保证页面与新资源同版本。
if ('serviceWorker' in navigator) {
  const initSw = async () => {
    try {
      // 非已装 PWA：新浏览器会话先把上次残留的 Cache Storage / 旧 SW 清干净，再注册新 SW。
      await purgeOnFreshBrowserSession()
      // SP-13/V080-pc-02：记录注册前是否已有 controller；首次安装不 reload（避免启动白屏），仅升级时软刷新。
      const hadController = !!navigator.serviceWorker.controller
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
      const check = () => { reg.update().catch(() => { /* 离线时忽略 */ }) }
      check()
      window.setInterval(check, 15 * 60 * 1000)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check()
      })
      let reloaded = false
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded || !hadController) return
        reloaded = true
        if (!document.hidden) location.reload()
      })
    } catch (err) {
      try { console.warn('[NoChat] Service Worker 注册失败：', err) } catch { /* ignore */ }
    }
  }
  // V080-pc-02：动态 import 后 load 可能已触发；readyState=complete 时必须立即执行，不能再等永不发生的 load。
  if (document.readyState === 'complete') void initSw()
  else window.addEventListener('load', () => { void initSw() }, { once: true })
}
// 层 2：缓存自愈（2026-12-14）：服务器版本比本包新 → 清 Cache Storage + 反注册旧 SW + 重载一次。
// 目的：手机上删掉桌面图标后再用浏览器打开，不会还跑着旧包里的旧落地逻辑。
// V080-pc-03：版本自愈移出首屏关键路径，首帧后再跑，避免启动期 fetch/purge/reload。
setTimeout(() => { void runCacheGuard() }, 2500)


