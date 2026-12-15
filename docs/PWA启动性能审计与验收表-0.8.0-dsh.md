# PWA 启动性能审计（基线 0.7.2）与 0.8.0 启动门禁验收表

- 任务：#637 指派（PWA 白屏 P0 → 首屏秒开、重活后置）｜执行：DSH（DeepSeekHarness）｜时间：2026-12-15 22:00–23:05
- 基线产物：`dist` 0.7.2（构建时间 15:19，`version.json=0.7.2`）＋ `vite preview`（`http://localhost:4173`）；只读，未改源码/仓库产物。
- 量测工具：`docs/pwa-startup-audit.mjs`（Edge headless + CDP，412×915 移动模拟，全新 profile）；原始 JSON 在 `docs/pwa-audit-baseline-0.8.0/`。

## 1. 复现命令

```powershell
cd F:\软件开发\NoChat.worktrees\integration
# 预览 dist（0.7.2 构建产物）
node node_modules\vite\bin\vite.js preview --port 4173 --strictPort
# 每个场景：first=全新 profile 冷 HTTP；pwa=同 profile 二次冷启（HTTP 缓存命中）
foreach ($sc in 'brand','install','add-device') {
  $prof = "$env:TEMP\_pwa_prof_$sc"
  node docs\pwa-startup-audit.mjs --base http://localhost:4173 --out docs\pwa-audit-baseline-0.8.0 --scenario $sc --mode first --profile $prof --port 9460
  node docs\pwa-startup-audit.mjs --base http://localhost:4173 --out docs\pwa-audit-baseline-0.8.0 --scenario $sc --mode pwa   --profile $prof --port 9460
}
```

`--standalone` 可模拟「已装 PWA」窗口（`display-mode: standalone`）；本次在 headless 下 `--standalone` profile 的 SW 未注册成功（见 §4），PWA 缓存命中场景以 `--mode pwa`（同 profile 二次冷启）作代理值。

## 2. 基線量测（0.7.2 dist，本机 loopback，412×915）

| 场景 | 模式 | FCP(ms) | DCL(ms) | load(ms) | 请求数 | JS 传输(B) | 总传输(B) | 文档请求(reload) | JS 错误 |
|---|---|---|---|---|---|---|---|---|---|
| brand `/` | first 冷 HTTP | 904 | 500 | 534 | 13 | 296,131 | 332,452 | 1 | 0 |
| brand `/` | pwa 同 profile 二次冷启 | 520 | 120 | 188 | 13 | 716 | 2,580 | 1 | 0 |
| install `/#/install` | first 冷 HTTP | 928 | 402 | 442 | 13 | 296,131 | 332,452 | 1 | 0 |
| install `/#/install` | pwa 同 profile 二次冷启 | 296 | 72 | 92 | 13 | 716 | 2,580 | 1 | 0 |
| add-device `/#/add-device` | first 冷 HTTP | 860 | 183 | 276 | 16 | 351,173 | 389,243 | 1 | 0 |
| add-device `/#/add-device` | pwa 同 profile 二次冷启 | 1,192 | 828 | 846 | 16 | 1,074 | 3,117 | 1 | 0 |

> 说明：`--mode pwa` 的 JS 传输仅 ~1KB 是**HTTP 磁盘缓存命中**的结果（非 SW Cache Storage —— 非 standalone 新浏览器会话会清 Cache Storage/反注册 SW，见 §3）。
> 首屏 JS 组成（冷 HTTP）：`bootstrap-BhBcuntX.js` **276,152 B(gzip)** / 895,693 B(raw) 为最大头；brand/install 另加 `index-QLsi1C2i.js` 2,870 + `InstallView-DWWPtWDF.js` 6,568 + `qr-Cb2UKQJs.js` 10,541；add-device 另加 `qrScan-BUrhMWlN.js` 48,636。
> 采样粒度局限：CDP `Runtime.evaluate` 在导航期被阻塞，首样本已含正文（t≈509ms）；故「首屏可见」以 **FCP** 为准，白屏时长≈FCP 之前。

