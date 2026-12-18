# NoChat PWA 消息通知 · 调研与解决方案

> 日期：2026-12-14 ｜ 口径修订：2026-12-18（老板最新裁决）｜ 调研人：Codex  
> 问题：NoChat 是浏览器 PWA，不经应用商店。用户在后台/锁屏/杀页面时，收到文字、语音、好友请求、语音/视频来电都必须能提醒。
>
> **最高口径**：离线推送是聊天工具的硬需求；不允许官方中心推送服务。每个在线用户/设备都是数据接收点、分发点和中继点，可运行推送节点替其他用户代发零内容提醒。

---

## 一、先说结论（30 秒版）

1. **离线推送是硬需求**：聊天工具必须能在 PWA 关闭后提醒用户。页面 JS 调用 `showNotification()` 只在页面活着时有效；PWA 关闭后 WebSocket 必然断开，必须走 **Web Push（RFC 8030）**，由在线用户节点代发零内容信号，浏览器唤醒 Service Worker 显示通知，用户打开应用后再从中继补拉。
2. **平台能力不同，不能假装全平台一致**：桌面 Chrome/Edge/Firefox、Android Chrome、iOS 16.4+ 主屏 PWA 支持 Web Push；iOS Safari 标签页不支持；大陆标准安卓浏览器在无可用 GMS/厂商通道时需原生壳 + 厂商推送或好友节点方案补齐。
3. **厂商 Push Service 是操作系统级通道，但推送 payload 必须零内容**：NoChat 只发送事件类型、事件 ID、TTL 和必要送达元数据，不发送正文、昵称、群名或通讯录；提醒文案由本地 Service Worker 生成。
4. **不允许官方中心推送服务**：每个在线用户/设备都可以运行推送节点，免费替其他用户代发提醒；节点可自建、可替换、多节点互备，至少一位在线节点即可接力。没有人能借推送节点审内容、封账号或制造单点故障。
5. **来电提醒不等于后台全屏接听**：PWA 平台无法后台自动弹全屏接听界面。来电事件触发高优先级、30 秒 TTL 的零内容推送，通知只显示「你有新通话邀请」；点击后打开 PWA 进入接听界面，30 秒内未点击按未接来电处理。原生壳可另行评估系统来电页，但必须如实标注平台差异。

---

## 二、现状诊断：为什么现在收不到

`src/stores/app.ts` 中的 `notifyNewMessage()`：

```
消息到达 → 页面里的 relay WebSocket onEvent → 页面 JS 调 reg.showNotification()
```

这条链路的每个环节都在**页面进程**里：

| 环节 | iOS PWA 后台 | 安卓 Chrome PWA 后台 | 桌面浏览器后台 |
|---|---|---|---|
| 页面 JS 运行 | ❌ 约 30 秒内挂起 | ❌ 数分钟后冻结 | ⚠️ 视系统策略 |
| WebSocket 保活 | ❌ 断开 | ⚠️ 短时间可活 | ⚠️ 不稳定 |
| `showNotification` 能否执行 | ❌ | ❌ | ⚠️ |

所以现状是：**前台横幅正常（v1.1 已做），后台/锁屏基本全盲**。修 UI 没用，必须换通道。

---

## 三、平台能力矩阵（2026-12 实测生态）

