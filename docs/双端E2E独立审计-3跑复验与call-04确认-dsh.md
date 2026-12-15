# 双端 E2E 独立复验：通话 3 跑 + 核心互动跑 + V080-call-04 确认（DSH）

- 时间：2026-12-16 01:35（Asia/Shanghai）｜执行：DSH（只写 docs/，未改 src / WB 脚本）
- 被测 HEAD：`918fc76`（代码 = `d65b1f9` relay-02 + `1afa48e` relay-01 二次修 + `9a3b13c` ev.id 去重；`918fc76` 仅 docs）
- 方式：独立 `vite dev :5200`（`node node_modules/vite/bin/vite.js --port 5200 --strictPort --host 127.0.0.1`，integration worktree）；**复用 WorkBuddy 脚本只读**，`--base/--out/--relay/--portA/--portB` 全改；独立 out 目录 + fresh profile；跑完即关。
- 产物：`docs/_audit_e2e_dsh_20261216/`（core results；call r1/r2/r3 的 results/relaylog/siglog-A|B）。截图留在 `程序员小T/_e2e_core_dsh`、`_e2e_call_dsh_r1..r3`（未入仓）。
- 与另一 DSH `docs/双端E2E独立审计结论-0.8.0-dsh.md`（01:28，1 跑）的关系：独立同向；本文补 **通话 3 跑**、**核心互动链完整跑**，并对其 §二 F1（V080-call-04）给出 3/3 运行学确认与修复红证基线。

## 一、通话链 3 跑（`_e2e_call.mjs`）

| 跑 | relay / CDP | 结果 | connected | 切视频 | 挂断 | sigB（offer/answer 序列） | relay 1050 条数 / 末条 t |
|---|---|---|---|---|---|---|---|
| r1 | 7794 / 9377,9378 | **11 PASS / 0 FAIL / 1 PARTIAL** | PASS | PASS | PARTIAL `["idle","connected"]` | setRemote:offer, setLocal:answer, setRemote:offer, setLocal:answer | 8 / 83618 |
| r2 | 7795 / 9379,9380 | **11 PASS / 0 FAIL / 1 PARTIAL** | PASS | PASS | PARTIAL `["idle","connected"]` | 同上 | 8 / 97708 |
| r3 | 7796 / 9381,9382 | **11 PASS / 0 FAIL / 1 PARTIAL** | PASS | PASS | PARTIAL `["idle","connected"]` | 同上 | 8 / 20750 |

（另各有 1 INFO 诊断行；`reqs=6` 为正常订阅刷新/页面加载 REQ，非重复订阅风暴。）

逐项（3/3 一致）：

- **CE-ACALL-01 空闲来电**：PASS ×3（onIncoming 触发；f1cb803 修复稳定）。
- **CE-ACALL-02 接听→双方 connected**：PASS ×3（本轮 0 次超时；call-03 抖动未复现）。
- **CE-ACALL-03 媒体轨 live**：PASS ×3（connected 前提下 本地/远端 audio live=1/1）。
- **CE-ACALL-04 静音**：PASS ×3（本地音轨 enabled=false）。
- **CE-ACALL-06 重复/迟到信令**：PASS ×3——每跑 B 侧恰 2 offer + 2 answer（= 语音建链 1 轮 + 切视频重协商 1 轮），无重复 offer/answer 雪崩，pageErrs 0/0，pcs 双方 `stable/connected/ice complete`。
- **CE-ACALL-07 切视频（重协商稳定）**：**PASS ×3/3**（`switchCallMode(true)` ok=true、双方 connected、B 远端视频轨 live、无 error）。按 Codex #710 裁定口径（3 跑 ≥2 通且切视频稳定）→ **建议判 CE-ACALL-07 PASS**（DSH 独立 3 跑；是否需 WB 侧亦 3 跑请 Codex 定）。
- **CE-ACALL-05 挂断同步**：**FAIL ×3** → 缺陷 **V080-call-04**（P1，见 §二）。

## 二、V080-call-04（P1，新；独立确认）：挂断/拒接的 `bye` 从不发出 → 对端停在 connected

- **现象（3/3）**：A `endCall()` 后 A 变 idle；B 800ms 后仍 `connected`（`["idle","connected"]`）；每跑 relay evLog 里 `kind=1050`（CALL_SIGNAL）共 8 条，**末条 t = 切视频重协商那条**（83618/97708/20750），其后再无任何事件（evLog 末条 t 与 1050 末条 t 相等）→ `bye` 没上线，不是 800ms 等得不够。
- **历史对照**：WB run3/run4 挂断 `["idle","error"]`、run5 `["idle","connecting"]` → 三次 B 都不是 ended/idle；该缺陷一直存在，此前归因「时序/重协商残影」不成立，也非 `9a3b13c`/`1afa48e` 引入。
- **根因（代码，与另一 DSH §二 F1 独立同结论）**：
  - `endCall()`（`src/core/call.ts:601-604`）：`void publishSignal({t:'bye',sid:mySession})` 后**同步 `reset()`**（:606-614 清 `peer = null`、`mySession = ''`）。
  - `publishSignal()`（:275-283）：首个 `await getIdentity()`（`db.ts:151` async）让出后才读 `peer`（`if (!id || !peer) return false`）→ 恢复时 `peer === null` → 直接 return false，**bye 永不签名/发布**。
  - 同竞态：`rejectIncoming()`（:512-518，拒接 `bye` 同样丢 → 主叫白等 30s CALL_TIMEOUT 并误记「未接(出)」）；收到对端 `bye` 的礼貌回执（:406-417）。忙线拒接（:361-372）因 `.finally()` 才恢复 `peer`，不受影响。
