# 交付 E1 · 三端全流程走查脚本清单（DSH · 2026-12-15 17:10）

- 任务：#465 E1（Codex）。**只写 docs / agent-brain，不改 src。**
- 背景：已有 104+ 测试文件（约 749 条，单测/契约/三端布局/i18n/PWA）+ W1 Edge headless+CDP 真实验收 + W4/W7–W9 逐帧 + DSH 审计矩阵；**缺「PC 品牌页 → 三端全路由全流程」一条完整 E2E**。本清单是 E2E-3END 的脚本设计基线（E2=WorkBuddy 落地执行）。
- 并行资产：WorkBuddy E2 脚本 `F:\AI智能体团队\程序员小T\_e2e_3end.mjs`（Edge headless+CDP，动态测试身份，输出 `_e2e_shots/` + 报告）。本清单步骤编号 S0–S28 与之一一对应（其 `pc-01-brand` 等命名按本文 §一 命名规范统一）。
- 基线：0.7.2（`dev=f87c68d`）；0.8.0 代码落地后同一脚本再跑 0.8.0 版本（新增路由见 W11）。

## 一、测试环境与命名规范

| 项 | 约定 |
|---|---|
| 三端 | `pc` 1440×900（桌面 UA）、`tab` 834×1112（iPad UA）、`m` 390×844（Android UA）；每次 nav 注入 UA + viewport |
| 身份 | **动态测试身份**：本地随机生成、仅测试 profile（IndexedDB 独立目录）；禁止使用真实/老板身份与生产 relay 账号 |
| 截图名 | `e2e-{end}-{NN}-{slug}.png`，end∈pc/tab/m，NN=步骤号，示例 `e2e-pc-01-brand.png`、`e2e-m-05-identity-create.png`；失败另存 `-fail.png` |
| 产物 | `report-e2e-3end.md`（每步：步号/端/路由/预期/实况/断言/截图/状态）+ `manifest.json` + `shots/` |
| 状态 | `PASS` / `FAIL`（异常断言）/ `BLOCKED`（需真机/外部条件，**必须附原因+现状证据**，不得算 PASS） |
| 通用断言 | ①URL hash 路由正确；②页面关键文案包含（expect 数组）；③`console.error` 与 `pageerror` 计数=0；④body 非空（len>阈值）；⑤截图落盘 |
| 基线路由 | `src/router.ts`（65 条：M 壳 + PC `/pc*` + 平板 `/tablet` + B/O 壳）；全路由 sweep 用 router.ts 自动提取 path |

## 二、流程步骤（S0–S28）

列=三端预期；「—」= 该端不适用（写明原因）。★=需真机/外部条件（预期 BLOCKED）。

### A. 首次访问 / 安装 / 接入（PC 起点）

| 步 | 页面·动作 | PC | 平板 | 手机 | 断言 | 截图 |
|---|---|---|---|---|---|---|
| S0 | 无身份访问 `/`（品牌页） | 品牌页 Hello/介绍：NoChat 名称、品牌主色 `#2F6FED`、开始/安装/已有身份 CTA；无登录态报错 | 同 PC（响应式） | 同 PC（手机版式） | hash=`/`；文案含 NoChat；`console.error`=0 | e2e-pc-01-brand / -tab-01 / -m-01 |
| S1 | `/install` 默认态 | 安装引导（四种场景/指引）可读可点 | 同 PC | 同 PC（移动版式） | 文案含「安装」+「NoChat」；返回可回 `/` | e2e-pc-02-install / -tab-02 / -m-02 |
| S2 | `/install?mode=desktop` | 桌面安装态：Windows/macOS 指引、平板/手机端对应变体 | 桌面变体 | 桌面变体 | 文案含「安装」「身份」「NoChat」；无空白 | e2e-pc-03-install-desktop … |
| S3 | `/add-device` 登录码/接入选择 | 显示登录码/扫码入口/输入身份码入口；不报错 | 同 PC | 同 PC | 文案含「登录」「扫码」「身份」「设备」 | e2e-pc-04-add-device … |
| S4 | 手机 `/identity/create`（动态身份） | —（PC 由 S5 接收身份码） | — | 建身份页可加载（`createIdentity` 由 e2e 前置脚本生成动态身份，页内验证可达） | 身份 pub 生成；页可渲染；无报错 | e2e-m-05-identity-create |
| S5 | PC `/identity/input` 输入身份码（手机端身份码） | 输入框可填、校验提示（空/格式错/网络错分型） | 同 PC | —（手机是身份源） | 空输入有校验；错码有错误文案；不崩 | e2e-pc-06-identity-input |
| S6★ | 双端设备批准 / SAS 核对 | 需第二台设备批准 + 可用 relay：`/devices` ↔ `/add-device` | 同 | 同 | **单 headless 无法模拟** → 期望 `BLOCKED`，附 `/devices` 现状文本证据 | e2e-devices-blocked.png |
| S7★ | 扫码接入（`/add-device` 扫码 → 手机扫码） | 需摄像头/真机扫码：PWA 扫码权限 | 同 | 同 | 期望 `BLOCKED`（无摄像头/真机），注明 | — |
| S8 | 有身份后主壳 `/messages`（三端） | PC 主壳（会话列表+内容区） | `/tablet` 平板壳 | 手机底栏 4 Tab（0.8.0 为 消息/通讯录/发现/我；0.7.2 为消息/圈子/通讯录/我） | 三端壳正确；底栏项符合版本口径（0.7.2 → 0.8.0 差异标注）；旧「圈子」Tab 在 0.8.0 后=0 | e2e-{pc,tab,m}-08-messages |

