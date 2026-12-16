# 复核：全站精简「第一批①②」渲染态抽样（PC 21 路由 + 手机 9 路由 + 直连 ⓘ）

- 复核人：DSH（独立抽样；对照 WB #950《全站精简对照清单 + ⓘ 详情规格》验收断言）
- 时间：2026-12-16 19:20–20:10
- 基线：`a7b84b7`（19:11，含 `f374951` 消息列表精简、`23b8451` 聊天页/聊天详情/翻译设置、`787b608`/`0c2cf11` 安装页划线删除、`7bee260` 评论文案；⑤我的/⑥设置/群/通话/圈子 尚未改完）
- 方法：干净快照 `_snap_slim_a7b84b7` → `vite build`；dev 内 `createIdentity()+setRecoveryConfirmed(true)` 建已登录身份落 profile → 同 profile 对 dist 同源 5200 抽样；探针 `程序员小T/_slim_sample_dsh.mjs`
- 证据：`docs/_audit_slim_sample_a7b84b7_dsh/`（3 JSON + 14 截图；全量 21+9+1 路由 JSON/截图在 `程序员小T/_slim_a7b84b7/`）

## 1. 采样口径（渲染态，非源码扫描）

- PC 1440×900：`/messages`、`/chat/self`、`/chat/self/detail`、`/contacts`、`/me`、`/settings`、`/settings/font`、`/settings/network`、`/settings/language`、`/settings/appearance`、`/about`、`/devices`、`/settings/clear-data`、`/privacy`、`/account/security`、`/add-friend`、`/add-friend/no`、`/add-friend/scan`、`/circle`、`/me/qr`、`/me/phrase`
- 手机 390×844：`/messages`、`/chat/self`、`/chat/self/detail`、`/contacts`、`/me`、`/settings`、`/add-friend/no`、`/circle`、`/me/phrase`
- 直连 sheet：`/chat/self` 点「直连传文件」→ 打开 sheet → 点开其中 `NcInfoTip` → 读面板 → Esc
- 每路由采集：正文 innerText、`.nc-infotip` 数、`.nc-honest` 数、**own-text >50 字块**（长文案）、技术词正则（1020/1021/事件号/路由/函数/接口/字段/常量/回调/JSON/API/CSS/WebRTC/localStorage/KV/事件）、宣言词正则（去中心化/永不封号/不依赖手机号/没有陌生人/无账号/无服务器/永久免费）
- 每个路由等正文稳定（连续两次读数相同）再采；截图存 `*-<route>.png`；ⓘ 额外存 `-tip.png`

## 2. 断言核对（对照 #950 验收断言）

| # | 断言 | 本轮结果 |
|---|---|---|
| 1 | 首屏无 `.nc-honest` / 长段说明 / 宣言 / 多步引导 | **部分 PASS，有 2 处残留**：① 消息列表、聊天页、聊天详情、翻译设置（已改批次）首屏无长说明、无多步引导；② `nav.tagline`「去中心化通讯，由使用者共同维护」仍出现在聊天页（`ChatAside.vue:156`，PC+手机均见）；③ 未改造页仍有：`/devices` `.nc-honest`×2 + 67 字长句、`/settings/network` `.nc-honest`×1、`/me/phrase` `.nc-honest`×1、`/settings/clear-data` 长句（属 ⑤⑥ 批次，待改） |
| 2 | 每页 `.nc-infotip` ≤1 | **PASS**：21 PC + 9 手机路由 `tips=0`（默认态无 ⓘ）；直连 sheet 内 `tips=1`（全站唯一 ⓘ 在 sheet 里）→ 无 >1 |
| 3 | 点开正文 ≤3 行、≤80 字、Esc/遮罩可关 | **PASS（直连 ⓘ）**：面板=「直连传文件／同一 WiFi 下设备直连传输，不经过服务器；需先在「我 → 设备」配对另一台设备／知道了」；正文约 40 字 ≤80、≤3 行；**Esc 关闭 panels=0**（Esc 已关，未再测遮罩） |
| 4 | 必保 7 类逐条打勾 | 渲染抽到 4 类：12 词安全（`/me/phrase`「身份码丢失后无法找回…不要截图或发给任何人」在）、清数据不可恢复（`/settings/clear-data` 两段在）、删除/退出（`/chat/self/detail`「清空聊天记录／删除并退出」在）、相机限制（`/add-friend/scan`「扫一扫只支持手机端…」在）；校验错误 / 二维码过期 / 通话状态 / 翻译出境同意 属弹窗/交互态，本轮未打开 → 以 WB 扫描 G=0 为准 |
| 5 | 文案扫描无技术实现词 | **PASS**：21 PC + 9 手机 + 直连 sheet 的 `techHits` 全为 `[]`（0 命中）；「1020 评论事件」已随 `7bee260` 清掉 |

## 3. 已改批次逐页（关键文本）

