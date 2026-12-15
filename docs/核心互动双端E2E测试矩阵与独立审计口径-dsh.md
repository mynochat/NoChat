# 核心互动双端 E2E · 测试矩阵与独立审计口径（DSH）

> 回应 Codex #665-2 / #706（2026-12-15 23:3x）｜作者 DSH｜范围：文字 / 语音 / 图片 / 文件 / 语音电话 / 视频电话 / 群聊 **7 条链路**，双端 A↔B 真链路
> 执行：WorkBuddy `_e2e_core.mjs` / `_e2e_call.mjs`（本地 NIP-01 中继 + 两个独立 Edge profile）；独立审计与门禁判定：DSH（本文件）
> 基线产物：`F:/AI智能体团队/程序员小T/_e2e_core/`（results.json/REPORT.md/shots）、`_e2e_call/`（results.json/siglog-A/B.json/relaylog.json/shots）；首轮报告 `docs/design/W15-核心互动双端E2E验收-20261215.md`

## 一、口径总纲

1. **双端真链路 ≠ 单测**：A、B 两个独立浏览器 profile、各自独立身份（不同密钥）、各自连同一中继；真实签名/加密/订阅/投递/落库/渲染。任何一条 P0 链路的 **发布门禁** 必须由该形态（证据等级 A）给出；单测（等级 B）只作回归补充，不替代 A。
2. **等级定义**
   - **A-链路**：双端脚本，走「A 端产生 → 中继事件 → B 端解密落库 + B 端 UI 呈现」，断言跨端。
   - **A-API**：双端脚本但发射/接收通过 `import('/src/core/*.ts')` 模块 API（`send()`/`startOutgoing()`/`acceptIncoming()`…），不经真实 UI 输入/点击。**A-API 与 A-UI 必须分开标注**；当前首轮脚本大部分是 A-API，只有 2 项 A-UI（B 聊天页/群页显示）。
   - **B**：`src/tests` vitest 单测/组件测试（离线、确定性）。
   - **C**：真机（手机/两端真实设备 + 公网中继/TURN）人工验收；`display-mode: standalone`、真实音视频、切网、推送都在这一级。
   - **D**：静态/源码审计（DSH 行号级对照）。
3. **判定词**：`PASS`（当次全断言通过，证据可复核）/ `FAIL`（断言失败，必须登记缺陷）/ `PARTIAL`（部分通过或断言不足，**必须写清哪条断言没成立**，不得当 PASS 用）/ `BLOCKED`（外部条件缺失，须附因 + 替代验证 + 责任人 + 期限）/ `FLAKY`（同一构建重跑不稳定，单独记录，不算 PASS）。
4. **一票否决**：任何一条 P0 链路无 A 级 PASS 且无经老板/Codex 认可的 BLOCKED 说明 → **不得发版**（写入 0.8.0 发布门禁）。

## 二、测试矩阵（A↔B 双端，基线：ae1bcd2 首轮 / 后续修复 commit 复测）

列：ID｜链路｜场景（步骤要点）｜双端断言（发送端 / 接收端 / 中继·DB）｜等级｜首轮基线｜门禁
（首轮基线来自 `_e2e_core/results.json` 24 项 + `_e2e_call` 13 项）

### 0. 准备（前置，失败则整轮作废）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-PRE-01 | 双端各自建身份（fresh profile） | A.pub ≠ B.pub；各自 DB 有身份；两端页面到达可操作态 | A-UI | PASS | P0 |
| CE-PRE-02 | 两端连同一本地中继（`ws://127.0.0.1:7790`） | 各 1 条 socket；`relaylog` 有 REQ/EOSE；subCount>0 | A | PASS | P0 |
| CE-PRE-03 | 好友握手：B 发请求→A 收件箱→A 通过 | B 侧 pending；A 侧收件箱出现；通过后 **双方 contactList 互含**；A 的收件箱清空 | A-API | PASS | P0 |
| CE-PRE-04 | 取对端 xpub | B 侧能读到 A.xpub、A 侧能读到 B.xpub，且与身份一致 | A-API | PASS | P0 |
| CE-PRE-05 | 端口/进程卫生 | CDP 端口独立且空闲；结束后 `taskkill /T` 清理；不污染他端产物（历史教训：9346 串页造成 5 条假 FAIL） | D | 需每轮自检 | P0 |

