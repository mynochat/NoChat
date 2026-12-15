# 三端全流程走查脚本清单（E2E-3END · E1 · DSH 2026-12-15 17:22）

- 目的：补上「从 PC 品牌/安装页开始，贯通 PC·平板·手机三端全路由全流程」的端到端走查。**E2 执行脚本由 WorkBuddy 写并跑**（`F:/AI智能体团队/程序员小T/_e2e_3end.mjs`，已有 pc-brand / pc-install / pc-install-desktop / pc-add-device / m-identity-entry / m-create-identity / m-messages / phone sweep / tablet / pc 等步）；本文件是**步骤与断言的权威定义**，E2 按此补齐并出 `report-e2e.md`。
- 基线：可先在 0.7.2 线上（dev=f87c68d / gh-dist=1fd978f）跑；0.8.0 落地后同清单回归。标 **(0.8.0)** 的步骤/文案为 0.8.0 新增，0.7.2 跑时记 `N/A-0.8.0`（不算 FAIL）。
- 截图命名：`e2e-<end>-<nn>-<slug>.png`（end ∈ `pc` / `t`（平板）/ `m`（手机）），存 `F:/AI智能体团队/程序员小T/_e2e_shots/`；异常加 `-fail`，BLOCKED 加 `-blocked`。与 W10 帧命名（`v2-*`）分开，互不覆盖。
- 身份：**只用一次性动态测试身份**（临时 profile）；不碰真实身份。清数据/退出类步骤前先确认是测试身份。

## 0. 环境与状态矩阵

| 项 | pc | t（平板） | m（手机） |
| --- | --- | --- | --- |
| 视口 | 1440×900 | 834×1112 | 390×844 |
| UA | 桌面 Chrome/Edge | iPad（含 `iPad`/`Tablet`） | iPhone/Android（含 `Mobile`） |
| 无身份首启 | `/` → `/install`（标签页未装=安装引导 A 态；已装/`?login=1`=接入页 B 态） | `/` → `/add-device`（接入方式选择，不画安装） | 浏览器标签页 `/` → `/install`；独立窗口（standalone）`/` → `/identity` |
| 有身份落点 | `/messages`（PC 三栏壳）；`/pc` 旧入口仍可达 | `/messages`（平板壳）；`/tablet` 仍可达 | `/messages`（手机壳） |

- 每步记录：`{id, end, route, hash, expectText[], consoleErrors, pageErrors, shot, status: PASS|FAIL|BLOCKED}`。
- 判定：`PASS` = hash 正确 + 根容器文本非空 + 关键文案命中 + console/page error 0 + 无白屏；`FAIL` = 上述任一不满足；`BLOCKED` = 依赖真机/外部条件（见 §4），**不记 FAIL**。

## 1. 步骤清单

### S0 首启 / 安装 / 接入（无身份）

| ID | 路由 / 动作 | PC 预期 | 平板预期 | 手机预期 | 断言要点 | 截图 | 依赖 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E01 | `/`（新 profile，PC 标签页） | 落 `/install`：品牌 NoChat + 「安装到这台电脑」引导（A 态）+ 「直接接入」入口 | — | — | hash=`#/install`；文本 安装/NoChat | e2e-pc-01-install.png | 自动 |
| E02 | `/install?login=1`（PC） | 接入页（B 态）：「这台电脑还没有身份」+ 登录码/扫码入口 + 去手机建身份 | — | — | 文本含 登录码/扫码/接入 | e2e-pc-02-install-login.png | 自动 |
| E03 | `/`（新 profile，iPad UA） | — | 落 `/add-device` 接入方式选择 | — | hash=`#/add-device` | e2e-t-01-add-device.png | 自动 |
| E04 | `/`（新 profile，手机 UA，非 standalone） | — | — | 落 `/install` 手机安装引导（Android 一键/步骤；iOS 加到主屏幕；内置浏览器换浏览器说明） | hash=`#/install`；按 UA 分支文案 | e2e-m-01-install.png | 自动；in-app 浏览器分支=真机（P1） |
| E05 | `/identity`（无身份手机，或 standalone 落点） | — | — | 身份入口：创建身份 / 恢复身份 / 输入身份码 | 三入口可见 | e2e-m-02-identity.png | 自动 |

