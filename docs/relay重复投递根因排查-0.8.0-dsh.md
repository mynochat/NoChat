# relay 层「重复订阅 / 多 socket」根因排查（#698，0.8.0 通话 P1 配套）

- 任务：#698 Codex 指派「排查 relay.configure 重复订阅/多 socket（WorkBuddy 观察 subCount=6）」｜执行：DSH｜只读排查，未改 src/测试。
- 代码基线：`F:\软件开发\NoChat.worktrees\integration` @ `3baca83`（call.ts ev.id 去重已落）。
- 证据：`F:\AI智能体团队\程序员小T\_e2e_call\relaylog.json`（reqs/evLog）、`_e2e_call.mjs`（导航点）、`_e2e_call\siglog-A.json`/`siglog-B.json`、`src/core/relay.ts` / `src/core/call.ts` / `src/core/call-group.ts`。

## 1. 结论（先给答案）

1. **没有找到「一页多 socket」的代码路径**：`relay` 是单例（`relay.ts:835`），`configure()`（:383-417）/`connect()`（:421）/`reconnect()`（:428）最终都走 `connectOne()`，入口有 `if (this.sockets.has(r.url)) return`（:442）守卫；`onopen` 每条 socket 只发一条 `['REQ','nochat-sub',...]`（:490）。同一 URL 同一时刻只有一个 socket、一条主订阅。
2. **真正缺的是 relay 层的「事件 id 去重」**：`accept()`（relay.ts:713-719）只做 `fromWireEvent → verifyEvent → handlers.forEach`，**没有 ev.id 去重**。→ ①中继按 `since=7d` 重放历史（每次 REQ 都重放存量）；②N 个中继各投一次；两者都会让每个 handler 把同一事件处理 N 次。目前各业务各自去重：chat（clientId/id 三重）、群（GroupSignalDedupe）、call（3baca83 的 ev.id 有界 Set）。**建议在 relay 层加统一的 ev.id 有界去重（如 LRU 2048），call.ts 的去重保留作兜底。**
3. **relaylog 的 4 条 `nochat-sub` 不是「重复订阅」**：是 4 次页面加载（每页 2 次，见 §2），不是一页多 socket，也不是 configure 重复发 REQ。
4. **另一个 configure 缺陷（顺带发现）**：`configure()` 只在**新建** socket 时发 REQ；对已 OPEN 的 socket，`authors/areas/extraRecipients` 变了**不会重发**过滤条件（relaylog 里 nf=2→nf=3 的差异只出现在新 socket 上）。→ 新增联系人/群后，旧连接要等重连才能收到新作者的 profile/群消息。建议：过滤器变更时，对已 OPEN socket 发 `CLOSE nochat-sub` + 新 subId 的 REQ（或直接复用同一 subId 再发 REQ，由中继覆盖），并把当前过滤器序列化为签名做比较，签名相同则不发。

## 2. 证据链（为什么 4 条 REQ = 4 次页面加载）

`relaylog.json` requsts：
```
{ sid: 'nochat-sub', t: 28970, nf: 2, probe: false }
{ sid: 'nochat-sub', t: 31137, nf: 2, probe: false }
{ sid: 'nochat-sub', t: 33265, nf: 3, probe: false }
{ sid: 'nochat-sub', t: 34547, nf: 3, probe: false }
```
`_e2e_call.mjs` 的导航点：
- `setup(h)`（:100-107）：`navTo(h,'/install')` → 注入 relay-vault → `navTo(h,'/messages')`。每个页面 = 1 次 socket + 1 条 `nochat-sub`；
- `:129` `await navTo(A,'/messages'); await navTo(B,'/messages')` = 每页再 1 次 socket + 1 条 `nochat-sub`。

→ 每页 2 次加载 = 2 条 REQ，两页共 **4 条**，与 relaylog 完全对上。
`nf`（filters 数）2→3 也对得上：setup 时还没加好友（`authors=[]` → 2 条 filter：收件人 + 群）；`:129` 重新加载时联系人已就绪（`authors=[好友]` → 多 1 条 profile filter）→ 3 条。**这恰好证明「configure 换过滤器 → 只有新 socket 才带新过滤条件」这条缺陷。**

`subCount=6` 是 `_e2e_core.mjs` 的**全局 REQ 计数**（:44 每收到一条 REQ `subCount++`），不是「一页订阅数」；同一次运行里还含 probe / queryOnce 等 REQ。把它当「每页多 socket」是误读。

## 3. 与「B 在 ~300ms 内处理 4 次 offer」的关系

- siglog-B：27.722 / 27.926 / 28.020 / 28.225 四次 `setRemote(offer)`；而 siglog-A 只有 1 次 `setLocal(offer)`（27.376）→ B 侧是**同一条 offer 事件被处理了 4 次**。3baca83 的 ev.id 去重在入口挡住了后 3 次 → 修复方向正确。
- **投递 4 次的路径本次没有直接证据**：relaylog 只有 REQ 记录（没有「EVENT 投递给哪个 socket/sub」的记录）。本地 mock relay（`_e2e_call.mjs` :38-58）对一条匹配事件在一条订阅上只发一次；所以要么 B 当时有多条匹配订阅（多 subId），要么同一事件被「REQ 重放 + 实时广播」两条路径各发了一次，要么是两次页面加载重叠期旧 socket 未关闭。**建议 WorkBuddy 在 mock relay 里为每条 REQ 记录 `{sockId, sid, evId, ts}` 的投递日志（或在 relay.ts accept 入口临时计数重复 id），一次复跑就能定死。**
- 另注：页面重载会清空 call.ts 的内存 `seenCallSignalIds` → 重载后收到的重放 offer 会重新处理。若要更彻底，可在 relay 层把去重表持久化（sessionStorage）或对「非当前 sid 的迟到 offer」直接忽略。

## 4. 建议的修法（给 Codex）

1. `relay.ts accept()`：加统一有界 ev.id 去重（Map/Set + FIFO/LRU 2048；`verifyEvent` 通过后记 id；重复直接 return）。全局覆盖 chat/group/call/好友/设备/备份等所有 handler，防中继重放与多中继重复投递。
2. `configure()`：过滤器（myPub/authors/areas/extraRecipients）签名变化时，对已 OPEN socket 重发 REQ（CLOSE 旧 subId 或复用同一 subId）；签名不变不发，避免每次 configure 都刷 REQ。
3. `probeAll()` 的 `__probe_*` REQ 不影响业务订阅；但 `queryOnce` 用同一 subId 多次调用会互相 CLOSE（:702-710），若去重后还有重复处理，再查这里。
4. 保留 3baca83 的 call.ts 去重（兜底 + 语义层：只处理当前 sid），不要在完成 1 后删。

## 5. 复验方法（改后）

- 同脚本复跑：看 `relaylog.reqs` 仍是 4 条（= 页面加载数）且 siglog-B 只剩 1 次 offer/1 次 answer；relaylog 加投递日志后确认每条事件每个 socket 只投 1 次。
- 单页多次 `configure`（同签名）应**不产生新 socket、不发新 REQ**；过滤器变更后应恰好 1 次新 REQ。
- 以 4 中继（含 1 个正常重放历史的中继）复测：同一事件只允许进 handler 一次（可在 relay 层加临时计数器或单测断言）。