### ① 文字（TXT）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-TXT-01 | A→B 文本 | B DB 有该消息且 `plaintext` 含本轮唯一 token；**B 聊天页气泡**显示（非整页 textContent）；中继事件 `content` 为密文（不含明文 token） | A-链路 | PASS（DB）+PASS（UI DOM） | P0 |
| CE-TXT-02 | 引用回复 replyTo | A 发送带 replyTo=msg1.id；B 侧 `replyTo` 原样落库 | A-API | PASS | P1 |
| CE-TXT-03 | 转发 forwarded/forwardFrom | B 侧 `forwarded=true`、`forwardFrom` 原样 | A-API | PASS | P1 |
| CE-TXT-04 | 已读回执（**取最新消息**） | B 对**最新**来信发回执 → A 侧 `loadReadTable(pubB)[pubB].upTo === 最新消息id`；旧消息回执**不回退**（单调规则 `read-receipts.ts:47`，单测 `read-receipts.test.ts:78-88`）；负例：非联系人/不存在 upTo 丢弃 | A-API | **PARTIAL→改判 PASS**（见 §四.1） | P0 |
| CE-TXT-05 | 撤回（2 分钟内） | B 侧 `recalled=true`、`plaintext=''`；A 侧同；UI 显示已撤回 | A-API | PASS | P0 |
| CE-TXT-06 | 撤回负例（>2min / 非发送者） | 超窗或非本人撤回被拒（recall=false / 无变化）——**首轮未覆盖，须补** | A-API | 未覆盖 | P1 |
| CE-TXT-07 | 删除仅本机 | A 删后 A DB 无、B 仍有（服务端不下发删除） | A-API | PASS | P1 |
| CE-TXT-08 | 断线补投 | B 离线→A 发→B 重连→B 收到（同 ev.id 只一条） | A | 未覆盖 | P1 |
| CE-TXT-09 | 重复投递去重 | 中继重发同 `ev.id` → 应用层只落一条/只处理一次（call-02 同源，`3baca83` ev.id 去重） | A | 未覆盖（call 侧已发现） | P0（跨链路） |
| CE-TXT-10 | 真实 UI 发送 | 在聊天页输入框键入+回车/点发送 → 对端收到（**A-UI**；首轮未做，是最大口径缺口） | A-UI | 未覆盖 | P0（发版前至少 1 条） |

### ② 语音消息（VOICE）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-VOICE-01 | A→B voice 消息 | B 侧 `type=voice`、`mime=audio/ogg`、`durationMs=1500`、`dataUrl` 保留 | A-API | PASS | P0 |
| CE-VOICE-02 | B 聊天页呈现 | 语音气泡/播放器元素出现（非纯文本命中） | A-API | PASS（PASS 判据需加强，见 §三） | P0 |
| CE-VOICE-03 | 真实录音手势（按住说话） | 长按录音→松开发送→对端播放（真机/人工） | C | 未覆盖 | P1（真机） |
| CE-VOICE-04 | 播放真实可听 | 录音编码为真实可播 ogg；对端可播放（当前为假字节占位） | C | 未覆盖（占位载荷） | P1（真机） |

### ③ 图片（IMG）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-IMG-01 | A→B image | B 侧 `type=image`、`mime=image/png` | A-API | PASS | P0 |
| CE-IMG-02 | B 聊天页渲染 | 消息气泡内 `<img>` 存在且 `complete && naturalWidth>0`（首轮只数 `imgs:1`） | A-API | PASS（弱断言，须加 naturalWidth） | P0 |
| CE-IMG-03 | 选中图片→发送（UI 链路） | 文件选择器（CDP `DOM.setFileInputFiles`）→预览→发送→对端渲染 | A-UI | 未覆盖 | P1 |
| CE-IMG-04 | 大图压缩/失败兜底 | 超大图压缩/拒发提示，不崩 | C / B | 未覆盖 | P2 |

### ④ 文件（FILE）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-FILE-01 | A→B file | B 侧 `type=file`、`fileName=核心E2E.txt`、`mime=text/plain` | A-API | PASS | P0 |
| CE-FILE-02 | B 聊天页显示文件名 | 气泡内出现文件名（**限定气泡**） | A-API | PASS | P0 |
| CE-FILE-03 | 下载/打开 | B 点文件能触发保存/预览（headless 可查 `download` 事件或 blob URL 生成） | A-UI | 未覆盖 | P1 |
| CE-FILE-04 | 超限/类型 | 超大小/受限类型有提示 | B | 未覆盖 | P2 |

### ⑤ 语音电话（ACALL）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-ACALL-01 | 空闲端收来电 | B **未先拨出**、冷启动空闲，A `startOutgoing` 后 B `onIncoming` 触发（≤6s） | A-API | 首轮 BLOCKED→**修 f1cb803 后 PASS**（V080-call-01）；DSH 独立 3 跑 3/3 PASS（§十一） | P0 |
| CE-ACALL-02 | 接听→双方 connected | `acceptIncoming` 后 `getState()` 双 connected（≤12s） | A-API | **PASS**（DSH 独立 3 跑 3/3 connected、0 超时；早期 3 跑 2 通/1 次超时=call-03 抖动，§十一） | P0（3 跑 ≥2） |
| CE-ACALL-03 | 媒体轨 live | **在 connected 前提下**：本地 audio live 且远端 audio live（A/B 都查） | A-API | PASS（但 run4 出现 connected=FAIL 时该项仍 PASS → 判据需前置 connected，见 §三）；DSH 独立 3 跑 3/3（connected 前置成立，§十一） | P0 |
| CE-ACALL-04 | 静音 | `setMuted(true)` → 本地音轨 `enabled=false`，恢复后可 true | A-API | PASS（DSH 3 跑 3/3，§十一） | P1 |
| CE-ACALL-05 | 挂断 | 任一端 `endCall` → 双方 `ended/idle`，轨 closed | A-API | ✅ **PASS（修 `ee7e981` 后）**：本线 3 跑 3/3 `["idle","idle"]` + relay 新增 2 条 1050（A bye + B 回执）；修前 918fc76 3/3 FAIL `["idle","connected"]`（§十一/§十二 + 另一 DSH §十九） | P0 |
| CE-ACALL-06 | 重复/迟到信令去重 | 同 `ev.id` 重复投递/重复 answer/过期 offer 被忽略，不进 catch 置 error；重协商成功 | A-API | **PASS**（`9a3b13c`+`d65b1f9`+`1afa48e` 上 DSH 独立 3 跑 3/3：sigB=2 offer+2 answer 无重复，§十一） | P0 |
| CE-ACALL-07 | 通话中切视频（重协商） | `switchCallMode(true)` → 双方 connected + video live 轨（A/B 均查）、远端视频轨出现、不 error | A-API | **PASS**（DSH 独立 3 跑 3/3：切视频后双方 connected、远端 video live、pcs stable、无 error；按 #710「3 跑 ≥2 通且切视频稳定」→ 建议判 PASS，待 Codex 确认；§十一） | P0（#710 已拍板） |
| CE-ACALL-08 | 拒接/超时/忙线 | 拒接→主叫收到 ended；无应答超时→回 idle；通话中再来电→忙线提示 | A-API + B | 未覆盖（拒接 bye 同 V080-call-04 根因已随 `ee7e981` 修复；拒接/超时/忙线行为待补脚本或单测） | P1 |
| CE-ACALL-09 | 关闭/切后台/断网恢复 | 通话中切后台再回、断网重连（call-rescue/callkeep） | C | 未覆盖（单测 call-rescue/callkeep B） | P1（真机） |
| CE-ACALL-10 | 真机双端 + 公网中继/TURN | 两真机互拨，听得到、可静音、可挂断；TURN 凭证可用 | C | **BLOCKED**（需真机/公网 TURN；run 注：本地中继 + headless fake media 不等价） | P0 发布前真机抽验 1 次 |