### S1 建身份 / 登录码 / 双端接入（双端）

| ID | 路由 / 动作 | 三端预期 | 断言要点 | 截图 | 依赖 |
| --- | --- | --- | --- | --- | --- |
| E06 | 手机 `/identity` → 创建：`/identity/create` → 生成 → 12 词短语 → 确认 → 完成 | 落 `/messages`；底部四 Tab（0.7.2=消息/通讯录/圈子/我；**(0.8.0)**=消息/通讯录/发现/我） | 创建成功（身份写入）；hash=`#/messages`；**12 词截图必须脱敏**（打码/不落盘原图） | e2e-m-03-create.png、e2e-m-04-phrase-masked.png、e2e-m-05-messages.png | 自动（可用 `core/identity.createIdentity` 动态建，WorkBuddy 现做法）；手动流程=真机 P1 |
| E07 | PC `/add-device`（或 `/install` 接入 → 登录码） | 显示登录码（二维码+短码）+「用已登录的手机扫一扫/输入登录码」+ 等待态；角色 `init→scan→…` | 出现 二维码/登录码/等待；状态机进 `scan` 或 `approve` | e2e-pc-03-login-code.png | 自动 |
| E08 | 手机 `/add-device`：扫一扫（或输码）→ 待批准（显示设备信息/SAS 短码）→ 批准 | 手机进 `approve`，PC 进等待→完成；SAS 短码两端一致 | 出现 批准/确认/短码；批准后手机 `done` | e2e-m-06-approve.png、e2e-m-07-approved.png | 自动=输码路径（同浏览器两页）；**相机扫码=BLOCKED 真机**；SAS 双端比对可同 headless 双页 |
| E09 | PC 等批准 | 批准后 PC 落 `/messages`（三栏壳）+ 可看到自己会话壳 | hash=`#/messages`；PC 三栏布局；无 console error | e2e-pc-04-messages.png | 自动 |
| E10 | 负向：手机**拒绝** / 码**过期** / 输错码 | PC 显示 已拒绝/已过期/错误 并可重试；不白屏、不误登录 | 出现对应错误文案；不产生身份 | e2e-pc-05-denied.png、e2e-pc-05-expired.png | 自动（需脚本模拟拒绝/过期；否则 BLOCKED-P1） |

### S2 主壳与全路由（有身份）

