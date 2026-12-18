# NoChat 用户推送节点（0.8.0）

这是**用户自己或好友运行**的服务点，不是官方中心，也不是必须依赖的单一服务。

每个 NoChat 用户既是消息接收点，也是分发点和中继点。任何人都可以在自己的电脑、NAS 或服务器上运行这个节点，为自己和互相信任的好友提供“有人给你发消息了”的离线提醒。多位好友节点可以同时运行、互为备用，任何一个节点停机都不会让通讯中断；中继网络仍然负责密文和路由标签。

## 隐私硬边界

节点只处理提醒元数据：

- 只接收 `PUSH_HINT(1004)`：`接收者公钥 + 原事件 ID + 类型 + TTL`
- 只向浏览器/系统 Push 服务发送：`{ v: 1, type, eventIds, ttl }`
- 不读取、不保存、不转发消息正文、昵称、群名、通讯录或任何可解密内容
- 授权订阅 `WAKE_GRANT(1037)` 使用节点 X25519 公钥加密，内容只有 `endpoint/keys/deviceId/有效期`

浏览器厂商或系统的 Push 服务是 OS 级通道，无法绕开；但经过本节点的 payload 是零内容提示，锁屏通知不会泄露消息。

## 安装与配置

需要 Node.js 20+。

```powershell
cd push-node
npm install --no-package-lock
Copy-Item config.example.json config.json
```

编辑 `config.json`：

- `seedHex`：用户自己的 12 字节身份种子，必须替换为真实值；示例里的全零种子不是身份。
- `name`：节点名称，会写进公告事件。
- `deviceId`：本节点设备号。
- `relays`：至少一条 `wss://` 中继，建议填多条。
- `dataDir`：本地数据目录，默认 `./data`。
- `vapidSubject`：VAPID 联系方式，可用占位邮箱。
- `sinceSeconds`：启动回溯窗口，默认 7 天。

私钥与授权只保存在本地：

- `data/vapid.json`：P-256 VAPID 公钥/私钥，私钥仅本机持有。
- `data/grants.json`：已授权的 owner、deviceId、Web Push endpoint 与有效期。

不要把 `data/` 提交到仓库或发给别人。

## 命令

```powershell
# 发布 PUSH_NODE_ANNOUNCE(1026)，告诉好友有这个提醒节点
node index.mjs announce

# 常驻运行：监听授权和推送提示
node index.mjs run

# 查看本机已授权的 owner、设备和过期时间
node index.mjs list

# 不联网的本地自检
node test-smoke.mjs
```

`run` 启动后：

1. 订阅 `WAKE_GRANT(1037) #p=节点公钥`；
2. 收到好友签名的授权后，用节点 X25519 私钥解密并保存 grant；
3. 动态改为订阅 `PUSH_HINT(1004) #p=已授权 owner`；
4. 收到提示后按 grant 发送零内容 Web Push；来电固定高优先级、TTL 30 秒；
5. `404/410` 自动清理失效订阅，过期 grant 定期清理，事件 ID 去重。

## 与好友协作

- 用户可把公告事件里的 `pubkey/xpub/vapidPublicKey/relays` 发给好友。
- 好友设备用自己的身份私钥签发 `WAKE_GRANT`，用节点 xpub 加密 Web Push 订阅信息。
- 节点不要求好友交出身份码、聊天记录或消息内容。
- 可同时信任多个好友节点；每个节点独立保存 grant，独立提醒。

## 平台边界

- Web Push 在 iOS 16.4+ 且添加到主屏后可用；iOS Safari 标签页通常不可用。
- 国内标准安卓浏览器普遍没有可用的 Web Push；这类设备只能“打开应用时提醒”。
- 桌面 Chrome/Edge、Android Chrome 通常可用。
- 关闭 PWA 后 WebSocket 会断，这是正常现象；节点只负责唤醒通知，消息正文仍需打开应用后从中继补拉。

## 离线 smoke

`test-smoke.mjs` 不联网、不创建仓库内的数据文件，验证：

1. 12 字节种子派生与主项目一致；
2. VAPID P-256 密钥本地生成；
3. WAKE_GRANT 验签和 X25519 + AES-GCM 解密；
4. 推送负载零内容白名单；
5. PUSH_HINT 来电 TTL 与事件 ID 去重；
6. 404/410 失效订阅清理；
7. 过期 grant 拒绝与清理。