### B. 通讯录 / 好友 / 群

| 步 | 页面·动作 | PC | 平板 | 手机 | 断言 | 截图 |
|---|---|---|---|---|---|---|
| S9 | `/contacts` 通讯录 | PC 通讯录（`/pc/contacts`） | 平板通讯录 | 手机 `/contacts`，Tab 选中 | 列表/分组入口；`/contacts/groups` 可达 | e2e-…-09-contacts |
| S10 | 加好友入口 `/add-friend` → `/add-friend/no` | 显示我的身份码/搜索/扫码入口 | 同 | 同 | 路由 `/add-friend/no` 生效；三个入口可见 | e2e-…-10-add-friend |
| S11 | `/add-friend/scan` 扫码页 | 摄像头能力不可用 → 显示降级提示，不崩 | 同 | 同 | 无摄像头环境：错误提示（非白屏）；**扫码成功路径 BLOCKED** | e2e-…-11-scan |
| S12 | `/requests` 好友请求 | 请求列表/空态 | 同 | 同 | 空态文案；无假数据 | e2e-…-12-requests |
| S13 | 群聊主路径：`/group/new` 建群 → `/group/:gid` | 建群→群聊（消息、成员数、输入框） | 同 | 同 | 建群成功跳 `/group/:gid`；群内消息可发（测试身份自聊/本地事件） | e2e-…-13-group |
| S14 | 群管理：`/group/:gid/info`、`/members`、`/notice`、`/manage` | 管理入口存在；非群主/管理员看不到管理入口（W3/R3） | 同 | 同 | 仅 `roles.isOwner` 显管理入口；管理页字段（群名/昵称/公告）可开；**非群主越权被拦截** | e2e-…-14-group-manage |
| S15 | 群二维码/邀请/转移/解散（可达性与守卫） | `/group/:gid/qr`、`/invite` 渲染；`transfer`/`dismiss` 对非群主拒绝 | 同 | 同 | 高危操作需确认/仅群主；拒绝后不产生副作用 | e2e-…-15-group-guard |

### C. 社交（朋友圈 / 视频号 / 搜索）

| 步 | 页面·动作 | PC | 平板 | 手机 | 断言 | 截图 |
|---|---|---|---|---|---|---|
| S16 | 朋友圈 `/circle`（+ `/circle/post`、`/circle/:postId`） | PC 朋友圈（`/pc/circle`） | 平板 | 手机 `/circle` | 发布入口、列表可渲染；`/circle/post` 可达；空态正确 | e2e-…-16-circle |
| S17 | 视频号 feed `/v` | 三端 feed（0.7.2 两 Tab；0.8.0 三 Tab 关注/朋友/推荐） | 同 | 同 | Tab 数符合版本；右栏互动项（赞/评/藏/转）；空数据不崩 | e2e-…-17-video-feed |
| S18 | 视频号作者 `/v/:pub` 与访客 `/v/:pub/:q` | 作者页/访客页（游客只读，无写按钮） | 同 | 同 | 访客页无写按钮；作者页可打开 | e2e-…-18-video-author |
| S19 | 搜索 `/search`（`?q=&tab=video`） | 搜索输入 → 结果；`tab=video` 分类 | 同 | 同 | 空查询、无结果、分类切换三态；无 `v-html` 拼接 caption | e2e-…-19-search |

### D. 设置 / 隐私 / 账号安全 / 清数据 / 退出

| 步 | 页面·动作 | PC | 平板 | 手机 | 断言 | 截图 |
|---|---|---|---|---|---|---|
| S20 | 设置 `/settings`（+ 子页 language/appearance/font/network/nc/about） | PC 设置（`/pc/settings`） | 平板 | 手机 | 子页逐条可开且可返回；网络/中继只读展示 | e2e-…-20-settings |
| S21 | 隐私 `/privacy` | 六开关（谁能找到我/消息）渲染、可切换、持久 | 同 | 同 | 切换后 reload 仍保持；无「假开关」（不可用项须置灰/说明） | e2e-…-21-privacy |
| S22 | 账号安全 `/account/security` | 安全项列表（恢复/设备/清数据入口等） | 同 | 同 | 入口可达；无错误 | e2e-…-22-security |
| S23 | 设备 `/devices` | 本机身份/设备信息、批准入口（无第二设备→显示等待态） | 同 | 同 | 无第二设备时显示等待/提示，不空白 | e2e-…-23-devices |
| S24 | 清数据 `/settings/clear-data` | 危险页有二次确认；取消后数据保留 | 同 | 同 | **只验证弹确认与取消**（执行清空放 S25 专用 profile） | e2e-…-24-clear-confirm |
| S25 | 清数据确认后 | 清空本地身份/数据 → 回品牌页（或落地页） | 同 | 同 | hash 回 `/`；刷新后无身份残留（独立 profile 内可测） | e2e-…-25-clear-done |
| S26 | 退出（设置内登出/移除身份） | 回 `/` 品牌页；身份不在内存（本地数据按产品口径保留/清除） | 同 | 同 | 回品牌页；无残留登录态 | e2e-…-26-logout |

