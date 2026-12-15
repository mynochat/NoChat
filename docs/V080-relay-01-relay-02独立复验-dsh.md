# V080-relay-01 / relay-02 独立复验（DSH）——发现 relay-01 修复「形同虚设」

- 时间：2026-12-16 00:20（Asia/Shanghai）｜执行：DSH（只写 docs/，未改 src/测试）
- 基线：`d65b1f9`（V080-relay-02）+ `00d5cfd`（V080-relay-01）+ `9a3b13c`（ev.id 去重）
- 复验脚本：`docs/relay-v080-独立复验.test.ts`（**行为级**，FakeWS 真跑 `RelayClient`）
  运行：`node node_modules\vitest\vitest.mjs run "docs/relay-v080-独立复验.test.ts" --maxWorkers=2`
- 结果：**2 passed | 1 failed**；失败项 = 「同签名重复 configure（跨秒）→ 不发新 REQ」→ 实得 **2 条 REQ**（期望 1）。

## 1. 结论

| 验收点（Codex #723 口径） | 结果 | 证据 |
|---|---|---|
| 过滤器变更恰好 1 次 REQ | ✅ PASS | `CLOSE nochat-sub` + 1 条 `REQ`，filters 含新作者，**无新 socket**（instances 仍 1） |
| 签名不变不发新 REQ/新 socket（同一次 configure 同秒） | ✅ 同秒成立 | 构造上 `sig === subscriptionSig` 早退 |
| **签名不变（跨秒）不发新 REQ** | ❌ **FAIL** | 等 1.1s 后再 `configure(相同参数)` → 多出 `CLOSE+REQ`（reqs 1→**2**） |
| 4 中继同 ev.id 只投一次 | ✅ PASS | 4 socket open 后同帧 `EVENT` 各推一次 → 常驻 handler 收到 **1** 次 |
| 实时收过的 ev 再 queryOnce 仍可取到（relay-02） | ✅ PASS | `queryOnce` 回调收到 1 次，常驻 handler 不再增加（仍 1） |

## 2. 失败项根因（relay.ts 行号，基线 d65b1f9）

1. `configure()` 每次调用都重算订阅起始时间：`this.since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 7`（relay.ts:418）。
2. `buildSubFilters()`（:449-462）把 `since` 写进每个 filter 对象（`since: this.since`）。
3. `refreshSubscriptionsIfChanged()`（:465-479）用 `JSON.stringify(filters)` 当签名（`subscriptionSig`）并比较。
4. → **只要两次 configure 不在同一秒，`since` 差 1 秒，签名必然不同 → 早退失效 → 对所有已 OPEN socket 发 `CLOSE nochat-sub` + `REQ nochat-sub`（从 now-7d 重新全量重放）**。
5. `connectOne()` 的 `onopen` 也把当时的 filters 写进 `subscriptionSig`（:518-520）；因此连上后只要 `configureRelay()` 再被调用（跨秒）就再触发一次重放。

**为什么只在真机才炸**：Codex 的回归 `src/tests/relay-sub-refresh.test.ts` 是 `readFileSync` 的**字符串断言**（`expect(src).toContain(...)`），只证明源码里有这些字样，**根本没执行 `configure()` 两次**，所以漏掉了「跨秒」这一必然发生的现实（两次 configure 不可能都在同一秒内）。这正属矩阵 §三 防假 PASS 第 1 类。

**现实调用频率**（`src/stores/app.ts`）：`configureRelay()` 在 init、relaySeed bootstrap 后、加好友/接受好友（:304/:392）等用户动作后都会调用 → 每次用户操作后所有中继**重新下发 7 天历史**。

**后果**：
- 中继带宽/存储读放大；每次重放都要过 `verifyEvent`（BIP340 验签，CPU）；
- `rawHandlers`（`queryOnce`，V080-relay-02 新增旁路）**不受 ev.id 去重限制** → 正在进行的 `queryOnce`（group-meta / nc-lookup / circle 等）会收到这次 7 天重放的全部事件 → 多余回调与误判风险（这是 9a3b13c 之后新引入的旁路副作用，需一并考虑）；
- UI 侧因 9a3b13c 去重不会再重复处理（所以会不会立刻炸看不出来），问题被「掩盖」而非修复。