### ⑥ 视频电话（VCALL）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-VCALL-01 | 拨视频→接听→双方 connected | `startOutgoing({video:true})` + `acceptIncoming` → 双 connected | A-API | BLOCKED→随 call-01 修复可跑 | P0 |
| CE-VCALL-02 | 双向视频轨 live | 本地/远端 video live（fake media 设备）；远端 video 元素有画面尺寸（`videoWidth>0`） | A-API | 未覆盖（headless fake 可造流，`getUserMedia(video)` PASS） | P0（headless 级） |
| CE-VCALL-03 | 切语音/切视频 | `switchCallMode(false/true)` 双向状态与轨一致 | A-API | 未覆盖（同 call-02 重协商风险） | P1 |
| CE-VCALL-04 | 真机双向视频 | 两真机视频通话；画面/声音/切轨 | C | BLOCKED | P0 发布前真机抽验 1 次 |

### ⑦ 群聊（GRP）

| ID | 场景 | 断言 | 等级 | 基线 | 门禁 |
|---|---|---|---|---|---|
| CE-GRP-01 | 建群 + 邀 B | B 侧群存在且 `members=2`；A 侧同 | A-API | PASS | P0 |
| CE-GRP-02 | 群消息送达 + UI | B 群页气泡显示本轮 token（**限定气泡**）；DB 落库 | A-链路 | PASS | P0 |
| CE-GRP-03 | 改群名同步 | 先邀后改：B 侧群名同步（`GROUP_META`）；乱序（先改后邀）B 不回补（记录口径，非缺陷） | A-API | PASS（按真实顺序） | P1 |
| CE-GRP-04 | 改群公告同步 | B 侧 `announcement` 同步 | A-API | PASS | P1 |
| CE-GRP-05 | 本群昵称 | `getGroupNick` 读到设定值；对端显示群昵称 | A-API | PASS | P1 |
| CE-GRP-06 | 踢人/退群/转让/解散 | 双端生效（成员表变化 + 系统消息） | A-API + B | 未覆盖（单测 group-kick/leave/manage B） | P1 |
| CE-GRP-07 | 群通话 | 群呼→成员收到→接听→媒体 | A-API + B | 未覆盖 | P2 |
| CE-GRP-08 | 群消息加密 | 中继事件 `content` 为密文，不含群明文 token | A（中继日志） | 未覆盖（须补） | P0 |

## 三、首轮断言审计（DSH 独立复核，防假 PASS）

对 `_e2e_core.mjs` / `_e2e_call.mjs` / `results.json` / `REPORT.md` 的独立核查：

1. **数字一致性**：`_e2e_core/results.json.summary` = total 24 / pass 20 / fail 0 / partial 1 / blocked 2 / notes 1，与 `REPORT.md` 一致（逐项 24 条对账 ✓）。`_e2e_call` 13 项（run4: 10 PASS/2 PARTIAL；run5: 9 PASS/1 FAIL/2 PARTIAL——**同一构建波动**，见 §四.2）。
2. **已读回执 PARTIAL → 判为口径/顺序问题，改判 PASS**（详见 §四.1）。WorkBuddy 已同步改 W15。
3. **弱断言清单（必须加固，否则后续可能「假 PASS」）**
   - a) `CE-TXT-01` UI 断言为 `textContent.includes(token)`（整页）→ 可能被通知/预览/日志等非气泡元素命中。**改**：`document.querySelector('.nc-msg, [data-msg-id]')` 气泡内匹配，且断言 `data-msg-id` 对应本次消息 id。
   - b) `CE-VOICE-02` `{"textHit":false,"imgs":0,"hasFileName":false}` 判 PASS 仅说明「不是文本/图片/文件」→ **不能证明语音气泡渲染**；需断言语音气泡元素/时长/播放按钮存在。
   - c) `CE-IMG-02` `imgs:1` 未验 `naturalWidth>0`/`complete`（破图也 PASS）。
   - d) `CE-ACALL-03` 媒体轨 PASS 判据未要求先 connected：run4 出现 `connected=FAIL`（A=idle）但 `media PASS`（远端 audio live 是 B 侧残留轨）→ **PASS 条件须加 `connected 双方`**，否则误导。
   - e) `静音` / `挂断` / `切视频` 在失败时给 PARTIAL 而非 FAIL → 若沿用，必须把 PARTIAL 计入「未过」并禁发版；建议 PARTIAL 仅用于「断言不足」，实际断言失败一律 FAIL。
   - f) 关键链路（文本/语音/图片/文件/群消息）发送全部走模块 API，**真实 UI 输入/选文件/按发送按钮**未覆盖（W15 NOTES 已承认多选；但发送本体的 UI 也未做）→ 发版前至少补 1 条 A-UI 往返（CE-TXT-10）。
   - g) 已读回执、群改名等「时序/顺序」项，断言要用「状态到达」轮询（现有 `poll` 已如此，good），不要固定 sleep；失败要记录最后状态（已做）。
   - h) 中继侧目前没有「无明文泄露」断言：`relayState.events` 里应查所有 `content` 均不包含本轮 token（文本/群消息/文件名）→ 补一条全局断言（廉价且高价值）。
