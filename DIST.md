# NoChat 抗封与自传播指南（DIST）

> 一句话：**GitHub 账号没了、仓库下架了、官网打不开了，NoChat 照样活。**
> 因为 NoChat 没有「官方版本」——统一的是协议，不是某个软件、某个账号、某台服务器。
> 任何一个 fork、任何一个镜像、任何一个离线种子，都是完整的 NoChat。

---

## 为什么封不掉

NoChat 把四样东西彻底分开了，封掉任何一个都不影响另外三个：

| 东西 | 存在哪 | 封一个账号能拿走吗 |
|---|---|---|
| **身份**（你的号、通讯录） | 只在你自己的设备里 | 拿不走 |
| **好友关系 / 聊天** | 靠签名名片 + 公开转话站传递 | 拿不走，转话站随时能换 |
| **软件本身**（这个 App） | 任何人 fork 一份就是一份完整 App | 封掉一个，还有无数个 |
| **离线提醒节点** | 每个在线用户/设备都可运行推送节点，可替换、可自建、多节点互备 | 封掉一个，还有无数个 |

加好友的二维码里**只有你的签名名片，没有部署地址**。所以：
- 我在 GitHub 主站，你在别人 fork 的镜像——**照样能互相添加**；
- 我用离线 HTML，你在某个网站——**照样能互相添加**；
- 链接里指向哪个地址，只决定「去哪下载这个 App」，不决定「能不能加好友」。

（已用测试锁定：见 `src/tests/fork-interop.test.ts`。）

---

## 一、普通用户：拿到 App 的三条路

哪条顺手走哪条，都是同一个 NoChat：

1. **任一在线镜像**：任何一个 fork 者部署出来的网址，打开就能用。
2. **离线种子（最抗封）**：别人直接把 `nochat-seed.html` 这一个文件发给你（微信 / AirDrop / 蓝牙 / NFC / U 盘都行），**不用联网**，双击用浏览器打开就是完整的 NoChat。
3. **自己构建**：clone 任意一份源码，`pnpm install && pnpm build`，本地起服务或直接打包种子。

>  recommending：每个人都存一份 `nochat-seed.html` 在手机/网盘里。哪天所有网站都没了，大家把这个文件互相发一下，NoChat 就又活了。

---

## 二、我想给别人一份 App（人传人）

### 方式 A：发离线种子（推荐，完全不依赖网络）

```bash
pnpm install
pnpm build:seed          # 产出 nochat-seed.html（单个文件，约 1MB）
```

把 `nochat-seed.html` 发给对方，对方双击打开即用。
**注意**：`file://` 打开时没有 PWA 安装/推送（浏览器限制），但加好友、聊天、加密、离线种子自带的全部功能都在。长期使用建议对方再落到任一在线镜像。

### 方式 B：自己搭一个镜像（5 分钟）

把 `dist/` 目录放到任意静态托管即可，例如：
- GitHub Pages（你的 fork）
- Gitee Pages / Cloudflare Pages / Netlify / Vercel
- 自己的 NAS / 内网服务器
- IPFS（`ipfs add -r dist/`）

```
pnpm build   # 产物在 dist/
把 dist/ 整个目录上传即可，base 是相对路径，放哪层目录都能跑。
```

---

## 三、Fork 者须知（保持互通的最低要求）

只要**底层一样**，所有 fork 的用户就能互相添加。最低要求：

1. **不要改协议**：事件 kind、签名/加密格式、名片结构保持原样（见 `src/core/types.ts`、`events.ts`、`crypto.ts`）。改了就和你我他不通了。
2. **不要往二维码/名片里塞部署地址**：邀请码只放签名名片（`inviteUrl`）。
3. **转话站用公开的**：默认转话站列表保持一致；用户自己能改，但别绑死。
4. **升级只提示、不强制装应用**：应用版本更新只提示、由用户决定，绝不自动重装/覆盖数据。Service Worker 缓存可用 autoUpdate 自动刷新（只是让老用户看到新界面，不等于强制升级应用）。
5. **不绑定官方中心推送服务**：离线提醒必须由可替换、可自建的用户节点完成；fork 不得写死项目方的推送地址。节点只处理零内容提醒元数据，不读正文。

