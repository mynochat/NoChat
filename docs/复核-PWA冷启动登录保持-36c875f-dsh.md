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

## 10. P2 瞬态修复复核（`1419093`，Codex #986 后新 HEAD）

Codex 按 §5 建议修（`1419093`：db 层同步身份提示 `localStorage['nochat:has-identity']`，`saveIdentity/getIdentity` 校验通过后置 1、`clearAll` 清 0；`router.landingRoute()` 在 `store.myPub` 未就绪时回退读该提示 → 首跳即 `/messages`，提示过期仍由 `correctEntryAfterInit` 兜底）。

复核方法同 §2（`seed` 用 1419093 的 dev + `prof-1419093`，`check` 用 1419093 的 dist 同一 profile；采样 150ms，含 `--app` standalone ×2、普通标签页 ×2）：

| 标签 | 启动 | 采样轨迹（hash，elapsed） | 终态 | add-device 瞬态 | 判定 |
|---|---|---|---|---|---|
| `1419093-app1` | standalone #1 | `#/messages`(179ms) → 主壳正文(840ms) | `#/messages` 主壳 | 无 | **PASS** |
| `1419093-app2` | standalone #2 | `""`(163ms) → `#/messages`(443ms) → 主壳正文(1140ms) | `#/messages` 主壳 | 无 | **PASS** |
| `1419093-tab` | 标签页（此轮 `standalone=true`，浏览器窗口状态异常，不作判据） | `#/messages`(194ms) | `#/messages` 主壳 | 无 | PASS（旁证） |
| `1419093-tab2` | 标签页复跑 | `#/messages`(326ms) → 主壳正文(960ms)，`standalone=false` | `#/messages` 主壳 | 无 | **PASS** |

- 4 个 JSON 采样里 `add-device` 出现次数均为 **0**；SW controller=true / regs=1；`pass=true`。
- 结论：`1419093` 已消除 §5 的「先落 `#/add-device?role=new` 再纠回」瞬态；有身份冷启首跳即 `/messages`。**P2 关闭（复核 PASS）。**
- 证据：`docs/_audit_pwa_login_keep_dsh/cold-1419093-*.json|png`、`seed-1419093.json`。

### 10.1 G1 红 → 绿（1419093 → e7872b0）

- `1419093` G1：vue-tsc 0 / build 0 / **vitest 797 = 794 pass / 3 fail**。3 红全在 `src/tests/group-role.test.ts`（L56/85/111 `expect(localStorageSetItem).not.toHaveBeenCalled()` 被 `nochat:has-identity` 写入打中；该文件 L20-22 的全局假 localStorage 把任何 setItem 记为「群角色写了 localStorage」）→ 确定性红（单跑 `group-role.test.ts` 3 failed / 1 passed，1.62s），根因=测试断言过宽，非群角色逻辑回归。
- Codex `e7872b0` 按方案 A 修（过滤 `c[0] !== 'nochat:has-identity'` 后再断言为空）。
- 后续 HEAD `7bee260`（含 e7872b0 + 安装页文案删除 + 评论 toast 文案修复）G1 复核结果见 §11。

## 11. G1 复核 @`7bee260`（1419093 红 → 修复后绿）

干净快照 `_snap_head_7bee260`（`7bee260` = `e7872b0` 测试修正 + `787b608`/`0c2cf11` 安装页文案 + `7bee260` 评论文案；`git status` 空）：
- `vite build` exit 0（dist 153 文件）
- `vue-tsc --noEmit` exit 0（0 字节输出）
- `vitest run --maxWorkers=2 --reporter=json` exit 0：**119 文件 / 307 suites / 797 tests 全过（797 passed / 0 failed / 0 pending）** → §10.1 的 3 条 group-role 红全消，G1 绿。
- 入口等价：`1419093..f374951` 的 `src/router.ts`、`src/App.vue`、`src/core/db.ts`、`src/stores/app.ts` 0 diff（只动 `InstallView.vue`/`MessagesView.vue` 文案）→ §10 冷启结论对最新 HEAD 适用。
- 汇总：`docs/_audit_g1_1419093_dsh/g1-1419093-summary.json`（红）、`docs/_audit_g1_7bee260_dsh/g1-7bee260-summary.json`（绿）。
