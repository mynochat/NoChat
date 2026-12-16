# 复核：PWA 关掉重开又要登录码（V080-pc-04 / #925）——独立复现 + 修复验证

- 复核人：DSH（独立验证，不参与实现）
- 日期：2026-12-16 17:0x–17:4x
- 被复核修复：`36c875f`（fix(pwa): 冷启动有身份不再落 /install 登录码页（correction 覆盖 /install + 行为回归））
- 验证快照：`8b350db`（含 36c875f；另有 8b350db 的 PC 无身份→扫码登录页改动）、`ed124e2`（当前 HEAD；入口代码见 §6）
- 证据目录：`docs/_audit_pwa_login_keep_dsh/`（9 个 JSON + 5 张截图）；探针脚本 `程序员小T/_boot_identity_probe_dsh.mjs`

## 1. 老板报的现象（#934/#935）

> 「PWA 安装到本地，点右上角关闭，就全部退出了，通讯也断了，重新打开，又要登录码接入一次，这样很不合理。」
> 「一次登后，除非退出账号，要一直保持登录状态。」

## 2. 判定口径（本轮只验「有身份冷启动是否被要求重新接入」）

| 项 | 口径 |
|---|---|
| 身份 | 用 dev server 的 core API `identity.createIdentity()` 建身份，再 `db.setRecoveryConfirmed(true)` 并整页重载（= 真实用户走完 12 词确认、已登录态），身份落在 profile 的 IndexedDB |
| 冷启动 | 关掉浏览器进程，**同一 profile** 对 **prod dist**（`vite build` 产物）根地址 `/` 冷启（= PWA `start_url: './'`），起静态服务占用同一端口 5200 → 同源、身份可读 |
| 已装 PWA | `--app=<url>` 起独立窗口，实测 `matchMedia('(display-mode: standalone)')` → `standalone=true`，且 `serviceWorker.controller=true`（区别于普通标签页） |
| 通过 | 最终路由不落 `/install`、`/add-device`、`/identity`、`/recovery`，且页面不出现「登录码」接入页 |
| 对照 | 旧版 `b60edb8`（修复前）与新版 `8b350db`（含 36c875f）各用各自 dist 与 profile 跑同一探针 |

探针采样：每 150ms 读 `location.hash` + 正文前 180 字 + `matchMedia(standalone)`；记录路由变化轨迹；截图存 `cold-*.png`。

## 3. 结果对照

| 标签 | 构建 | 启动方式 | 最终路由 | 登录码页 | 判定 |
|---|---|---|---|---|---|
| `b60edb8-app-seeded` | 旧 b60edb8 | standalone 冷启 | `#/install?mode=desktop` | 出现「这台电脑还没有身份 / 登录码接入 / 输入身份码接入」 | **FAIL（复现）** |
| `b60edb8` | 旧 b60edb8 | 普通标签页冷启 | `#/install?mode=desktop` | 否（显示安装引导/欢迎页） | **FAIL（同因，未进主壳）** |
| `8b350db-seeded` | 新 8b350db | 普通标签页冷启 | `#/messages` | 否，正文=消息列表（发给自己/新的朋友/我的设备） | **PASS** |
| `8b350db-app1-seeded` | 新 8b350db | standalone 冷启（第 1 次） | `#/messages` | 否 | **PASS** |
| `8b350db-app2-seeded` | 新 8b350db | standalone 冷启（第 2 次） | `#/messages`（见 §5 瞬态） | 否 | **PASS** |
| `ed124e2-empty-tab` | 当前 HEAD | 无身份 · 标签页 | `#/install?mode=desktop` | 否（安装引导） | 符合设计（8b350db 起：浏览器标签页先走安装引导） |
| `ed124e2-empty-app` | 当前 HEAD | 无身份 · standalone | `#/add-device?role=new` | 否（新「扫码登录」一屏：扫码登录 / 二维码 3 分钟有效 / 输入身份码登录 / 刷新二维码 / 返回） | 符合设计（8b350db 起：已装桌面端无身份直接扫码登录） |

旧版复现截图 `cold-b60edb8-app-seeded.png`：标题「这台电脑还没有身份」，两张卡片「登录码接入」「输入身份码接入」，底部「已安装到这台电脑 · PWA」——与老板描述一致。
新版截图 `cold-8b350db-app2-seeded.png`：PC 主壳（左导轨 + 消息列表），无登录码入口。

路由时间线（有身份）：
- 旧 b60edb8 standalone：`#/`(777ms) → `#/install?mode=desktop`(1286ms 起，此后 9s 观测窗内一直停在该页)；
- 新 8b350db standalone #1：`#/messages` 首采 535ms 已是主壳正文；
- 新 8b350db 普通标签页：`#/`(572ms) → `#/messages`(1272ms) → 1761ms 主壳正文；
- 三轮 `sw.controller=true`、`regs=1`。