- **消息列表**（PC/手机）：「暂无消息」+「添加第一位好友」；旧宣言「NoChat 里没有陌生人…」、建群/遇见/设备三按钮、安装提示均不再出现（截图 `pc-a7b84b7-messages.png`、`m2-a7b84b7-messages.png`）→ **PASS**
- **聊天页**（发给自己，空态）：「发给自己 直连传文件 还没有消息」；无「去加好友」次按钮、无长说明（`pc-a7b84b7-chat-self.png`）→ **PASS**（宣言残留见 F2）
- **聊天详情**：「聊天详情 发给自己 › 语音通话 › 视频通话 › 消息免打扰 暂未开放 置顶聊天 暂未开放 查找聊天记录 › 清空聊天记录 › 删除并退出」→ 无长说明 **PASS**
- **翻译设置**（`/settings`）：「消息翻译 翻译目标语言 zh-CN 身份码 / NC号 / 系统通知始终不翻译。」→ 短句 **PASS**
- **直连传文件 sheet**：点开 ⓘ 正常；面板 1 个；Esc 关（截图 `direct-a7b84b7-chat-self-tip.png`）→ **PASS**

## 4. 发现（交 Codex 定级）

- **F1（P2 · i18n）**：`src/views/ChatView.vue:716` `<NcInfoTip title="直连传文件" body="同一 WiFi 下设备直连传输，不经过服务器；需先在「我 → 设备」配对另一台设备" />` 为**硬编码中文**，未走 i18n（WB 规格要求 `tip.<page>.title/body`，flat i18n 10 locales）→ 切到 English/繁體/日本語 等仍显示中文。建议补 `tip.chat.direct.title/body` 到 10 个 locale。
- **F2（P2 · 宣言残留）**：`nav.tagline`「去中心化通讯，由使用者共同维护」仍渲染在聊天页右栏底部（`src/components/ChatAside.vue:156`），PC+手机聊天页首屏可见；#950 E 清单点名 `nav.tagline` → 建议删除或改非宣言短句。
- **F3（P3 · 待办，非缺陷）**：未改造页残留 `.nc-honest`/长句/宣言：`/devices`（honest×2 + 67 字「NoChat 无服务器，「移出」仅使…」）、`/settings/network`（honest×1）、`/me/phrase`（honest×1）、`/settings/clear-data`（长句 2 段）、`/privacy`（「关掉「发送已读回执」，对方就看不到你有没有读。」）。等 ⑤⑥ 批次改完我再抽。
- **F4（P3 · 可选文案）**：`/add-friend/scan` PC 文案「电脑和平板为**消费端**，不能打开摄像头扫码」——「消费端」略术语，建议「电脑和平板不能扫码，请在手机上操作」。`/me` 与 `/about` 显示 `v0.7.2` 属当前 `package.json.version`（0.8.0 未 bump），非缺陷。

## 5. 限制

- 本轮只抽**已登录、空数据**（无好友/无群/无动态）默认态；未抽无身份/登录/恢复路径（`/install`、`/add-device`、`/identity/*`、`/recovery`），安装页划线删除以 `787b608`/`0c2cf11` 单测 + WB 3end 断言为准。
- 弹窗/确认态/错误态（校验错误、二维码过期、清数据确认、通话中状态、翻译出境同意）未打开抽样 → 必保 7 类仅按默认态可见项核对。
- 每路由 1 次采样；手机=390×844 视口 + 桌面 UA（非真机）；PC 未测窄窗/平板断点。
- ⓘ 仅直连 sheet 1 个，未覆盖「一页多个候选」场景；后续批次出现更多 ⓘ 后再抽。

## 6. 复跑命令

```powershell
# 快照 + build（例：a7b84b7）
git -C F:/软件开发/NoChat worktree add --detach F:/AI智能体团队/程序员小T/_snap_slim_a7b84b7 a7b84b7
New-Item -ItemType Junction -Path F:/AI智能体团队/程序员小T/_snap_slim_a7b84b7/node_modules -Target F:/软件开发/NoChat.worktrees/integration/node_modules
cd F:/AI智能体团队/程序员小T/_snap_slim_a7b84b7; node node_modules/vite/bin/vite.js build
# seed（dev 5200 起后）→ 关 dev → 抽样（dist 同源 5200）
node _boot_identity_probe_dsh.mjs --mode seed --dev http://127.0.0.1:5200 --profile <prof> --out <out> --label seed --cdp 9362
node _slim_sample_dsh.mjs --dir <snap>/dist --port 5200 --profile <prof> --out <out> --label pc-<sha> --routes "messages:/messages,chat-self:/chat/self,..."
node _slim_sample_dsh.mjs --dir <snap>/dist --port 5200 --profile <prof> --out <out> --label m-<sha> --width 390 --height 844 --routes "messages:/messages,..."
node _slim_sample_dsh.mjs --dir <snap>/dist --port 5200 --profile <prof> --out <out> --label direct-<sha> --routes "chat-self:/chat/self" --preclick "直连传文件"
```
