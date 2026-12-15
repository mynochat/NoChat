# SP-04 bootstrap 构成拆解（DSH，2026-12-16 07:2x，HEAD 9f9d0df / 0e67f21 后）

工具：`docs/_bundle_breakdown.mjs`（`vite.build({write:false})` → 读 Rollup `output[].modules` 的 `renderedLength`/code，逐模块 gzip）。用法 `node docs/_bundle_breakdown.mjs`。
对象 chunk：`assets/bootstrap-1vgccoi4.js`，**820,064 B（minified），gz 269.0KB**，152 个模块。

## 校准（重要：比例看，绝对值高估）
- 模块 renderedLength 之和 = **1,411,639 B**（大于 chunk 820,064 B，约 1.72×；逐模块 code 是 minify 前文本）。
- 逐模块 gz 之和 = **411.9KB**，chunk gz = 269.0KB（1.53×）。
- ⇒ 逐模块数字只用于**排序/占比**，不能当真实 gz 贡献。按占比折算：某类占模块 gz 和的 x% → 真实 gz ≈ 269.0 × x%。

## Top 25（模块 raw / 模块 gz / 占模块 gz 和）
| 模块 | raw | 模块 gz | 占比 |
|---|---|---|---|
| @vue/runtime-core | 136.8KB | 31.4KB | 7.6% |
| i18n/locales/en.ts | 80.5KB | 21.9KB | 5.3% |
| core/vendor/nacl-fast.es5.js | 60.5KB | 13.3KB | 3.2% |
| i18n/locales/zh-TW.ts | 54.0KB | 24.5KB | 5.9% |
| i18n/locales/zh-CN.ts | 53.9KB | 24.8KB | 6.0% |
| @vue/reactivity | 45.1KB | 9.8KB | 2.4% |
| vue-router | 44.1KB | 10.9KB | 2.6% |
| core/meet.ts | 34.6KB | 7.5KB | 1.8% |
| @vue/runtime-dom | 33.2KB | 8.9KB | 2.2% |
| views/MessagesView.vue | 26.7KB | 5.0KB | 1.2% |
| views/CircleView.vue | 25.3KB | 5.7KB | 1.4% |
| core/relay.ts | 25.1KB | 8.6KB | 2.1% |
| core/call-group.ts | 24.3KB | 6.7KB | 1.6% |
| core/chat.ts | 23.8KB | 5.4KB | 1.3% |
| stores/app.ts | 23.5KB | 5.9KB | 1.4% |
| @capacitor/core | 23.4KB | 5.9KB | 1.4% |
| @noble/curves/abstract/weierstrass | 21.9KB | 6.7KB | 1.6% |
| i18n/locales/de.ts | 21.6KB | 7.0KB | 1.7% |
| i18n/locales/fr.ts | 21.5KB | 7.0KB | 1.7% |
| App.vue | 21.5KB | 6.7KB | 1.6% |
| i18n/locales/pt.ts | 21.2KB | 6.9KB | 1.7% |
| i18n/locales/es.ts | 21.1KB | 6.9KB | 1.7% |
| i18n/locales/ru.ts | 21.0KB | 7.8KB | 1.9% |
| core/group.ts | 20.7KB | 4.9KB | 1.2% |
| router.ts | 19.7KB | 5.1KB | 1.2% |

**10 个语言包合计 338,170 B raw（24.0% of 模块 raw）、121.8KB 模块 gz（29.6% of 模块 gz）**：
zh-CN 24.8 · zh-TW 24.5 · en 21.9 · ru 7.8 · ja 7.6 · ko 7.4 · de 7.0 · fr 7.0 · pt 6.9 · es 6.9（模块 gz KB）。

## 推算（按占比折算，非实测）
- 语言包真实 gz 贡献 ≈ 269 × 29.6% ≈ **76KB gz**。
- 只留 zh-CN（其余 9 个懒加载，约占语言包字节 82%）→ 省 ≈ **62KB gz** → bootstrap ≈ **207KB gz**。
- **距 ≤150KB 还差 ≈57KB gz**，须从其他模块再砍：
  - views：MessagesView 5.0 + CircleView 5.7（`AppListPane.vue` 静态 import，vite 警告「dynamic import will not move module into another chunk」）≈ 折算 7KB gz；
  - core/meet 7.5 + relay 8.6 + call-group 6.7 ≈ 模块 gz 22.8（折算 15KB gz）；
  - nacl-fast 13.3（折算 8.7）、@noble/curves 6.7（折算 4.4）、@capacitor/core 5.9（折算 3.9）。
  - 即：语言包（≈62）+ views（≈7）+ meet/relay/call-group（≈15）+ 加密库按需（≈13）→ 约 −97KB gz，bootstrap ≈ 172KB；再往下需动 stores/app、App.vue、router 等启动必需模块，风险升高。

## 给拆包的可执行建议
1. `src/i18n/index.ts` 现在静态 import 10 个 locale（L23-32）并建 `messages` 映射；改成只静态 zh-CN，其余 9 个 `await import()` 按 `setLocale` 触发。**注意 `checkI18nIntegrity()` 在 `src/i18n/index.ts` L202 定义，它要遍历全部语言**——若它或 `messages` 映射留在 bootstrap 静态图里，9 个包仍会被打包进 bootstrap；须让自检走动态 import（它只在 tests/设置页用：`acceptance-contract.test.ts`、`i18n.test.ts`）。
2. `setLocale(next)` 目前同步（L177）；懒加载后需要 async（或 setLocale 先落 locale ref、字典到位后替换 `currentMessages`，短暂回落 zh-CN 要可接受）。`localeSource`/`currentMessages` 语义保持。
3. `AppListPane.vue` 静态 import MessagesView/CircleView/ContactsView 会导致路由懒加载失效（vite 已警告）——改 async 组件或把列表项改图标/骨架，可再省 ~7KB gz。
4. 加密库：启动建身份/加解密是否必需 `nacl-fast` 全量？若冷启只用 ed25519 可考虑 `@noble/ed25519` 级别替代（Codex 定，风险自评）。