| 能力 | iOS Safari 标签页 | iOS 16.4+ 主屏 PWA | Android Chrome | 大陆标准安卓浏览器 | 桌面 Chrome/Edge/Firefox |
|---|---|---|---|---|---|
| Web Push（RFC 8030） | ❌ | ✅（必须添加到主屏幕） | ✅ | ⚠️ 无 GMS 时通常不可用；需原生壳 + 厂商推送或好友节点方案 | ✅ |
| 通知权限 | 不适用 | 设置→该 PWA→通知 | 系统弹窗 | 取决于浏览器/厂商通道 | 站点弹窗 |
| 挂起后唤醒 SW 收 push | ❌ | ✅ | ✅ | ⚠️ 需替代路径 | ✅ |
| 推送内容加密 | 不适用 | ✅ RFC 8291 | ✅ | 由替代路径保证零内容 | ✅ |
| 通知点击聚焦 PWA | 不适用 | ✅（单实例） | ✅ | 由替代路径决定 | ✅ |
| 通知按钮（accept/decline） | ❌ | ❌ | ✅ | 由替代路径决定 | ✅ |
| 后台自动弹全屏来电界面 | ❌ | ❌ | ❌ | ❌ | ❌ |
| 应用图标角标（Badge API） | ❌ | ⚠️ iOS 支持有限 | ✅ | 由替代路径决定 | ✅ |
| 通知声音 | 不适用 | 系统统一 | 可自定义 | 由替代路径决定 | 可自定义 |
| Critical Alerts（穿透静音） | ❌ | ❌ | ❌ | ❌ | ❌ |

**结论**：离线推送是硬需求，但实现方式必须按平台能力如实降级；来电"点击后接听"是 PWA 的统一上限。大陆标准安卓浏览器必须原生壳/厂商推送或好友节点方案，不能写成"已支持"。

---

## 四、GitHub 调研清单

按相关度排序：

