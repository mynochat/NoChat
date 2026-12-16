# NoChat 桌面托盘壳（Windows / macOS）

网页 / PWA 的窗口右上角 × 由浏览器/系统控制，页面无法拦截，所以关窗就断网。本目录提供 Electron 托盘壳：

- **点右上角 × → 隐藏到右下角系统托盘，通讯保持在线**（页面与 WebSocket 不销毁，`backgroundThrottling:false`）。
- 托盘单击 / 双击恢复窗口；托盘右键菜单：打开 NoChat、开机自动启动（托盘常驻）、退出 NoChat（会离线）。
- 默认加载线上 `https://mynochat.github.io/NoChat/`，可用环境变量 `NOCHAT_URL` 指向本地（如 `http://127.0.0.1:5220/`）。

## 运行

```powershell
cd F:\软件开发\NoChat.worktrees\integration\desktop
npm install
npm start
```

## 打包（后续）

`electron-builder` 可打 Windows 安装包 / macOS dmg（需相应系统签名与商店/开发者账号时再配置）。