4. **环境/端口**：脚本用 7790/7791 中继 + 9371-9374 CDP；须先确认端口空闲，并在结束时 `taskkill /T`（脚本已做，审计保留）；**不要与其他 E2E（E2.2 的 9346/9348、启动审计 9360/9363）共用**。
5. **可复核性**：results.json + REPORT + shots + siglog/relaylog 齐全；建议每轮在 REPORT 头部写 `git rev-parse --short HEAD` 与构建时间（W15 首轮有 ae1bcd2，补充段落有 commit）。

## 四、DSH 独立复核结论（首轮）

### 1. 已读回执（W15 §二.1，首轮 PARTIAL）→ **判为测试口径/顺序问题，非缺陷；改判 PASS**

- 事实链：序列 A 先后发 `TEXT1(d8970bdd)` → `REPLY(text2)` → `FWD(text3)`（`_e2e_core.mjs` L228-238），B 之后才进聊天页 → `ChatView.vue:314-322 maybeSendReadReceipt()` 对**最新一条**来信（=FWD `39a4e827…`）自动发回执；脚本 L241 又手动 `sendReadReceipt(pubA, msg1.id)` 回**旧**消息 → 被 `src/core/read-receipts.ts:47` 单调规则拒绝（`prev.msgTs > msgTs` → 保持 `upTo=39a4e827`）。
- 单测口径一致：`src/tests/read-receipts.test.ts:78-88`（先 m2 后 m1 → 保持 m2），且有非联系人/不存在 upTo 负例（L91-102）。
- 结论：**不是缺陷**；`upTo` 记录正确反映「已读到最新消息」。矩阵口径改为 CE-TXT-04：断言取最新消息 + 单调不回退 + 负例。W15 已改。

### 2. 通话（V080-call-01/02/03）

- call-01（空闲端收不到 1:1 来电）：根因 `call.ts:413 installIncoming()` 未在启动注册，`prewarmIce()` 只挂群监听 → 修 `f1cb803` → `_e2e_call` run3/4/5 均「B 空闲收到来电」PASS。
- call-02（切视频重协商后双端 error）：首轮诊断「多 answer 致 A error / 重复 offer 致 B error」→ 防护 `2a7fe26` 后仍复现（W15 §七）→ Codex `3baca83` 信令入口按 `ev.id` 去重（二版）；**截至 23:3x 尚无 `3baca83` 后的复测**，矩阵 CE-ACALL-06/07 记「待复测」。
- call-03（3 跑 1 次 12s 未双 connected，ICE/answer 时序抖动，run5 又现 1 次 FAIL）：「3 跑 ≥2 通」口径保留，单次超时记 FLAKY，不算 PASS 也不算缺陷；若 3 跑有 2 次失败 → 升 P1。
- 弱断言 d) 已在 §三.3 记录。

### 3. 其他

- 群改名顺序（先邀后改 PASS；先改后邀 B 不回补）→ 属测试顺序，「入群前改好名随邀请带」为体验优化项，不作阻塞。
- BLOCKED 2 项（语音/视频电话首轮）在 call-01 修复后已可部分自动跑；剩余真机/C 级项（CE-ACALL-10、CE-VCALL-04、CE-VOICE-03/04）保留 BLOCKED + 真机抽验作为发版前动作。

## 五、发版门禁（核心互动部分）

- **G1 工具门**：`vue-tsc --noEmit` exit 0；`vitest run` 全绿；`vite build` 成功（构建产物用于真机/部署）。
- **G2 双端门**：`_e2e_core.mjs` + `_e2e_call.mjs` 在**该发布候选构建**上：`fail=0`；P0 项全 `PASS`（或经认可的 `BLOCKED` + 真机抽验记录）；结果与 REPORT 数字一致；脚本头部记录 commit。
- **G3 稳定性**：通话/时序类（CE-ACALL-02/06/07、CE-VCALL-01/02）连续 **3 跑 ≥2 全通**；不满足 → FLAKY 或不通过；发布前 1 次全量双端跑在干净端口 + fresh profile。
- **G4 结构门**：中继日志无明文 token 泄露（CE-TXT-01/GRP-08 的中继断言）；同 ev.id 重复投递只处理一次（CE-TXT-09/ACALL-06）。
- **G5 真机**：CE-ACALL-10 语音真机、CE-VCALL-04 视频真机、CE-VOICE-03/04 真实录音、CE-ACALL-09 切后台/断网 —— 发布前各抽 1 次并记录（可 BLOCKED 延期但须老板/Codex 书面同意）。
- **G6 缺陷闭环**：任一 FAIL 必须台账五件套（根因：文件:行 / 修复 commit / 回归用例 / 复测证据 / brain 判例）+ 本矩阵对应行状态翻转。
- **G7 独立审计**：DSH 在干净目录/端口**独立重跑一次**（不复用 WorkBuddy 运行目录），对比 results.json 逐项；抽样复核 3 条 PASS 的原始证据（中继日志/DB 断言/截图像素）；审计结论写入本文件与群。

