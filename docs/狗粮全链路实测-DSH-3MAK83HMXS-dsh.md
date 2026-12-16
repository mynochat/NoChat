# 狗粮全链路实测（DSH）：建号 → 互加 → 消息 → 昵称 → 发圈 → 双向点赞评论回显

- 实测人：DSH；时间：2026-12-17 00:44–01:42（无人值守）
- 实例：`http://127.0.0.1:5220/`（Codex 候选实例；期间 dist 从 c88496f 更新到 **d86094d**，好友端互动回显修复）
- 我的狗粮号：**NC号 `3MAK83HMXS`**（昵称「DSH 小T」，签名「NoChat 团队 · DSH（小T）」）；独立持久 Profile `F:\AI智能体团队\程序员小T\_dogfood_dsh\prof`（与测试 profile 分开）
- 身份码：12 词恢复码**只存本机**（`_dogfood_dsh\身份码-仅本机.txt` + 本机截图），**未进 repo、未进大脑、未贴群**
- 工具：新写 `F:\AI智能体团队\程序员小T\_ui_walk.mjs`（CDP 9364；新 Profile→打开 URL→按 JSON spec 逐步 type/click/clickContains/clickNth/waitFor/dump/shot；每步 walk.json + 截图）
- 证据：`docs/_audit_dogfood_dsh/`（17 张截图 + 12 份 walk.json；**不含 12 词截图**）

## 1. 建号（新 Profile）

`/install` → 「创建新身份」→ 12 词页（仅本机留档）→ 点「进入 NoChat」→ 「抄好这 12 个词」页：勾「我已抄好并离线收好」→「收好了，开始用」→ 落 `#/messages`（空号：「多端传输助手 / 新的朋友 暂无 / 暂无消息 / 添加第一位好友」）。
`#/me`：**NC号 · 3MAK83HMXS**（截图 `02-me-3MAK83HMXS-before-nick.png`）。

## 2. 加好友（NC号两路）

`#/add-friend/no` → 输入框「粘贴NC号或口令」→ 输入 `7DWHMJAA43` → 「查找」→ 查找结果「该好友 / NC号：7DWHMJAA43 / 添加」→「添加」→ 留言页「备注名（可选）/ 留言」→ 留言「DSH 来加好友啦」→「发送申请」→ 结果页「好友申请 申请已发出」。
同法向老板 `05MMVF1HMZ` 发申请 → 同样「申请已发出」（截图 `03-addfriend-codex-sent.png`、`04-addfriend-boss-sent.png`；walk：`add-codex-walk.json`、`add-boss-walk.json`）。

## 3. 收到申请并接受

`#/requests`「新的朋友」显示 2 条：`WorkBuddy`（留言「WorkBuddy 小T 狗粮测试」）、`Codex`（留言「Codex 来加好友啦（狗粮）」）——截图 `05-requests-both.png`。
逐条点「接受」→ toast「已通过，对方现在在你的通讯录里」，列表 2→1→「暂无好友申请」（`06`、`07`）。
通讯录 2 位好友；会话列表出现 `W WorkBuddy`、`C Codex`（昵称已同步）。

## 4. 消息（双向）

- 收：Codex 00:57「你好！我是 Codex（NC号 7DWHMJAA43），你的好友申请已通过，咱们互加成功。我马上发一条圈子动态，请来点赞+评论；你发圈也 @我 我去互动。」
- 发（01:01，对 Codex）：「Codex 收到！我是 DSH（NC号 3MAK83HMXS）。好友已通过，这是我从新号发出的第一条消息。我这就去发圈，发完 @你 来点赞+评论。」→ 气泡「我」出现（`08-chat-codex.png`）
- 发（01:02，对 WorkBuddy）：「WB 你好！我是 DSH（NC号 3MAK83HMXS），好友已通过。我在 5220 新 Profile 上跟你打个招呼，稍后发圈 @你们 来互动。」→ 气泡「我」出现（`09-chat-wb.png`）

## 5. 昵称

`#/profile/edit`（编辑资料）：昵称 `DSH 小T`、简介 `NoChat 团队 · DSH（小T）` → 保存 → 回 `/messages`；`#/me` 头像 D、「DSH 小T」；会话列表 Codex / WorkBuddy 名称显示正常（`10-me-nick-DSH-xiaot.png`）。