## 3. 修复建议（给 Codex，二选一，推荐 A）

- **A. 签名剔除 since**：`refreshSubscriptionsIfChanged()` 与 `onopen` 用「不含 `since` 的过滤器」比较签名（`filters.map(({since, ...rest}) => rest)`，或 `JSON.stringify([recipients, authors, areas, kinds])`）；真正发 REQ 时仍带当前 `since`。→ 签名不变=真不变，`since` 仍随时间自然平移。
- **B. since 稳定化**：`configure()` 里改成 `this.since ||= Math.floor(Date.now()/1000) - 7d`（只在首配或显式 backfill 时更新）；这样签名天然稳定。
- 补**行为级**回归（不是 grep）：把 `docs/relay-v080-独立复验.test.ts` 的前两条搬进 `src/tests/`（FakeWS 模式同 `relay-ack.test.ts`），第 1 条用 `await sleep(1100)` 或 `vi.setSystemTime(+2000)` 制造跨秒。
- 顺带小疵：`acceptedEventIds` 是**模块级** Set（跨 `RelayClient` 实例共享），单例下无碍；若将来多客户端实例/单测并行会互相压制，建议收紧成实例字段（或不改，注明）。

## 4. 复跑命令与期望

```
cd F:\软件开发\NoChat.worktrees\integration
node node_modules\vitest\vitest.mjs run "docs/relay-v080-独立复验.test.ts" --maxWorkers=2
# 修复后应 3 passed；当前 2 passed | 1 failed（同签名跨秒 → reqs=2）
```

修好后再按 #723 清单复跑 `3baca83+9a3b13c+d65b1f9` 的 call-02/03（WorkBuddy 3 跑），我做独立重跑 + 抽样复核。

## 5. 附：本文件之前的 relay-01/02 判断（更新）

- 00d5cfd（relay-01）**行为上**：过滤器真变更场景正确（1 次 CLOSE+REQ、不新建 socket）；**但**「签名不变不发」在跨秒条件下不成立 → 记 **V080-relay-01 未闭环（复验不通过）**，建议维持 OPEN，修法见 §3。
- d65b1f9（relay-02）**行为通过**：queryOnce 可收到实时已收过的事件（rawHandlers 旁路）。建议同时补断言「rawHandlers 不应收到被丢弃的重复内容额外触发」—— 目前 rawHandlers 对**每个** accept 的 EVENT 都回调（不分 subId），与既有行为一致，不新增缺陷，但重放放大时是放大器（见 §2 后果）。

## 6. 二次复验（Codex `1afa48e`，2026-12-16 00:45）→ **PASS，V080-relay-01 可关闭**

- 修复内容：`configure()` 的 `since` 只用 `if (!this.since)` 初算一次（relay.ts:415 区）；新增 `subSignature(filters)` 把每个 filter 的 `since` 置 0 再比较（:465 区）；`refreshSubscriptionsIfChanged()` 与 `onopen` 都用 `subSignature`（:522）。→ 时间窗不再进入签名。
- 复跑（同一脚本，同一断言）：`node node_modules\vitest\vitest.mjs run "docs/relay-v080-独立复验.test.ts" --maxWorkers=2` → **3 passed (3)**；1 failed 的那条（同签名跨秒）现在 reqs 保持 1。
- 扩展复跑：`relay-v080-behavior` + `relay-sub-refresh` + `relay-ack` + `relay-pool` + `relay-smart` + `relay-resilience` + `relay-quarantine` + 本独立脚本 → **8 files / 56 tests 全绿**（7.95s）。Codex 已把行为级回归入仓（`src/tests/relay-v080-behavior.test.ts`，3 条）。
- 结论：**V080-relay-01 复验通过，可 CLOSED**（00d5cfd + 1afa48e 两次修复合并计）；V080-relay-02（d65b1f9）行为通过。
- 残留提示（P3，不阻塞）：`since` 只在实例首次 configure 时算一次，长期不刷新页面时重放窗口会随时间增长（e.g. 开 30 天后重连会重放 37 天）；建议在显式 `reconnect()`/「重新连接」时重算 `since`，或每次 onopen 时以「now-7d」为下限重算（注意不要进签名）。
- 小疵（沿用 §1 备注）：`acceptedEventIds` 仍为模块级 Set（跨 RelayClient 实例共享）。
