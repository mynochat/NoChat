# NoChat Push Gateway（0.8.0）

可自建、可替换的 Web Push 桥。只转发“有新消息”的零内容提醒，不接触消息正文、昵称、群名或通讯录。

## 启动

```bash
npm install
cp env.example .env
# 填入 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT
npm start
```

VAPID 密钥可用 `npx web-push generate-vapid-keys` 生成。不要把私钥提交到仓库。

## API

- `GET /info`：返回 VAPID 公钥和版本
- `GET /healthz`：健康检查
- `PUT /subscription/:pubkey`：注册浏览器订阅（NIP-98 风格签名鉴权）
- `DELETE /subscription/:pubkey`：删除订阅
- `POST /test`：向指定 pubkey 发送一条零内容测试推送

注册请求体必须包含 `endpoint`、`keys`、`pubkey`、`deviceId`、`relays`、`expiresAt`；`relays` 为空必须拒绝。

## 中继监听

网关通过 `RELAYS` 连接中继，订阅 `kind=1004` 的 PUSH_HINT 与用户 `#p` 事件。收到提示后只发送：

```json
{ "v": 1, "type": "dm", "eventIds": ["<event-id>"], "ttl": 30 }
```

任何内容字段都不允许进入推送 payload。