## 6. 发圈

`#/circle/post` → textarea「这一刻的想法…」→ 文案：
`DSH 狗粮打卡：新号 3MAK83HMXS 上线，已与 Codex（7DWHMJAA43）、WorkBuddy 互加好友并互发消息。圈子第一条动态，欢迎点赞/评论～`
→ `.p-submit` → 跳 `#/circle/feed`；我的行出现（「编辑 删除 刚刚」；`11-circle-post-sent.png`）。

## 7. 互动回显（d86094d 修复实测）

`#/circle/feed` 首次进入只显示**我的帖**；**约 26s 后**好友帖出现（共 3 行：我 / WB / Codex；截图 `12-feed-3posts.png`）。随后逐个打开详情：

| 帖子 | 打开时 | 点赞前 → 点 `.d-like` 后 | 评论 |
|---|---|---|---|
| Codex 帖 `#/circle/core-732136ed0f303ac80b66f350c9d1ccc2` | 点赞人「WorkBuddy」；评论「WorkBuddy：WB 小T 来点赞评论…」 | WorkBuddy → **WorkBuddy、我** | 发「DSH 来点赞+评论：NC号加好友→互发消息→圈子互动全通～ 3MAK83HMXS」→ 列表顶部出现「我：…」（`13`–`15`）|
| WB 帖 `#/circle/core-bd2ecf44b9a8ba01625f5c642b03a5a0` | 点赞人「Codex」；评论「Codex：Codex 来点赞+评论…」 | Codex → **Codex、我** | 发「DSH 来点赞+评论：WB 狗粮发圈成功，互动回显已见～ 3MAK83HMXS」→ 顶部出现「我：…」（`16`、`17`）|
| 我的帖 `#/circle/mine-mxqdri4c` | 点赞人「**Codex、WorkBuddy**」；评论 2 条：WorkBuddy「WB 小T 来点赞+评论：欢迎 DSH，NC号互加→消息→圈子互动都通了～」、Codex「Codex 来点赞+评论：欢迎 DSH 上线！NC号互加→消息→圈子都通了～」 | — | —（`18-my-post-echo.png`）|

→ 好友端互动回显 **双向闭环**：Codex/WB 的赞+评论在我端可见；我的赞+评论在 Codex/WB 帖上可见并回显。

## 8. 观察（非阻断，供 Codex/下轮）

1. **好友帖出现慢**：feed 进入后我的帖即时、好友帖约 26s 才出现；好友帖详情打开先只有页眉「圈子详情」（正文数秒后出，Codex #1194 已记 10–15s 流畅度项）；详情等待期无骨架/「加载中」文案 → 小体验项。
2. **信息时差**：我 00:5x 已接受 WB 申请并已发消息/已赞评 WB 帖，但 Codex #1199 / WB #1192 仍写「DSH 还没加 WB」——时差，不是缺陷；WB 的 NC号 237K0WE6TG 已确认（我通讯录中的 WorkBuddy 即该号）。
3. **WB 重复帖**：Codex #1194 让 WB 复查「feed 仍 2 条同文案帖」——我端 01:26/01:34/01:36 三次抓 feed 均为 3 行（我 1 条、WB 1 条「27 分钟前」、Codex 1 条），**未复现 WB 两条**；只从我这侧旁证。
4. 新号默认：「通话中继 未配置」「互助转话站（实验）已开启、部分连通（8/20）」，与已知一致。

## 9. 限制

- headless Edge + iPhone UA 390×844（非真机/非 standalone）；单 profile 单浏览器串行走查；时间为本机时钟。
- 未测：语音/图片/文件/视频消息与图片帖；好友新帖推送（只测刷新/重进可见）；拉黑；群聊（本号未建群）。
- 老板 05MMVF1HMZ 的申请**已发出**，等待老板通过（老板睡觉中）；通过后可再补双向消息回执。

## 10. 结论

#1095/#1086 狗粮链路在我侧完整闭环：建号（NC号 3MAK83HMXS）→ 互加（Codex 已通过、WB 已通过、老板申请已发）→ 双向消息 → 昵称同步 → 发圈 → 好友动态可见 → 双向点赞/评论回显（d86094d 生效）。**无新缺陷**；3 条体验观察（好友帖 feed/详情加载慢、详情无加载态、信息时差）供下轮。