允许随便改：UI、文案、配色、图标、功能扩展——只要协议不变，就还是同一个 NoChat。

---

## 离线推送能力说明（硬需求与平台边界）

聊天工具必须有离线提醒。PWA 关闭后 WebSocket 必然断开，但 NoChat 的离线推送链路不依赖官方中心服务：每个在线用户/设备都可以运行推送节点，替离线用户向浏览器 Push 服务代发零内容提醒；节点只看得到事件类型、事件 ID、TTL 和送达元数据，不读正文、昵称或群名。用户打开应用后再从中继补拉事件并解密。节点可替换、可自建、多节点互备；至少需要一位在线节点完成代发。

- **网页开着**：授权后通过 WebSocket 收到事件并本地提醒，点提醒回到应用。
- **PWA 关闭后的桌面 Chrome / Edge、Android Chrome、iOS 16.4+ 主屏 PWA**：通过用户节点互备 + Web Push 唤醒 Service Worker，通知只显示「你有新消息」；点击后打开应用补拉。
- **大陆标准安卓浏览器**：缺少可用厂商 Push 通道时，Web Push 通常不可用；需使用原生壳 + 厂商推送，或由好友/自建节点提供替代提醒路径。必须在 UI 中如实告知，不得把可选项伪装成已成功。
- **iOS Safari 标签页**：不支持主屏 PWA 的 Web Push 条件；需添加到主屏，标签页场景应明确提示边界。
- **隐私边界**：离线提醒不显示正文，不把消息内容、通讯录、群名交给推送节点；没有官方中心推送服务，任何节点掉线都由其他节点接替。

> 节点列表与发现地址必须跟随当前访问域名或由用户手动配置，不得写死唯一地址；fork 与镜像之间应能各自运行用户节点并继续互通。

---

## 维护者：部署流程标准化

两条发布线彼此独立，缺任一条 NoChat 都能活：

- **`gh-dist` 分支**：网站构建产物（`dist/`），GitHub Pages 从这条分支出在线版。
- **`main` 分支**：源码 + 文档，任何人 clone 都能自己构建、自己 fork。

统一入口脚本放在项目目录之外（`C:\Users\dongk\ego\nochat-deploy.ps1`），**绝不写进会被推送的项目文件**——避免把发布 token 带进公开仓库：

```powershell
# 只做前置检查（项目/token/产物齐全），不真的发
powershell.exe -NoProfile -ExecutionPolicy Bypass -File nochat-deploy.ps1 check
powershell.exe -NoProfile -ExecutionPolicy Bypass -File nochat-deploy.ps1 dist   # 发 gh-dist
powershell.exe -NoProfile -ExecutionPolicy Bypass -File nochat-deploy.ps1 src    # 发 main
powershell.exe -NoProfile -ExecutionPolicy Bypass -File nochat-deploy.ps1 all    # 先 src 后 dist
```

发布前必须：构建 `pnpm build && pnpm build:seed`、`pnpm test` 全绿、递增 `public/version.json`。token 优先读环境变量 `NOCHAT_GH_TOKEN`，否则从既有部署脚本读取。

> 部署脚本只在本地跑，GitHub 只是众多镜像之一。哪天这个账号没了，别人 clone `main`、或拿离线种子，一样能把 NoChat 继续跑下去。

---

## 四、专业名词对照（给看到代码的人）

- 「转话站」= relay，只传密文的公开中继，看不到内容、随时能换。
- 「恢复码」= 12 个词，你的身份本身，丢了就找不回通讯录。
- 「号」= 由密钥派生的身份，没有手机号、没有注册、没有账号系统。

---

## 五、抗封自检清单

- [ ] 保存了一份 `nochat-seed.html` 到手机 + 网盘
- [ ] 知道至少一个非 GitHub 的在线镜像
- [ ] 好友之间已互相通过离线种子或 fork 镜像加过（验证互通）
- [ ] fork 时没有改动协议字段

> 没有主人，就没有「被关掉」这回事。有人愿意跑，NoChat 就还在。