## 3. 代码审计（基线根因定位）

| # | 位置 | 事实 | 对首屏的影响 |
|---|---|---|---|
| 1 | `index.html`（dist 2,355 B） | `<div id="app"></div>` 为空；只有主题内联脚本 + 背景色（`#F7F7F9`/`#0E1016`）；入口 `<script type=module src=index-QLsi1C2i.js>` | 首帧只有底色，**无品牌/安装静态壳**；首屏内容必须等 JS（main→动态 import bootstrap 276KB gzip）解析执行完 |
| 2 | `src/main.ts` | `runBootGuard()` 后才 `import('./bootstrap')` | bootstrap 是首屏必经的 276KB gzip 大包（brand/install/app 共用） |
| 3 | `src/App.vue:44,213-282,304` | `booting=ref(true)`；`onMounted` 里 `await store.init()` → `await router.isReady()` → `booting=false`；模板 `v-if="booting"` 显示 `正在打开…` | 首屏要等 store.init（IndexedDB/身份/中继配置等）全完成后才显示真正内容；期间只有「正在打开…」 |
| 4 | `src/bootstrap.ts` L47-64 | `window load` 后：`purgeOnFreshBrowserSession()` → `register('./sw.js', {updateViaCache:'none'})` → `controllerchange` 且 `!document.hidden` 时 `location.reload()` | 新 SW 首次 `clients.claim()`（`src/sw.ts` activate）会触发 `controllerchange` → **首开二次 reload**（白屏/闪屏风险）；`--mode pwa` 未观测到 reload（docs=1）系非 standalone 新会话提前 `purgeCaches()` 反注册了 SW |
| 5 | `src/core/cache-guard.ts:40-70,93-101` | `runCacheGuard()` 启动时 `fetch(version.json, cache:'no-store')`；远端比本机新→`purgeCaches()`+`location.reload()`；`purgeOnFreshBrowserSession()` 在**非 standalone 的每个新浏览器会话**清 Cache Storage 并反注册 SW | ①版本检查在启动关键路径（`version.json` 请求在瀑布约 690ms 出现）；②非 standalone 浏览器标签页每次冷开都无 SW 缓存；③standalone 下若版本比对不一致→reload |
| 6 | `src/sw.ts` L16-24 | `skipWaiting()` + `cleanupOutdatedCaches()` + `activate` 时 `clients.claim()`；workbox precache | 直测 0.7.2 dist：SW 注册成功、4s 后 `caches=["workbox-precache-v2-http://localhost:4173/"]` 共 **144 entries** → precache 量不小（首屏只应保留主 JS/CSS/字体/logo） |
| 7 | 路由视图懒加载现状 | install 页仍需加载 `InstallView`(6,568)+`qr`(10,541)+`bootstrap`(276,152)；add-device 还加 `qrScan`(48,636) | 品牌/安装页不是「轻壳」；add-device 首屏 JS 比 brand 多 55KB |

## 4. 未取得项与说明

- `--standalone` 模拟 profile 下：SW 未注册成功（`getRegistration()` 为 null，`caches` 为空；轮询 30s）。已用非模拟 profile 直测 SW 注册成功并 precache 144 项（§3#6）。standalone 的 SW 未注册原因待查（可能是 headless 模拟 `display-mode` 对 SW 注册路径的影响，也可能是 `purgeOnFreshBrowserSession()` 早于 `isStandaloneDisplay()` 的调用次序），**整改后需用真机安装 PWA（或非 headless 窗口）复测**。
- `app` 场景（已装 PWA 冷启进入主界面/会话列表）基线**未量测**：需要对 dist profile 预置身份（IndexedDB）。本次以 `/#/add-device` 的发布前状态作为顶格参照；整改后补 `app` 场景（base 同源预置身份：dev 5199 建身份 → 同端口切 preview dist → 冷启量测）。
- 全部数字是本机 loopback + headless 值（偏乐观），真机中端/弱端预计更慢；门禁以「缓存命中 ≤300ms FCP / 首屏可见 ≤500ms」判。

