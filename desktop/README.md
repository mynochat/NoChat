# NoChat Windows 桌面版（Electron 托盘壳）

安装包内的 NoChat 前端随程序一起打包，不依赖线上页面；安装后从桌面或开始菜单打开，关闭窗口不会退出，而是隐藏到系统托盘继续保持在线上。

## 行为

- 点窗口右上角 **×**：隐藏到系统托盘，聊天连接与消息接收不中断；有新消息或来电时弹出本机 Windows 系统通知，点击通知唤起窗口并进入对应会话。
- 托盘单击 / 双击：恢复主窗口。
- 托盘右键：打开 NoChat、开机自动启动（托盘常驻）、发现新版本后的“立即重启并升级”、退出 NoChat。
- 选择「退出 NoChat」或关机后进程结束，此时没有云端推送服务，重新打开程序后才会继续接收。
- 默认从安装包内的 `app-dist` 目录加载前端，进入已安装态；本地回环服务只监听 `127.0.0.1`。

## 下载镜像

- 品牌页主按钮指向 Gitee 国内高速镜像：`https://gitee.com/dkj8/nochat-app/releases/download/v<版本>/NoChat-<版本>-Setup-x64.exe`。
- GitHub Pages 只保留轻量更新清单 `downloads/latest.yml`，不放 84 MB 安装包；品牌页下载和自动更新都走 Gitee 高速镜像。
- 2026-12-19 实测 0.8.3 安装包：GitHub Pages 单连接约 90–110 KB/s；Gitee 镜像整包约 40 秒（约 2.0 MB/s），且整包 SHA-256 校验一致。0.8.14 起不再把安装包发布到 GitHub Pages。

## 自动升级（无需重新安装）

- 桌面版使用 `electron-updater` 的通用静态源，启动 8 秒后检查一次，之后每 30 分钟检查 `https://mynochat.github.io/NoChat/downloads/latest.yml`。
- `latest.yml` 是小文件，留在 GitHub Pages；其中安装包地址由 `stage:win` 改写为 Gitee 镜像的绝对 URL，因此自动更新也从高速镜像下载。
- 发现新版本后自动在后台下载并校验，无需用户再打开下载页或运行安装包。
- 以下任一情况会自动静默安装新版本并重启：
  1. 窗口已隐藏到托盘且当前不在通话中（约 1 分钟内自动执行）；
  2. 用户点击系统通知或托盘菜单里的“立即重启并升级”；
  3. 用户退出 NoChat（`autoInstallOnAppQuit`）。
- 安装完成后自动重新打开 NoChat，保留本机身份与聊天数据（安装目录内的数据不受影响）。

## 开发运行

先在仓库根目录构建前端，再进入 `desktop/`：

```powershell
pnpm build
cd desktop
npm install
npm run smoke   # 无界面冒烟检查：页面挂载 + 桌面通知桥
npm start
```

## 构建并准备发布产物

```powershell
# 仓库根目录
pnpm build
cd desktop
npm run dist:win
```

- `dist:win`：生成 NSIS x64 安装包、blockmap 和 `latest.yml`。
- 先把 `release/NoChat-<版本>-Setup-x64.exe` 与同名 `.exe.blockmap` 上传到 Gitee 仓库 `dkj8/nochat-app` 的 `v<版本>` Release，文件名保持不变。
- 再执行 `npm run stage:win`：只把 `latest.yml` 复制到根目录 `dist/downloads/`，并把其中的安装包 URL 改写为 Gitee 高速镜像绝对地址；`.exe` 与 `.blockmap` 留在 Gitee Release。
- 产物：`desktop/release/NoChat-<版本>-Setup-x64.exe`。
- 当前安装包未做商业代码签名；Windows SmartScreen 可能提示“未知发布者”，选择“更多信息 → 仍要运行”即可。正式分发前建议配置代码签名证书。

## 发布新版时的自动更新流程

1. 同步提升根目录与 `desktop/package.json` 的版本号，运行 `node scripts/sync-version.mjs`。
2. 在根目录执行 `pnpm build`，进入 `desktop/` 执行 `npm run dist:win`。
3. 把安装包和同名 `.blockmap` 上传到 Gitee `dkj8/nochat-app` 的 `v<版本>` Release（可使用品牌页高速下载同款地址规则）。
4. 执行 `npm run stage:win` 生成 `dist/downloads/latest.yml`（安装包地址已指向 Gitee，GitHub Pages 不存大安装包），再把 `dist/` 推到 `mc/gh-dist`。
5. 已安装桌面版会自动读取 `downloads/latest.yml`，从 Gitee 后台下载、静默安装并重启，用户无需再次安装。