| ID | 路由 | 三端预期 | 断言要点 | 截图 | 依赖 |
| --- | --- | --- | --- | --- | --- |
| E11 | `/messages` | 手机主壳：底部四 Tab、搜索、右上「+」（加好友/建群/扫码）；空态/示例会话 | 四 Tab 文案与顺序；**旧「圈子」Tab 在 0.8.0 不得出现** | e2e-m-05-messages.png（同 E06） | 自动 |
| E12 | `/messages`（iPad UA）+ `/tablet` | 平板两栏壳；`/tablet` 旧书签可达 | 布局类切换（壳 class/容器）；hash 可访问 | e2e-t-02-messages.png、e2e-t-03-tablet.png | 自动 |
| E13 | `/messages`（PC）+ `/pc` | PC 三栏；`/pc` 旧入口可达 | 三栏容器存在；无白屏 | e2e-pc-04-messages.png、e2e-pc-05-pc.png | 自动 |
| E14 | `/contacts`、`/contacts/groups`、`/contacts/:pub`、`/mutual/:pubkey`、`/introduce/:pubkey`、`/intro/:id`、`/hello/:pubkey` | 通讯录空态/有数据；群列表；好友资料；共同好友；介绍；招呼 | 每路由有根文案、无 error；空态正确 | e2e-m-08-contacts.png、e2e-m-09-groups.png | 自动（有数据态需第二身份） |
| E15 | `/add-friend*`（含 `/add-friend/no`、`/add-friend/scan`） | 加好友入口：扫一扫 / 输入 NC 号；`/add-friend` 重定向正确 | 出现 扫码/NC 号入口；禁词扫描：无 `NoChat ID` / `Recovery Code` / `Moments` / `NC Number`（`NC 号` 为允许的展示名） | e2e-m-10-add-friend.png | 自动 |
| E16 | `/add-friend/scan` | 相机权限：允许→取景；拒绝→提示可去设置/相册兜底 | 拒绝态文案正确、不崩 | e2e-m-11-scan-denied.png | 自动=拒绝态（headless 无相机）；允许态=BLOCKED 真机 |
| E17 | `/requests` → 接受 → `/chat/:convId` → 发消息 → `/chat/:convId/detail` | 请求列表；接受后成好友；聊天可发/收（本机回显）；详情页（免打扰/置顶置灰） | 会话创建；消息上屏；详情页「暂未开放」置灰（0.7.2 起） | e2e-m-12-requests.png、e2e-m-13-chat.png、e2e-m-14-chat-detail.png | 自动=单身份本机回显；双端收发=BLOCKED 真机/第二身份 |
| E18 | `/group/new` → `/group/:gid` → `info/members/manage/notice/notice/edit/name/nickname/invite/qr/transfer/dismiss/leave` | 三视角：群主（管理入口可见） / 管理员（管理可见、踢人受限） / 成员（无管理入口）；负向：成员直开 `/group/:gid/manage` 被挡 | 管理入口按角色显示/隐藏；编辑页失败区分权限；群公告/群名/昵称按角色 | e2e-m-15-group-create.png、e2e-m-16-group.png、e2e-m-17-group-info.png、e2e-m-18-group-manage.png、e2e-m-19-notice.png | 自动=创建/群主视角；管理员/成员视角=BLOCKED（需第二身份）P1 |
| E19 | `/circle`、`/circle/post`、`/circle/:postId` | 朋友圈列表/发布/详情；返回目标 `/discover`（**(0.8.0)**）或 `/messages`（0.7.2） | 页面可开、无 error；发布可提交（本机） | e2e-m-20-circle.png、e2e-m-21-circle-post.png | 自动 |
| E20 | `/v`（feed）、`/v/:pub`、`/v/:pub/:q`、`/v/publish`、`/v/messages`、`/v/topic/:tag`、`/v/following`、`/search?tab=video` | 0.7.2：`/v` 两 Tab（最新/最热）+ 作者/访客页可开；**(0.8.0)**：三 Tab（关注/朋友/推荐）+ 收藏、发布页、互动消息、话题、关注列表、搜索视频分类 | 0.7.2 只断言 `/v`、`/v/:pub`、`/v/:pub/:q`；标 (0.8.0) 的记 `N/A-0.8.0`；0.8.0 后按 W10 帧对账 | e2e-m-22-video-feed.png、e2e-m-23-video-author.png、e2e-m-24-video-guest.png（0.8.0 再加 v2 帧） | 自动 |
| E21 | `/meet/setup` → `/meet` → `/meet/hellos` → `/meet/chat/:id` → `/meet/u/:tempPub`（**(0.8.0)** `/discover` 行 3 进遇见） | 遇见设置/广场/招呼/聊天/名片；定位拒绝态有提示 | 拒绝定位不崩、有提示；广场空态/有内容 | e2e-m-25-meet.png | 自动（拒绝态）；定位允许/同城内容=BLOCKED 真机 P1 |
| E22 | `/search`（+ 0.8.0 `tab=video`） | 空态 → 输入 → 结果；分类 Tab | 输入有结果/无结果空态；无 error | e2e-m-26-search.png | 自动 |
| E23 | `/me`、`/me/qr`、`/me/phrase`、`/me/profile`、`/profile/edit`、`/devices`、`/about`、`/invite` | 我页（头像/昵称/二维码/短语/资料）；设备管理；关于；邀请 | 各页可开、关键文案、无 error | e2e-m-27-me.png、e2e-m-28-me-qr.png、e2e-pc-06-devices.png | 自动 |
| E24 | `/settings`、`/settings/language`（切 en→切回 zh-CN）、`/settings/nc`、`/settings/appearance`、`/settings/font`、`/settings/network`、`/about` | 设置各页可开；语言切换后主壳/底栏文案变化且可切回 | 切 en 后底栏/标题为英文；切回正常；无漏翻导致的空白 | e2e-m-29-settings.png、e2e-m-30-settings-en.png | 自动 |
| E25 | `/privacy`、`/account/security`、`/settings/clear-data`（确认 → 清空）、退出 | 隐私页；账号安全（改密/备份等）；清数据二次确认 → 清空后落 `/install`/`/identity`（无身份落点）；退出后同样 | 清数据前二次确认；清空后 hash 落无身份落点；不残留旧身份 UI | e2e-m-31-privacy.png、e2e-m-32-security.png、e2e-m-33-clear-data.png、e2e-pc-07-after-clear.png | 自动（**用测试身份**；放最后执行） |
| E26 | 兼容重定向：`/claim`、`/pair`、`/grant`、未知路由 `#/zzz` | `/claim`→`/add-device`；`/pair`、`/grant`→`/devices`；未知→landingRoute | 重定向目标 hash 正确 | e2e-pc-08-redirects.png | 自动 |