### E. 全路由 sweep / 守卫 / 稳定性

| 步 | 内容 | 断言 | 截图/证据 |
|---|---|---|---|
| S27 | **全路由 sweep**：从 `src/router.ts` 提取全部 `path:`，参数用样本占位（`:convId`→`test`、`:pub`→测试身份、`:q`→`test`、`:gid`→测试群、`:postId`→样本），跳过 `/:pathMatch`；每路由 `hash` 应等于目标 path（或明确 redirect 目标） | 无白屏（len>阈值）、无 pageerror、status 非 FAIL；重定向路由记录实际 hash 且断言为重定向目标 | `sweep` 表 + 失败截图 |
| S28 | **无身份守卫**：清空身份后直接访问 `/messages`、`/contacts`、`/me`、`/settings`、`/v`、`/group/new` | 应跳落地/品牌页（`landingRoute`），不显示内容、不报错 | e2e-m-28-guard.png |
| S29 | **稳定性基线**：全程统计 `pageerror`/`console.error`、网络失败请求（非本机资源）、是否有外部第三方域名请求 | pageerror=0；console.error=0；第三方请求=0；本机 API 4xx 仅记录 | 报告统计段 |
| S30 | 0.8.0 追加：新四 Tab 与 `/discover`、`/v/publish`、`/v/messages`、`/v/following`、`/v/topic/:tag`、`/search?tab=video` 的 sweep 项（W11） | 路由可达、页面非空、无报错；与 D6/D8 矩阵 S2/S3 对应 | 与 0.8.0 验收同批 |

## 三、需要真机 / 外部条件的项（**标注 BLOCKED，不算 FAIL**）

| 项 | 原因 | 替代验证（可做） |
|---|---|---|
| 双端设备批准 + SAS 核对（S6） | 需第二台真实设备 + 可用 relay；单 headless 单 profile 无法双端在线 | `/devices`、`/add-device` 渲染与等待态；单测 `handoff-sas`（含 known-flaky G03）；W1 的 14 张真实验收截图 |
| 扫码（S7/S11 成功路径） | 无摄像头/真机 | 降级提示可测；单测扫码解析（若有） |
| 真机推送/通知、后台常驻 | 需真机 | 无 |
| 语音/视频通话（CALL-28 等）、中继通话 | 需第二设备 + relay + 权限 | 路由可达 + 权限拒绝提示 |
| APK 安装/升级（DIST-24 签名证书） | 待签名证书 | 文档/清单 |
| 真机 14 条（D5 验收表） | 真机 | 单独表跟踪 |
| 9 语言补齐 | P1 | zh-CN/en 抽查 |
| 多端真实同步（RELAY-18 等） | 需多设备 | 单机两 profile 可选尝试，不计入 PASS |

## 四、脚本固化与运行（供 Codex 落 `scripts/e2e` / `tests/qa`）

1. **MVP（已有）**：`node F:\AI智能体团队\程序员小T\_e2e_3end.mjs --base http://127.0.0.1:5199 --out F:\AI智能体团队\程序员小T\_e2e_shots`（Edge headless+CDP；动态身份；步骤/断言/截图/报告全自动）。
2. **固化**：把脚本放入 repo `scripts/e2e/3end.mjs`（+ `package.json` 脚本 `test:e2e`），参数 `--base`、`--out`，退出码：FAIL>0 → 1、仅 BLOCKED → 0（但报告标注）；CI/发布前手工跑（不挂 watch）。
3. **发布门禁**：0.8.0 起门禁表新增 `R6 三端全流程 E2E`：脚本跑出报告且 FAIL=0（BLOCKED 逐条有原因），与 D6/D8 矩阵、W10 视觉对账并行。
4. **判定**：新增 `FAIL` → 阻断发布；原 `BLOCKED` 项如具备条件（真机/R2 relay）→ 必须转 PASS 才可勾掉。
5. **稳定性**：每步 `wait` ≥1.1s（慢页 2.6s）；页面 `hash` 断言用 `#/xxx`；页面数据用动态测试身份；不得依赖生产 relay 写操作（只读/本地事件）。

## 五、与现有门禁的关系

- 本清单 = **流程级**（跨页面/三端/状态机）；D6/D8 = **功能+安全断言级**（单测/契约）；W10 = **视觉逐帧级**。三层互补，不得互相替代。
- 发布前必须三层都绿：C-TSC / C-TEST-T / C-TEST-F / C-BUILD / C-WSS / verify_v2 0 FAIL / E2E FAIL=0 / 双源核验。
- 第一版（0.7.2 基线）先跑通主路径，不要求真机项；0.8.0 代码落地后同脚本重跑并追加 S30。