| 项目 | Stars | 是什么 | 对 NoChat 的价值 |
|---|---|---|---|
| [binwiederhier/ntfy](https://github.com/binwiederhier/ntfy) | 20k+ | 自托管 HTTP pub-sub 通知服务，有 Web/安卓/iOS 客户端 | 成熟参考；但其 web 端通知要明文过 ntfy 服务器（自托管可控），架构与 NoChat 不完全对口 |
| [nostra-chat/nostr-webpush-relay](https://github.com/nostra-chat/nostr-webpush-relay) | 新 | **Nostr 生态 Web Push 网关**：浏览器注册 `(pubkey, endpoint, keys)`，网关监听中继 NIP-17 gift-wrap，转发 Web Push | 与 NoChat 场景几乎完全对口；AGPL-3.0 + pre-alpha，适合参考设计而非直接依赖 |
| [ikuradon/nostr-push](https://github.com/ikuradon/nostr-push) | 新 | **NIP-WP 草案**：Nostr Web Push 网关互操作规范（注册 API、payload、网关发现、诊断状态），含参考实现（gateway+SW+SDK） | 最完整的协议设计文档，可直接借鉴其安全模型；draft 状态 |
| [saiday/kukuroo](https://github.com/saiday/kukuroo) | 137 | Cloudflare Worker 自托管 Web Push，基于 **Declarative Web Push**（Safari 18.5+ 独有，绕过厂商推送服务） | 前沿方向：iOS 18.4+ 才可用且仅 Safari，不适合做主方案，可关注 |
| [kosmigramma/appleshouter](https://github.com/kosmigramma/appleshouter) | 224 | iOS PWA/Web App 推送方案 | 备选参考 |
| [damus-io/notepush](https://github.com/damus-io/notepush) | 14 | Damus 的 Nostr 推送中继（APNs only） | 证明"中继+网关"模式已被主流 Nostr 客户端采用 |
| [vitorpamplona/amethyst-push-notif-server](https://github.com/vitorpamplona/amethyst-push-notif-server) | 4 | Amethyst 的 Nostr 事件推送服务器 | 同上 |

**关键佐证**：Damus（Nostr 生态最大客户端之一）、Amethyst 都采用"独立推送网关"模式，说明这条路在同类去中心化 E2EE IM 里是已被验证的主流做法。

---

## 五、推荐架构

### 5.1 总体图

```
┌──────────┐  ①E2EE消息   ┌────────┐  ②PUSH_HINT  ┌──────────────────┐
│ 发送方PWA │ ───────────→ │  中继  │ ───────────→ │ 在线用户推送节点  │
└──────────┘               └────────┘              │ 任何人可运行/替换 │
                                 ↑ ④打开后补拉     └────────┬─────────┘
                                 │                          │ ③Web Push 零内容
                         ┌───────┴────────┐                 ↓
                         │ 接收方浏览器 PWA │ ← ⑤点击通知  ┌─────────────┐
                         │ SW 显示通用提醒 │               │ Apple/Google │
                         └────────────────┘               │ 推送服务器    │
                                                          └─────────────┘
```

1. 发送方把 E2EE 消息发到中继，并广播零内容 `PUSH_HINT(1004)`；原始消息内容不进入推送通道。
2. 每个在线用户/设备都可运行推送节点；节点按用户配置监听相关中继与 `PUSH_HINT`，可自建、可替换、多节点互备。
3. 推送节点**不解密**，只按事件 ID 去重后把"有一个某类型的事件"推给注册浏览器。
4. 浏览器推送服务器（Apple/Google/Mozilla）只透传零内容 payload，看不到正文、昵称、群名或通讯录。
5. 设备在挂起状态下唤醒 NoChat Service Worker 显示通用通知；PWA 关闭时 WebSocket 仍断开，不承担常驻收发。
6. 用户点击通知 → PWA 打开/聚焦 → 从中继按事件 ID 补拉 → 本机解密 → 路由到对应会话。
### 5.2 零内容通知（隐私关键决策）

**推送 payload 里只放类型、事件 ID、TTL 和协议版本，不放任何明文**：

```json
{
  "v": 1,
  "type": "dm" | "friend-request" | "intro" | "hello" | "meet-msg" | "call",
  "eventIds": ["<hex>", "..."],
  "ttl": 30
}
```

- 通知栏文案由 SW 用本地 i18n 生成：「你有一条新消息」「有人想加你为好友」「你有新通话邀请」——**不显示正文、昵称、群名或联系人身份**。
- 锁屏泄露 = 0：锁屏只有通用提醒，正文永远在打开 App 后从中继补拉并解密。
- 推送节点不知道内容：它只处理零内容提醒元数据和投递状态，不得读取或转发消息正文。
### 5.3 各消息类型的通知策略

| 类型 | 事件 kind | 推送策略 | 通知文案（SW 生成） | 点击去向 |
|---|---|---|---|---|
| 文字/图片/语音消息 | 1001 DM | 普通 Urgency，tag=`msg-<对方pub>` 合并同类 | 「你有一条新消息」 | `/chat/<对方>` |
| 好友请求 | 1006 | 普通 | 「有人想加你为好友」 | `/requests` |
| 好友通过 | 1007 | 普通 | 「对方通过了你的好友请求」 | `/messages` |
| 好友介绍 | 1060 | 普通 | 「有人给你介绍了一位朋友」 | `/requests?tab=intros` |
| 共同好友请求（含 digest） | 1006 | 同上 | 同上 | 同上 |
| 遇见招呼 | 1063 | 普通 | 「有人在遇见跟你打招呼」 | `/meet/hellos` |
| 遇见临时消息 | 1001（p=临时身份） | 普通 | 「遇见里有一条新消息」 | `/meet/chat/<tempPub>` |
| **语音来电** | 1050 (offer, audio) | **高 Urgency + TTL 30s**，sound 开 | 「你有新通话邀请」 | `/call/<pub>?incoming=1` |
| **视频来电** | 1050 (offer, video) | 同上 | 「你有新通话邀请」 | 同上 + `video=1` |

合并规则：同一会话 10 秒内多条只弹一条并更新计数；不同类型分 tag。通知文案不得包含发送者昵称、正文、群名。
### 5.4 来电链路（重点难点）

PWA 后台无法自动弹接听界面，设计成「通知即门铃」：

1. 在线用户推送节点识别 `kind=1050` 或零内容来电提示 → 发 `Urgency: high, TTL: 30` 的推送（超时未送达自动作废，不留陈旧来电）。
2. SW `push` 事件里把来电事件 ID 存入 IndexedDB（来电暂存箱），不存昵称、视频标记或正文。
3. 通知显示 2 个动作（安卓/桌面有按钮；iOS 只有点击通知本体），文案统一为「你有新通话邀请」。
4. 用户点击 → `notificationclick` → `clients.openWindow/focus` → SW `postMessage` 通知页面处理暂存来电。
5. 页面若在 30s 内处理 → 正常振铃/接听界面；超过 → 标记「未接来电」，进 App 后在消息列表显示一条系统提示。
6. 发送方沿用现有 15 秒等待逻辑 + 可在 UI 提示「对方可能不在手机旁」。

**给用户的预期管理**（建议写进设置页文案）：「iPhone 上必须把 NoChat 添加到主屏幕并允许通知；提醒不显示来电人姓名，点击通知后需要 1~2 秒进入通话。大陆标准安卓浏览器需原生壳/厂商推送或好友节点替代路径。」
### 5.5 前置条件（必须改的一处）

`vite-plugin-pwa` 目前用 `generateSW` 模式（自动生成 sw.js），**无法自定义 push 事件处理**。必须切换到 **`injectManifest`** 模式：自己维护 `src/sw.ts`，把 precache 清单注入进去。这是 Phase 1 的第一项工作，影响面可控（只换 SW 生成方式，业务代码不动）。

---

## 六、隐私与安全分析

| 参与方 | 能看到什么 | 看不到什么 |
|---|---|---|
| 中继（现状已有） | 密文、发送者 pubkey、接收者 pubkey、时间 | 明文（E2EE） |
| **用户推送节点（可替换）** | 事件类型、事件 ID、TTL、投递时间与必要可达性元数据 | 正文、昵称、群名、通讯录、身份种子 |
| 厂商推送服务器（OS 级通道） | endpoint、零内容 payload、时序、TTL/Urgency | 任何明文；通知文案由本地 SW 生成 |
| 其他用户节点 | 仅自己参与转发的提醒元数据 | 不读正文，不替用户做主 |

风险与对策：
- **禁止官方中心推送服务**：不允许任何单一节点掌握全部用户的推送关系或成为唯一路径。节点和中继一样可自建、可多开、可替换；NoChat UI 提供节点发现与用户配置，默认不得写死项目方地址。
- **单节点元数据暴露面**：单个在线节点只能看到自己参与转发的提醒元数据。多节点互备降低单点可见性与单点失败风险；节点不得记录消息内容或通讯录。
- **endpoint 是设备标识**：泄露 endpoint 只能被推垃圾通知，不能读消息；节点对单 pubkey 限制订阅数（如 10 个设备）。
- **订阅注册鉴权**：参考 NIP-98 思路——注册请求携带用户私钥对请求 URL 的签名事件，节点验证「这个 pubkey 本人」才能绑定 endpoint。防止恶意者替别人注册/顶号。
- **撤销**：关闭通知时 DELETE 订阅；推送失败返回 404/410 时自动清理（业界标准做法）。
- **许可注意**：`nostra-chat/nostr-webpush-relay` 是 AGPL-3.0，直接复用代码会传染；建议**只参考其协议设计**，节点实现自研或明确接受 AGPL 后再合并。
## 七、实施计划（建议按平台补齐）

### Phase 1 · 离线提醒基础链路

1. Service Worker 自建 `push` / `notificationclick` / `postMessage` 处理，只接收 `{v,type,eventIds,ttl}`。
2. 客户端：通知权限引导（iOS 必须"添加到主屏幕"，大陆标准安卓浏览器必须说明平台限制）+ `pushManager.subscribe` + 节点注册/退订。
3. 用户推送节点：提供 `/info`、`/healthz`、`PUT|DELETE /subscription/:pubkey`、`/test`；监听用户配置的中继与 `PUSH_HINT`，按事件 ID 去重，零内容投递。
4. 设置页提供节点发现/用户配置、订阅诊断、测试推送；不得显示官方中心节点地址，不得把浏览器权限 granted 伪装成离线推送成功。
5. 验收必须包含"至少一位在线节点 → 关闭接收方 PWA → 发送方发消息 → 系统通知出现 → 点击后补拉到正文"。

### Phase 2 · 来电提醒与多节点互备

1. 节点对来电提示走高 Urgency + 30s TTL。
2. SW 来电暂存箱只保存事件 ID、类型、TTL、时间，不保存昵称或视频标记。
3. 多个用户节点可同时在线并去重；任一节点下线不影响提醒可达。
4. 未接来电在打开应用后按本地记录生成系统提示。
5. PWA 不宣称后台自动全屏接听；原生壳能力另行验收。

### Phase 3 · 平台补齐与生态增强

- 节点地址发现：同源 `/.well-known/nochat-push` 或用户手填，不得写死唯一域名。
- 大陆标准安卓浏览器：原生壳 + 厂商推送（FCM/厂商通道）或好友节点替代路径；无可用通道时 UI 明示"仅打开应用时提醒"。
- iOS 原生壳：APNs key、推送 entitlements、后台模式与静默推送 + 本地通知，待外部账号与证书条件确认后实施。
- 关注 NIP-WP 草案与 Declarative Web Push，作为可替换实现路径，不改变零内容与去中心化边界。
## 八、用户侧使用说明（写给产品/Lead）

1. **iPhone/iPad（16.4+）**：Safari 打开 NoChat → 分享 → 添加到主屏幕 → 从主屏幕图标打开 → 允许通知。Safari 标签页不能获得主屏 PWA 的 Web Push 能力，必须明示。
2. **Android Chrome**：安装应用并允许通知；有可用系统 Push 通道时可直接收到零内容提醒。
3. **大陆标准安卓浏览器**：无 GMS/厂商通道时 Web Push 通常不可用；应使用原生壳 + 厂商推送，或由好友/自建节点提供替代提醒路径。没有可用路径时只能显示"仅打开应用时提醒"，不得假装后台推送成功。
4. **桌面**：浏览器安装图标 → 允许通知；关闭 PWA 后由在线用户节点代发提醒。
5. 通知只显示「你有一条新消息」「你有新通话邀请」等通用文案，不显示正文——这是有意设计，锁屏不泄露隐私。
6. 离线提醒至少需要一个在线用户节点；节点可自建、可替换、多节点互备，没有官方中心推送服务。
7. 来电提醒依赖通知点击，不能后台自动弹接听界面——这是 PWA 的共同限制，原生壳也不要在未接线前宣称支持。
## 九、调研信息源

- nostr-webpush-relay：`https://github.com/nostra-chat/nostr-webpush-relay`（协议文档 `docs/PROTOCOL.md`）
- ikuradon/nostr-push 及 NIP-WP 草案：`https://github.com/ikuradon/nostr-push`（`spec/NIP-WP.md`）
- ntfy：`https://github.com/binwiederhier/ntfy`
- kukuroo / Declarative Web Push：`https://github.com/saiday/kukuroo`、`https://webkit.org/blog/16535/meet-declarative-web-push/`
- RFC 8030（推送协议）、RFC 8291（payload 加密）、RFC 8292（VAPID）
- Damus notepush：`https://github.com/damus-io/notepush`；Amethyst push：`https://github.com/vitorpamplona/amethyst-push-notif-server`

---

## 十、已裁决口径（覆盖旧决策点）

| 决策点 | 最新裁决 | 执行要求 |
|---|---|---|
| 是否保留“无离线推送” | 已否决 | 离线推送是聊天工具硬需求；所有旧文案与判例不得再作为验收依据 |
| 官方中心推送网关 | 禁止 | 不允许项目方或任何单一机构成为唯一推送中心；用户节点可自建、可替换、多节点互备 |
| 推送 payload | 零内容 | 只含事件类型、事件 ID、TTL、协议版本与必要送达元数据；无正文、昵称、群名 |
| 国内标准安卓支持 | 必须补齐或明示边界 | 原生壳/厂商推送或好友节点方案；无路径时明确提示，不得静默失败 |
| 用户服务点模型 | 老板已裁决 | 每个用户既是数据接收点，也是分发点和中继点；在线设备免费为其他用户转发零内容提醒 |