## 4. 判断

- 36c875f 的根因成立：冷启动 `/` 的早重定向发生在 `store.init()` 之前，`myPub` 尚为空 → 有身份也先落 `#/install?mode=desktop`（standalone 下就是「这台电脑还没有身份 / 登录码接入」两卡片）；原 App.vue 纠偏只覆盖 `/identity` 与 `/add-device`，漏了 `/install`。
- 修复后（含 8b350db）：同一 profile、同一 dist、三次冷启（普通 ×1 + standalone ×2）都直达 `#/messages` 主壳，无登录码页，SW 亦生效。**旧红 → 新绿，独立复现成立。**
- 边界：本探针只验「有身份冷启动不要求重新接入」；「被移出设备 / 主动退出 / 清站点数据回入口」三条例外路径未在本轮覆盖（归 WB 的 G-A/G-I 与 Codex 回归）。

## 5. 残余观察（不影响 PASS，建议后续打磨）

- 新版 standalone 第 2 次冷启有一帧瞬态：`t=455ms` 时 `location.hash` 曾是 `#/add-device?role=new`，随后 `~2048ms` 回到 `#/messages`（最终正确）。同轮 455ms 时正文仍是「NoChat 正在打开…」、未渲染扫码页，用户大概率看不到闪屏；但路由层「先落扫码页再纠偏」在慢设备上可能闪一下登录页。
- 成因与 36c875f 同类：`store.init()` 完成前 `isStandaloneShell()` 为真 → 早重定向按「无身份 standalone」落 `/add-device?role=new`。
- 建议（P2，非阻塞）：init 前对 standalone 也先不落 `/add-device`，或纠偏用 `replace` 保证首帧即主壳；可给 `correctEntryAfterInit` 补一条「standalone 无身份也纠偏」的说明/单测。

## 6. 当前 HEAD 适用性

`git diff 8b350db..ed124e2 -- src/router.ts src/App.vue` 为空（0 diff）；该区间只动 `src/views/AddDeviceView.vue`(精简登录确认)、`src/views/InstallView.vue` 与测试/文档 → 本复核对 `ed124e2` 的入口逻辑等价成立；`ed124e2` 另外实测了无身份落地页（见 §3 末两行）。

## 7. G1 附带复核 @ed124e2（含 94c30dc 测试修正后）

干净快照 `_snap_head_ed124e2`（`git status` 空，`node_modules` junction）：
- `vue-tsc --noEmit` exit 0（0 字节输出）
- `vitest run --maxWorkers=2 --reporter=json` exit 0：**118 文件 / 305 suites / 794 tests，794 passed / 0 failed / 0 pending**（对照 @b60edb8 的 782 → +12，来自 36c875f/8b350db/94c30dc 的回归测试；WB 报的 `device-login-relay.test.ts` 红条在 94c30dc 已消）
- `vite build` exit 0：dist 153 文件、58 modules、precache 151 entries / 2628.77 KiB
- 汇总：`docs/_audit_g1_ed124e2_dsh/g1-ed124e2-summary.json`

## 8. 复跑命令（DSH 侧重跑）

```powershell
# 1) 快照（旧/新）
git -C F:/软件开发/NoChat worktree add --detach F:/AI智能体团队/程序员小T/_snap_xxx <sha>
New-Item -ItemType Junction -Path F:/AI智能体团队/程序员小T/_snap_xxx/node_modules -Target F:/软件开发/NoChat.worktrees/integration/node_modules
# 2) seed（dev 内建身份 + 确认 12 词）
cd F:/AI智能体团队/程序员小T/_snap_xxx; node node_modules/vite/bin/vite.js --port 5200 --strictPort --host 127.0.0.1
node _boot_identity_probe_dsh.mjs --mode seed --dev http://127.0.0.1:5200 --profile <prof> --out <out> --label <label> --cdp 9362
# 3) check（同 profile 对 dist 根地址冷启；加 --app 模拟已装 PWA）
node _boot_identity_probe_dsh.mjs --mode check --dir <snap>/dist --port 5200 --profile <prof> --out <out> --label <label>-app --cdp 9362 --wait 9000 --app
```

## 9. 限制与说明

- headless Edge + `--app` 独立窗口模拟已装 PWA（standalone=true、SW 生效），非 Windows 真实「安装应用」后的系统托盘/开始菜单启动；未测「隔天启动 / 系统重启」。
- seed 用 core API 建身份（等价真实建身份后的存储态），未走 UI 12 词抄写流程；`setRecoveryConfirmed(true)` 等价点完确认。
- 截图 1440×900 为探针视口；普通标签页与 standalone 首屏差异只影响入口页展示，不影响「有身份→主壳」的判定。