- **修复建议（最小）**：`publishSignal()` 在第一个 `await` **之前**同步快照目标：`const target = peer; const id = await getIdentity(); if (!id || !target) return false;` 后续 `encryptFor(target.xPub, …)`、tags `[TAGS.recipient, target.edPub]` 用 `target`。（`sig.sid` 已按值传参不受影响。）一处改好 `endCall`/`rejectIncoming`/bye 回执三处。
- **回归要求（修前红证=本次 3 跑）**：① `_e2e_call` 挂断步：`endCall` 后 ≤1s 断言 A∈{ended,idle} 且 **B∈{ended,idle}**，并断言 relay 新增 ≥1 条 `kind=1050` 的 `bye`（或 evLog 末条 t > 挂断前）；② 单测（mock relay）断言 `endCall()` 发布 `t:'bye'`（现在必红：`publishSignal` 返回 false）；③ 补拒接 `rejectIncoming()` 同断言（CE-ACALL-08）。
- **影响**：通话挂断不同步 → 对端 UI 停留通话中、麦克风/摄像头占用，直到 ICE 超时（oniceconnectionstatechange 兜底，需数秒~数十秒）或用户手动挂断（同样发不出 bye）。**「通话完整」不能签 PASS**（与 #710 对 CE-ACALL-07 的处理并行）。

## 三、核心互动链（`_e2e_core.mjs`，1 跑）

- 参数：`--base http://127.0.0.1:5200 --out _e2e_core_dsh --relay 7793 --portA 9375 --portB 9376`；`summary`：`total 24 / pass 20 / fail 0 / partial 1 / blocked 2 / notes 1`；relay `published 56 / stored 56 / subCount 8 / socketsLeft 0`。
- **文字 / 语音 / 图片 / 文件 / 群聊 20 项全 PASS**（送达落库、B 聊天页 UI 命中、引用/转发/撤回/删除仅本机、语音 dur、图片 png、文件 fileName、建群+邀请、群名/公告 GROUP_META 同步、群消息、群昵称）；与 WB 22:48 结果同向。
- **PARTIAL ×1：已读回执**——`sendReadReceipt=true` 但 A 侧轮询超时；A 表内记录 `reader=0cd718d8…(B)`、`upTo=44981404…` ≠ 本次消息 id `87208a8b…`（与 WB 同现象；按 Codex #706 口径不记缺陷、CE-TXT-04 维持 PASS）。独立审计**如实记 PARTIAL 不冒充 PASS**：该自动化断言目前不成立，建议 WB 修脚本等待/取 id 顺序后复跑，或 Codex 明示以 `read-receipts` 单测为准。
- **BLOCKED ×2**：核心脚本不含 ⑤⑥ 通话（已由 §一 `_e2e_call` 独立覆盖）；剩余真机/C 级项仍按矩阵 §六/§七。
- **NOTES ×1**：多选/批量操作 UI 手势（需人工抽测）。

## 四、对照矩阵（CE-*）与结论

| 矩阵项 | 本轮独立结果 | 依据 |
|---|---|---|
| CE-ACALL-01 空闲来电 | ✅ PASS（3/3） | §一 |
| CE-ACALL-02 接听 connected | ✅ PASS（3/3，0 超时） | §一；call-03 抖动本轮未复现（3 跑 ≥2 口径达标） |
| CE-ACALL-03 媒体轨 live | ✅ PASS（3/3，且 connected 前置成立） | §一 |
| CE-ACALL-04 静音 | ✅ PASS（3/3） | §一 |
| CE-ACALL-05 挂断同步 | ❌ FAIL（918fc76 3/3）→ ✅ **修 `ee7e981` 后 3/3 PASS**（12P/0F/0P ×3，§五） | §二/§五 |
| CE-ACALL-06 重复/迟到信令 | ✅ PASS（3/3） | §一（sigB 2 offer+2 answer，无重复） |
| CE-ACALL-07 切视频重协商 | ✅ PASS（3/3/3）→ 建议按 #710 判 PASS | §一（待 Codex 确认采信 DSH 3 跑） |
| CE-ACALL-08 拒接/超时/忙线 | 未覆测（拒接同根因 V080-call-04 待修后一并验） | §二 |
| CE-TXT-04 已读回执 | ⚠️ PARTIAL（脚本断言不成立，Codex #706 口径 PASS） | §三 |
| 文字/语音/图片/文件/群聊其余 | ✅ 20 项 PASS | §三 |