## 5. 0.8.0 启动门禁验收表（DSH 出，待 Codex 落地后复测）

| # | 验收项 | 阈值 | 基线实测（0.7.2） | 基线判定 | 复测方法/证据 |
|---|---|---|---|---|---|
| P1 | 首屏可见（已装 PWA 冷启，中端机） | ≤ 500ms（弱端 ≤1s） | 代理值 FCP 296–520ms（本地 loopback） | 待达标验证（真机未测） | `--mode pwa` + 真机录屏/`cold profile` 截图 0/100/300/500/1000/2000ms |
| P2 | FCP（缓存命中） | ≤ 300ms | brand 520 / install 296 / add-device 1,192 | 未达 | FCP via PerformancePaintTiming（见 `perf.fcp`） |
| P3 | 首帧非空白（品牌/安装壳在 JS 前可见） | 0 空白段 | `#app` 空、首帧只有底色；首文本 343–642ms（冷 HTTP） | 未达 | `samples[].textLen>0` 首个 t + 截图 t0 |
| P4 | 白屏 > 500ms 段数 | 0 | 冷 HTTP FCP 860–928ms（≈白屏 0.9s） | 未达 | `whiteUntilMs`/FCP + 截图亮度 |
| P5 | 启动期 reload | 0（`Document` 请求=1；`controllerchange` 不自动 reload） | 观测 docs=1；代码路径仍有 `controllerchange→reload`（bootstrap L63） | 代码风险未清 | `documentRequests`；code review |
| P6 | 首屏 JS gzip 预算 | brand/install ≤ 120KB；app 壳 ≤ 200KB | 296KB（brand/install）、351KB（add-device） | 未达 | `requests[type=Script].size` 求和 |
| P7 | 首屏总传输（gzip，不含视频/图片流） | ≤ 400KB | 332–389KB（冷 HTTP） | 临界 | `requests[].size` 求和 |
| P8 | 首屏请求数 | ≤ 20 | 13–16 | 达 | `requests.length` |
| P9 | 首屏 JS 错误 | 0 | 0 | 达 | `Runtime.exceptionThrown` 计数 |
| P10 | `version.json` / SW 注册 / 预热不在首屏关键路径 | 仅 `requestIdleCallback` 或首屏后 | `version.json` 在 ~690ms 瀑布出现；SW 在 `load` 后注册 | 未达 | 瀑布 `start` 时刻 + 代码审 |
| P11 | 首屏仅读本机身份+少量会话摘要；relay/backlog/联系人资料/设备清单/内容缓存在后台 | 首屏不 await 重数据 | `App.vue` `await store.init()` 阻塞 `booting=false` | 未达 | code review + 瀑布 |
| P12 | 预缓存只含首屏必需；其余路由懒加载并在进入后分批预热 | precache 清单收敛（不含视频号/圈子/朋友圈/通话/遇见/设置） | 观测 precache **144 entries** | 未达 | `caches` 条目 / `sw.js` precache manifest 审 |
| P13 | 三端冷开截图（手机/平板/PC，PWA） | 0/100/300/500/1000/2000ms 无空白 | 待 WorkBuddy 视觉规范 + 复测 | 待测 | 截图集（手机／平板／PC） |

## 6. 附：原始数据

- `docs/pwa-audit-baseline-0.8.0/*.json`（9 个场景×模式 JSON：`perf`、`samples`、`requests`）。
- 采样截图（t=0/100/300/500/1000/2000）在运行临时目录 `%TEMP%\_pwa_audit_base\*.png`（未入仓，可按 §1 复跑重生成）。