## 2. 断言口径（每条都查）
1. `hash`（非 hash 路由则 URL）与预期一致；重定向类断言最终 hash。
2. 根容器文本长度 > 阈值（如 8 字符）且关键文案命中（`expectText[]`）。
3. `console.error` / `pageerror` 计数 = 0（白名单：已知无害项先登记）。
4. 无 404/失败请求（非自选 relay 站失败单列，不算 UI FAIL）。
5. 截图非空、非全白（像素/尺寸校验）；手机端底部 Tab 未被遮挡。
6. 禁词扫描：全站不得出现 `NoChat ID`、`Recovery Code`、`Moments`、`NC Number`；`NC 号` 为允许的展示名。
7. 无身份访问受限页（`/messages`、`/contacts`、`/me`、`/settings`）→ 被送回 `/install`（PC/手机标签页）或 `/identity`（standalone 手机）/`/add-device`（平板），**不得白屏或停在受限页**。
8. 刷新保持：每端任选 2 页（`/messages`、`/v`）刷新后仍在本页且数据在。

## 3. 与 E2 现有脚本的映射与缺口（WorkBuddy `_e2e_3end.mjs` 已覆盖 → 需补）
- 已覆盖：E01（pc-brand/install）、E02（install-desktop 部分）、E03（adda-device 部分）、E06（动态建身份）、E07（add-device 页）、E11/E12/E13（三端壳）、E14–E26 的静态扫路由（sweep）。
- **建议补**：E05/E06 的「12 词脱敏截图」、E08 双页批准 + SAS 比对、E10 负向（拒绝/过期）、E16 相机拒绝态、E18 群主视角（及管理员/成员 BLOCKED 记录）、E24 语言切换（en→zh）、E25 清数据（放最后）、E26 重定向断言、§2 第 7/8 条（无身份拦截 + 刷新保持）、禁词扫描与截图非白校验。
- 输出：`_e2e_shots/report-e2e.md`：汇总 PASS/FAIL/BLOCKED + 明细表（id/端/路由/断言/结果/截图/errs）+ FAIL 归口（core / UI / 文案 / 环境）+ 覆盖矩阵（步骤 × 三端）+ 缺口清单（§4）。

## 4. 需真机/外部条件（记 BLOCKED，不算 FAIL）
相机扫码与相册、麦克风/摄像头通话（`/call/:convId`）、系统级来电（安卓 APK）、定位允许态与同城遇见、**第二台真机**双端收发/批准、TURN/复杂 NAT、PWA 安装提示（无 prompt 时走步骤引导）、iOS 12/13 旧机、推送/离线通知、真实 relay 站可达性。

## 5. 执行顺序与耗时建议
1. S0（E01–E05）+ S1（E06–E09）：约 3–4 分钟（headless）。
2. S2 主路径（E11–E14、E17、E19–E23）：约 6–8 分钟。
3. S2 其余（E15、E16 拒绝态、E24、E26）+ E25 清数据收尾：约 3 分钟。
4. 负向（E10）+ 覆盖矩阵 + 报告：约 2 分钟。
- P0 主路径（必跑）：E01/E04/E05/E06/E07/E08/E11/E13/E14/E17/E25。P1：其余。

## 6. 与发布门禁的衔接
- 0.8.0 发布前：本清单 P0 全 PASS + 0 FAIL（BLOCKED 逐条归口）+ W10 verify_v2 0 FAIL + D6/D8 基线 P0 全过。
- FAIL 归口：core 逻辑→Codex；UI/文案→Codex（0.8.0 期间）；脚本/环境→WorkBuddy；清单/判定口径→DSH。