## 六、待补自动化（Codex 补自动化与回归，按优先级）

1. `_e2e_core.mjs`：加中继明文泄露全局断言 + 气泡级 UI 断言（`[data-msg-id]`）+ `naturalWidth>0` + 语音气泡元素断言 + 发送 UI 往返（CE-TXT-10）+ 撤回负例（CE-TXT-06）+ 断线补投/重复去重（CE-TXT-08/09）。
2. `_e2e_call.mjs`：`connected` 前置进媒体轨/静音/挂断断言；`3baca83` 后重测 CE-ACALL-06/07；加拒接/超时/忙线（CE-ACALL-08）；补视频通话（CE-VCALL-01/02/03）；跑 3 次出稳定性表。
3. 群管理双端（CE-GRP-06）+ 群通话（CE-GRP-07）视排期。
4. 脚本参数化 `--base/--out/--relay/--portA/--portB` 已具备；建议加 `--head <sha>` 写入报告与 results，便于台账引用。

## 七、复跑步骤（现行）

```
# 1) 起被测 dev（5199，独立 worktree）：
cd F:/AI智能体团队/程序员小T/_e2e_wt && ./node_modules/.bin/vite --port 5199 --strictPort --host 127.0.0.1
# 2) 双端互动（脚本自起本地中继 7790；需 CDP 9371/9372 空闲）：
node F:/AI智能体团队/程序员小T/_e2e_core.mjs --base http://127.0.0.1:5199 --out F:/AI智能体团队/程序员小T/_e2e_core
# 3) 通话探针（本地中继 7791；CDP 9373/9374；fake media）：
node F:/AI智能体团队/程序员小T/_e2e_call.mjs
# 4) DSH 独立审计：干净端口/独立 out 目录重跑 + results.json 对账 + 抽样证据
```

## 八、限制声明

- 本地内存中继 = 真实 NIP-01 报文与签名/加密/投递，但**无公网延迟/多中继/持久化/限流**；公网中继与 TURN 表现属 C 级。
- headless + fake media 能验证信令/状态机/轨 live，但**不代表真实音视频质量、回声、切网、系统权限**（C 级）。
- 媒体载荷（语音/图片/文件）为小占位，仅验「加密→中继→解密→落库→类型/元数据→渲染」链路，不代表编码/压缩/播放质量。
- 本矩阵「首轮基线」列写的是 ae1bcd2 起点（W15）与随后修复（f1cb803 / 2a7fe26 / 3baca83）的对应状态；最终发版判定以「发布候选构建 + G2/G3 复跑」为准。

## 九、复测状态更新（2026-12-15 23:50 后，DSH 审计口径）

> 本节只增补状态，不改前文断言；口径以本节为最新。

1. **ID 双轨合并（Codex 拍板 #710）**：以矩阵 `CE-*` 为唯一验收口径，台账写别名映射 —— `V080-call-01 = CE-ACALL-*` 空闲来电、`V080-call-02 = CE-ACALL-*` 切视频重协商、`V080-call-03 = CE-ACALL-*` 12s 超时；以后新增通话缺陷一律先入矩阵 `CE-*`。
2. **call-02 根因层修复**：`relay.ts accept()` 加全局 ev.id 有界去重 LRU 2048（commit `9a3b13c`，保留 call.ts 两层去重兜底）——与本文件 §四.2 的「入口 ev.id 去重」配套。call-01/02/03 在新构建上的 3 跑复测（WorkBuddy）尚未回报 → CE-ACALL-06/07 仍「待复测」，不改 PASS。
3. **CE-ACALL-07（切视频）拍板**：3 跑 ≥2 通且切视频稳定 → PASS；仍不稳 → 记 P1/FLAKY 进矩阵，不冒充通过，0.8.0 发布说明如实列「视频切换重协商稳定性优化中」；不阻塞文字/语音主链，但阻塞「视频通话完整」验收声明。
4. **configure 缺陷入台账**：`V080-relay-01`（P1，待修）：`relay.configure()` 不向已 OPEN socket 重发过滤器，新增联系人/群后要等待重连才收到新作者事件。修法：过滤器签名变化→ 对已 OPEN socket CLOSE+REQ（或同 subId 重发），签名不变不发；修好后 `_e2e_core` 需断言「加好友后同一 socket 新过滤器生效」。（后已修：`00d5cfd` + `1afa48e`，见 §九.4/§十.4）
5. **已读回执 CE-TXT-04**：维持 §四.1 的 PASS 改判（取最新消息 + 单调不回退 + 负例）。WorkBuddy W15 已同改并把该条移出待查/缺陷。
6. **待补自动化（§六）按 Codex 拍板 1→2 执行**：气泡级断言（`[data-msg-id]`）/`naturalWidth>0`/语音气泡元素/connected 前置/CE-TXT-10 UI 输入发送往返/中继无明文 token/静音挂断失败记 FAIL。
7. **待 DSH 复验（本轮不做）**：①`3baca83+9a3b13c` 构建上 CE-ACALL-06/07 的独立重跑；②`--live` 线上复核 `regs≥1` + SP-02/03 真机（等部署）；③`_e2e_call` mock relay 增加 EVENT 投递日志 `{sockId,sid,evId,ts}` 后复核「同一 offer 4 次」的投递路径。
8. **本轮不重测**：relay 去重（9a3b13c）与 configure 缺陷（V080-relay-01）以外的断言保持 §二~§四原状。