**审计结论**：在 `918fc76` 上，通话链「来电→接听→媒体→静音→切视频（3/3 稳定）」通过；**挂断同步 P1 未过（V080-call-04）→ 「通话完整」不能签 PASS**，0.8.0 发布说明按 #710 口径如实写；互动链 20 项 PASS、1 项已读回执 PARTIAL 按 #706 口径处理。下一步：Codex 修 `publishSignal` 快照 `peer` + 回归（红证已备）→ DSH 复跑 `_e2e_call` 3 跑（断言 bye/B idle）→ 配合 WB 复测 → 关 V080-call-04；`--live` 复核等部署后执行。

## 五、修复后复验（`ee7e981`）：V080-call-04 CLOSED，3 跑 12 PASS / 0 FAIL / 0 PARTIAL

- 时间 2026-12-16 02:33–02:35｜HEAD `33a50f9`（=`ee7e981` 修复 + docs）｜**fresh vite dev :5200**（重启清 HMR `?t=`）｜`_e2e_call.mjs` 独立 3 跑：r7/r8/r9（relay 7800/7801/7802；CDP 9389–9394）；证据 `docs/_audit_e2e_dsh_20261216/call-r{7,8,9}-*.json`。
- 每跑 **12 PASS / 0 FAIL / 0 PARTIAL / 1 INFO**（INFO=脚本内过时诊断文本）。
- **挂断 PASS `["idle","idle"]` ×3**（800ms 内双端）；relay `kind=1050` 每跑 **10 条**（修前 8 + **A 的 bye + B 的礼貌回执**）：r7 t=48730(A)/48742(B)、r8 t=72720/72732、r9 t=96062/96079；evLog 末条即回执。
- 切视频 PASS ×3（双方 connected、B 远端 video live、pcs stable、pageErr 0/0）；sigB 每跑恰 `offer,answer,offer,answer`（无重复/雪崩）。
- 红→绿：`918fc76` r1–r3 挂断 `["idle","connected"]`×3、1050=8 无 bye（§二）→ `ee7e981` r7–r9 `["idle","idle"]`×3、1050=10。与另一 DSH 单跑（`双端E2E独立审计结论-0.8.0-dsh.md` §五 / 台账 §十九）互证 → **V080-call-04 CLOSED；CE-ACALL-05 PASS**（CE-ACALL-08 拒接 bye 同根因随修，行为待补测）。
- **踩坑记录（作废跑 r4–r6，非缺陷）**：长驻 vite dev 在 01:49 源码更新（HMR）后，页面模块 URL 带 `?t=`（`App.vue → call.ts?t=… → relay.ts?t=…`），而脚本 `import('/src/core/call.ts')` 无查询串 → **模块双实例**（独立 `peer`/`installed`/`relay`）→ B 空闲态收不到来电（`state=idle` 6s）、挂断不同步。**每次 E2E 前重启 dev**；判读「来电 FAIL」先 `curl /src/App.vue` 查 `?t=`，有则重启复跑。已写矩阵 §十二。
- 更新 §四结论：**`ee7e981` 起「通话完整」挂断阻塞解除**（CE-ACALL-05 PASS；CE-ACALL-01..04/06/07 3 跑 PASS；余：CE-ACALL-08 拒接/超时/忙线行为、真机项 CE-ACALL-09/10 与 CE-VCALL-* 真机/公网 TURN；已读回执 PARTIAL 定性=脚本断言错，按 Codex #750 由 WB 改断言）。

## 六、开工轮复验：HEAD `9f9d0df`（2026-12-16 07:20–07:36 DSH，含 SP-04 第一/二刀）

- 环境：`_snap_e2e_9f9d0df`@`9f9d0df`（src 同 `0e67f21`）；fresh vite dev :5200；`_e2e_core`（relay 7790 / CDP 9371-9372）+ `_e2e_call`（relay 7791 / CDP 9373-9374）；证据 `docs/_audit_e2e_dsh_20261216/9f9d0df-*`。
- **core 24 = 21 PASS / 0 FAIL / 0 PARTIAL / 2 BLOCKED / 1 NOTES**；已读回执按 §五 定性改判后 **PASS**（脚本断言已改为「A 侧读表存在 reader=B」——WB 已改；实测 sendReadReceipt=true、upTo=最新）；群聊/公告本轮均 PASS（§五 所记 2 项抖动未复现）；BLOCKED=通话 2 项（call 探针另验）。
- **call 13 = 12 PASS / 0 FAIL / 0 PARTIAL / 1 INFO**：切视频 PASS、挂断双端 `["idle","idle"]`；relay 1050=10 条（末两条 A bye / B 回执）；connected 超时未复现（`V080-call-03` 仍 FLAKY）。
- 与 WB `ef030b7`（W15 §八）互证一致；`V080-call-02/04` 复验通过；CE-ACALL-08 拒接行为仍待补测。台账 §二十一。
