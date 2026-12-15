# NoChat known-flaky 测试清单（DSH · 2026-12-15，随 0.7.2 门禁建立）

> 目的：区分「负载/时序造成的偶发红」与「真回归」。**判读顺序：单跑失败文件 → 仍红则加 `--testTimeout=30000` → 仍红才是回归（返修）**。
> 门禁跑法：`node node_modules/vitest/vitest.mjs run --maxWorkers=2`（`vite.config` 自 84860b9 起 `testTimeout=30000`）。

| 文件 / 用例 | 表现 | 根因判断 | 处置 | 最近观察 |
| --- | --- | --- | --- | --- |
| `src/tests/handoff-sas.test.ts` G03（SAS 绑定，截获真机事件只换签名者） | 并发下偶发 `expected 1 got 0` | 断言级时序偶发（非本次改动；文件 12-13 后未改） | 先单跑；绿则记 flaky 继续，不阻塞发布；每周若再发→开单查 SAS 绑定实现 | 84860b9 全量 1 次失败；单跑 **12/12 两次全绿**（5.5s/4.9s） |
| `src/tests/meet-media.test.ts` 3 条（MEET-35 真分片发送/接收/缺片） | 5s 默认超时（最慢 4200ms，贴边） | 单条重（32KiB 分片+加解密），5s 太紧 | R1 已把全局 testTimeout 提到 30s；仍建议用例第三参显式 20–30s | R1 后未复现 |
| `src/tests/routes.test.ts` 锁守卫用例 | 5s 超时（满载时） | 5s 默认超时 + 并发 | R1 30s 后未复现；遇到先单跑 | D1 满载出现过 |
| `src/tests/multi-device.test.ts` T12（DEVICE_ANNOUNCE→回 snapshot） | 偶发 pendingSyncOps/snapshot 计数时序 | 广播/回快照时序 | 单跑复验；绿则 flaky | R1 后未复现 |
| `src/tests/nc-suffix.test.ts` | 2 条 5s 超时（历史满载） | 5s 默认超时 + 并发 | R1 后未复现 | D1 满载出现过 |
| `src/tests/intro.test.ts` | 超时 + removeIntro 未清（历史满载） | 5s 默认超时 + 时序 | R1 后未复现 | 12-15 14:00 并发全量 |
| `src/tests/handoff-crypto.test.ts` | 偶发 5s 超时（历史满载） | 5s 默认超时 + 并发 | R1 后未复现 | D1 满载出现过 |

## 规则
1. 出现上表用例失败：先单跑该文件；绿 → 记 flaky（群里报一句「X 属 known-flaky，单跑绿」）继续；仍红 → 当回归处理，立即返修并更新本表。
2. 不在上表的失败：一律先当回归，单跑+加时后再定性。
3. 新增 flaky：由发现者追加一行（文件/用例、表现、根因、处置、最近观察），并在提交信息里注明。
4. 全量门禁：空闲 + `--maxWorkers=2`；并发满载的全量红不作为发布依据（0.7.2 教训，见 `判例-NoChat-0.7.2发版与测试假红-20261215.md`）。