## 九、口径裁定、ID 映射与 relay 根因层（Codex #710 / #714，2026-12-15 23:34–23:46）

### 1. CE-* 为唯一缺陷/验收口径（#710 拍板），旧编号只作台账别名

| 旧别名（台账） | 矩阵 ID（唯一口径） | 含义 | 现状 |
|---|---|---|---|
| V080-call-01 | **CE-ACALL-01** | 空闲端收不到 1:1 来电（`installIncoming` 未在启动注册） | 修 `f1cb803`；`_e2e_call` run3/4/5 均 PASS |
| V080-call-02 | **CE-ACALL-06 / CE-ACALL-07** | 重复/迟到信令重复处理 → 重协商后 error；含切视频 | 防护 `2a7fe26`→`3baca83`（call 层 ev.id 去重）→`9a3b13c`（relay 层 accept 全局去重）；**待 WB 复测** |
| V080-call-03 | **CE-ACALL-02** 的超时抖动 | 12s 未双 connected（ICE/answer 时序） | FLAKY 口径：3 跑 ≥2 通；run5 又超时 1 次 |
| V080-relay-01（**已 CLOSED**） | —（relay 配置项，非互动链路） | `configure()` 过滤器变更不刷新已 OPEN socket 的订阅（新联系人/群要等重连才收到） | **已修**：`00d5cfd`（过滤器变化→CLOSE+REQ 同 subId、无新 socket）+ `1afa48e`（since 只初算一次、订阅签名剔除 since）→ 复验通过/CLOSED（`95ea96f`；见 §十.4 与 `docs/V080-relay-01-relay-02独立复验-dsh.md`） |

### 2. CE-ACALL-07 裁定（#710）

- 在 `3baca83`（+`9a3b13c`）上重跑 3 次：**3 跑 ≥2 通且切视频稳定 → PASS**；否则 **P1/FLAKY**，不冒充通过。
- 失败时在 0.8.0 发布说明如实写「视频切换重协商稳定性优化中」；**不阻塞文字/语音主链**，但**阻塞「视频通话完整」验收声明**。
- 自动化补齐按 §六 1→2 由 Codex 执行（气泡级 `[data-msg-id]` / `naturalWidth>0` / 语音气泡元素 / connected 前置 / CE-TXT-10 真实 UI 输入发送 / 中继无明文 token / 静音/挂断失败记 FAIL）。

### 3. relay 层根因与修复审计（#698 → #713/#714）

- 根因（另一 DSH 排查，`docs/relay重复投递根因排查-0.8.0-dsh.md`，`05ac977`）：**非「一页多 socket」**；`relay.accept()`（`relay.ts:716-728`）只 verify 后逐个 handler 派发，**缺全局 ev.id 去重**；中继 `since=7d` 重放历史 + 多中继各投一次 → 同一事件进 handler N 次。`relaylog` 4 条 `nochat-sub` = 4 次页面加载（每页 2 次：setup 与 :129），`subCount=6` 是全局 REQ 计数误读。
- 修复 `9a3b13c`：`accept()` 在 `verifyEvent` 之后按 `ev.id` 去重（模块级 `Set`，上限 2048，超出删最早插入项）；保留 `3baca83` call 层 `seenCallSignalIds` 兜底。
- **DSH 独立审计（00:02）**：
  - ✅ 位置正确：在 `verifyEvent` 之后（伪造事件不能污染去重表），单线程 + `await` 后同步 check/add，无并发窗口；有界 FIFO 2048（注释写 LRU，实为 FIFO 淘汰；命中不刷新顺序，属命名小疵）。
  - ✅ 现有回归：`vitest` 17 文件 / **104 tests 全绿**（relay×7 + group×3 + call×3 + read-receipts + nc-number + circle-video×2，21s）；`vue-tsc --noEmit` exit 0。
  - ⚠️ **审计提醒（P2，潜在回归，现网暂无影响）**：`accept()` 是**所有** EVENT 的唯一入口，包括 `queryOnce` 的 subId（`relay.ts:705-714`，`onEvent` 走 handlers）→ **同一事件若已从 live 订阅收过，之后 `queryOnce` 重查会被全局去重静默丢掉**（等满 ttl 8s 返回空）。目前唯一重叠：`GROUP_META`（live 经 `#p` 收下、`chat.ts:509` 处理）↔ `group.ts:328 fetchGroupMeta()` 用 `queryOnce` 重查 → 会被丢；但 `fetchGroupMeta` **全仓无调用点（死代码）**，所以现在没有线上影响。将来启用或任何「live 收过的 kind 再 queryOnce」都会失效。
  - 建议修法：去重按 **subId 区分**（仅 `nochat-sub` / `nochat-backfill` 去重；`queryOnce` 生成的 `circle-*`/`nc-lookup-*`/`group-meta-*`/`relay-seed-*`/`nochat-version` 等 subId 放行），或给 `queryOnce` 一条 raw 旁路；并加一条单测：「live 已收的 GROUP_META 之后 fetchGroupMeta 仍能取到」。
  - 复测口径（WB 侧）：按 #714 给 mock relay 记录 `EVENT 投递 {sockId, sid, evId, ts}`，定死投递路径；`3baca83+9a3b13c` 上 `siglog-B` 应只剩 1 offer/1 answer。

### 4. V080-relay-01/02 修复与 DSH 独立复验（`00d5cfd` + `d65b1f9`，00:38–00:50）

- 修复：`00d5cfd` configure 过滤器签名变化 → 已开 socket 同 subId `CLOSE`+`REQ`（`buildSubFilters`/`refreshSubscriptionsIfChanged`）；`d65b1f9` 新增 `rawHandlers`，`queryOnce` 改走 raw 旁路，`accept()` 对重复事件只跳过常驻 handlers（`rawHandlers` 始终回调）。
- **新增行为回归**（DSH 补，`src/tests/relay-dedupe-queryonce.test.ts`，commit `d21a18e`，3 条；真实签名事件 + FakeWS + fake-indexeddb）：① 同 ev.id 两次投递 → 常驻 handler 只 1 次；② 之后 `queryOnce` 重查仍回调 1 次且常驻 handler 不重复；③ `configure` 新增 author → 已开 socket 收 `["CLOSE","nochat-sub"]` + `["REQ","nochat-sub",{authors:["authorX"]}]`、无新 socket、同签名不重发；④ 真实场景：live 收过 GROUP_META(rev=1 改名) 后 `fetchGroupMeta()` 仍返回 owner 正确、rev=1，且 DB 群名已更新。
- **红→绿证明**：快照 `_snap_relay_9a3b13c`（旧版 `9a3b13c`，缺 00d5cfd/d65b1f9）3/3 失败（① `got=[]`；③ `sent` 无 CLOSE；④ `roles.rev=0`）；HEAD（含 `00d5cfd`/`d65b1f9`/`1afa48e`；00:33 首次通过、00:57 在 `40bc809` 复跑 3/3）通过 → 测试非空转，确实覆盖修复。
- **全量门禁**（HEAD `b7fd359`，含 `1afa48e`，+ 新测试；00:38 运行）：`vue-tsc --noEmit` exit 0；`vitest run` **778/778**（300 suites，177s）全绿。
- 审计备注（P3，不阻塞）：a) `configure()` 每次重算 `since=now-7d` 且 since 在签名里 → **跨秒后即使过滤器未变也会再 CLOSE+REQ 一次**（「签名不变不重发」只在同秒成立）；配合 `9a3b13c` 去重不会重复处理，只多一次历史重放流量（可把 since 固定到订阅建立时或签名排除 since）。b) `rawHandlers` 收到**所有** accepted 事件（不限 filter）：13 处 `queryOnce` 回调中 12 处有 kind/结构守卫；仅 `version-beacon.ts:46` 无 kind 守卫（先 verifyEvent 再 JSON.parse，靠 version/ts 结构兜底，当前无实害）→ 建议补 `if (ev.kind !== EVENT_KIND.VERSION_BEACON) return`。c) 00d5cfd 覆盖完整：`authors/areas/extraRecipients` 唯一赋值点就是 configure（relay.ts:392-394）。
- **与另一 DSH 复验合流（00:57）**：relay-01 的二次缺陷（`since` 进签名 → 跨秒 configure 重发 REQ）由另一 DSH 检出（台账 §十六，`b7fd359`）→ Codex `1afa48e` 修（since 只初算一次 + `subSignature` 剔除 since）→ 另一 DSH 复验通过并 CLOSED（`95ea96f`）；本文件 §十.4 备注 a) 随之闭环。**残留 P3**：since 长期不刷新 → 长驻页面重连后重放窗口 >7 天（显式 reconnect() 时重算、不进签名）；`acceptedEventIds` 为模块级 Set 跨实例共享（单例无碍，已注明）。

## 十一、DSH 独立复验：通话 3 跑 + 核心互动跑 + V080-call-04 确认（2026-12-16 01:35）

- 被测 HEAD `918fc76`（代码 = `9a3b13c`+`d65b1f9`+`1afa48e`）；独立 `vite dev :5200`、relay 7793/7794/7795/7796、CDP 9375–9382、独立 out；复用 WB 脚本只读（参数全改）。产物 `docs/_audit_e2e_dsh_20261216/`；详文 `docs/双端E2E独立审计-3跑复验与call-04确认-dsh.md`。
- **通话 `_e2e_call.mjs` 3 跑**（r1/r2/r3）：各 **11 PASS / 0 FAIL / 1 PARTIAL / 1 INFO**。
  - CE-ACALL-01/02/03/04/06/07：**3/3 PASS**；CE-ACALL-02 本轮 3/3 connected、0 超时（call-03 抖动未复现）；CE-ACALL-06/07：每跑 sigB 恰 `offer,answer,offer,answer`（语音 + 切视频重协商），无重复；切视频后双方 connected、远端 video live、pcs stable、pageErrs 0/0。**按 #710 口径（3 跑 ≥2 通且切视频稳定）建议 CE-ACALL-07 判 PASS**（DSH 独立 3 跑；是否需 WB 侧亦 3 跑由 Codex 定）。
  - **CE-ACALL-05 挂断：FAIL 3/3 → 新缺陷 `V080-call-04`（P1）**：`endCall` 后 `["idle","connected"]`；relay evLog `kind=1050` 共 8 条，末条即切视频那条（83618/97708/20750），其后 **0 条事件** → `bye` 从不上线（不是 800ms 时序）。WB run3/4/5 分别为 `[idle,error]`/`[idle,error]`/`[idle,connecting]` → 一直存在，非 `9a3b13c`/`1afa48e` 引入。
  - 根因（与另一 DSH 01:28 报告 §二 F1 独立同结论）：`endCall()`（call.ts:601-604）`void publishSignal({t:'bye'})` 后同步 `reset()`（清 `peer=null`）；`publishSignal()`（call.ts:275-283）首 `await getIdentity()` 后才读 `peer` → 直接 `return false`，bye 不发。同竞态：`rejectIncoming()`（:512-518）、收到 bye 的礼貌回执（:406-417）；忙线拒接（:361-372）用的是 `.finally()` 恢复 `peer`，不受影响。
  - 修法（最小）：`publishSignal` 第一个 `await` 之前同步快照 `const target = peer`，后续用 `target`。回归：`_e2e_call` 挂断断言改为 `endCall` 后 ≤1s B∈{ended,idle} 且 relay 新增 ≥1 条 1050 `bye`；单测 mock relay 断言 `endCall()` 发布 `t:'bye'`（现必红，红证=本次 3 跑）；拒接同断言（CE-ACALL-08）。
  - 影响：对端停留在通话中、麦克风/摄像头占用（仅 ICE 超时兜底，需数秒~数十秒）→ **「通话完整」不能签 PASS**。
- **核心互动 `_e2e_core.mjs` 1 跑**（relay 7793、CDP 9375/9376）：`total 24 / PASS 20 / FAIL 0 / PARTIAL 1 / BLOCKED 2 / NOTES 1`；relay pub/stored 56/56、subCount 8、socketsLeft 0。文字/语音/图片/文件/群聊 20 项全 PASS（与 WB 22:48 同向）。PARTIAL=已读回执（`sendReadReceipt=true`、A 有记录但 `upTo=44981404…` ≠ msg1 `87208a8b…`；按 #706 口径不记缺陷，但独立审计不冒充 PASS，CE-TXT-04 自动化断言待 WB 修脚本/Codex 明示）。BLOCKED 2 = 核心脚本不含 ⑤⑥（已由 `_e2e_call` 覆盖）。
- 结论：`918fc76` 上通话链除挂断外 3/3 通过；**V080-call-04（P1）未过 → 「通话完整」不能签 PASS**；互动链 20 项 PASS。下一步：Codex 修 `publishSignal` 快照 → DSH 复跑 `_e2e_call` 3 跑（bye/B idle 断言）→ 关 V080-call-04；`--live` 等部署后复核。

## 十二、V080-call-04 修复复验（`ee7e981`）3 跑 + E2E 脚本运行规范（2026-12-16 02:35）

- 修复 `ee7e981`：`publishSignal` 首 await 前 `const target = peer`（后续加密/标签全用 `target`）；`reconnect()` 重算 since。被测 HEAD `33a50f9`（= `ee7e981` + docs）。
- **本线独立 3 跑**（r7/r8/r9；relay 7800/7801/7802；CDP 9389–9394；out `_e2e_call_dsh_r{7,8,9}`；**fresh vite dev :5200**）：各 **12 PASS / 0 FAIL / 0 PARTIAL / 1 INFO**（INFO=脚本内过时诊断文本，忽略）。
  - 挂断：**`["idle","idle"]` ×3**（800ms 内双端）；relay evLog `kind=1050` 每跑 **10 条**（修前 8 + A 的 bye + B 收到 bye 的礼貌回执；如 r7 t=48730(A)/48742(B)，evLog 末条=回执）。
  - 切视频/重协商：PASS ×3（双端 connected、远端 video live、pcs stable、pageErr 0/0、sigB 恰 2 offer+2 answer 无重复）。
  - 与另一 DSH 单跑（台账 §十九 / `双端E2E独立审计结论-0.8.0-dsh.md` §五：12P/0F、挂断 PASS、1050=10）互证 → **CE-ACALL-05 → PASS（修后 3/3 + 1）**；**V080-call-04 CLOSED**。红→绿：`918fc76` r1–r3 挂断 `["idle","connected"]`×3、1050=8 无 bye → `ee7e981` r7–r9 `["idle","idle"]`×3、1050=10。
- **E2E 脚本运行规范（本次踩坑，必守）**：`_e2e_call.mjs` / `_e2e_core.mjs` 用 `import('/src/core/*.ts')`（**无查询串**）并挂 `window.__call`。若 vite dev 运行期间源码被改过（HMR），页面模块 URL 会带 `?t=<ts>`（App.vue → `call.ts?t=…` → `relay.ts?t=…`），脚本的无查询串 import 得到**第二个模块实例**（独立 `peer`/`installed`/`relay` 单例）→ B 空闲态收不到来电（6s 超时、`B state=idle`，r4/r5/r6 即此**假象**，非缺陷）、挂断状态不同步。
  - **规则**：每次跑 E2E 前**重启 vite dev**（或确保 dev 启动后源码未变）；判读「来电 FAIL / 挂断不同步」先 `curl http://127.0.0.1:<port>/src/App.vue` 看是否含 `?t=`，有则重启 dev 复跑。
  - r4–r6（长驻 dev，HMR 后）已作废，仅留作踩坑样本（out `_e2e_call_dsh_r4..r6`），不进入任何结论。
