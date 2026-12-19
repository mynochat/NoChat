# NoChat 0.8.5 UI 重设计整改文档：微信习惯对齐 + 全 SVG 图标

> 审计基线：`F:\软件开发\NoChat.worktrees\release-0.8.2`，分支 `release/0.8.5`。审计开始时工作树存在既有未提交改动；审计期间 HEAD 被外部提交更新到 `09f2892`（非本次操作），本审计未触碰源码。
> 审计方式：只读审阅 + 静态检索；本次交付只写本文件，不改 `src`，不提交 git。
> 目标：手机主体验无限接近微信；图标全部走 `NcIcon.vue` 线性 SVG；用户看不懂的说明文字隐藏；设置入口唯一；低版本 iPhone 身份/安装入口固定浅色；PWA 冷启动无白屏。

---

## 0. 硬约束与判定口径

1. **图标边界**：所有“图标位”（tab、按钮、列表头、状态、菜单、空态、返回、关闭、设备类型等）必须是 `NcIcon.vue` 渲染的 SVG；禁止 emoji、文字、CSS 伪元素字符当图标。消息正文/表情面板中的 emoji 是内容，不是图标，可保留；若产品口径升级为“全项目零 emoji 字符”，再把表情面板替换为 SVG 表情包资源。
2. **NcIcon 基线**：`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`stroke-width="1.8"`、`stroke-linecap="round"`、`stroke-linejoin="round"`、`aria-hidden="true"`。当前 `src/components/NcIcon.vue:53` 是 `1.6`，必须先改 `1.8`；同时删除 `src/styles/theme.css:1077` 的选中 tab `fill` 覆盖，保持线性风格。
3. **说明文字口径**：只保留一条 12 汉字身份码安全提示——**“身份码勿示人勿截图勿外传”**；其余“为什么/怎么用/这里不提供/点击xxx/换个关键词”等解释性文字全部隐藏。错误、失败、连接状态、权限状态、操作成功等必要反馈保留。
4. **设置入口口径**：三端唯一入口是 **我 → 设置**。语言、字体大小、外观只在设置页或其二级页管理。互助转话站强制默认开启，用户不可关闭，不显示任何开关。
5. **微信层级口径**：手机有 4 个底部 tab：消息、通讯录、发现、我；会话页与二/三级页隐藏 tabbar；右上角操作与返回标题遵循微信习惯。平板/PC 的主导航同样只保留这 4 个栏目，“遇见”退到“发现”内，“设置”退到“我”内。

---

## 1. 三端信息架构与微信对齐点

### 1.1 手机（< 768，单栏 + 底部 TabBar）

| 层级 | 目标结构 | 微信对齐点 |
|---|---|---|
| 一级 tab | 消息 / 通讯录 / 发现 / 我（顺序固定） | `AppMainLayout.vue` 的 `tabs` 已接近；但需补消息未读角标、隐藏二/三级页 tabbar |
| 消息 `/messages` | 顶栏标题 + 右上「搜索、+」；置顶“文件传输助手/给自己发消息”；会话按最后消息时间倒序；新的朋友不在此页 | 微信消息页右上角搜索与 +；置顶会话；长按会话出现“标为未读/删除该聊天” |
| 会话 `/chat/:id`、`/group/:id` | 返回显示上一级标题；标题居中；右上「…」进聊天详情；无 tabbar；输入栏语音/表情/+ | 微信会话页层级；长按气泡菜单；右上角聊天信息 |
| 通讯录 `/contacts` | 顶栏右上「+」；功能行“新的朋友 / 群聊”；好友按 A–Z 分组并显示右侧索引；点行进好友资料 | 微信通讯录；不在底部放“添加朋友”文字按钮 |
| 发现 `/circle` | 圈子（朋友圈位）/ 视频号 / 扫一扫 / 遇见，单列入口 | 微信“发现”页；“遇见”不再占一级 tab |
| 我 `/me` | 头像昵称卡 → 我的二维码 → 我的身份码 → 设置；其他设置类入口下沉到设置页 | 微信“我”页克制层级；设置只有这一处 |

### 1.2 平板（768–1023，两栏：列表 + 详情）

- 顶栏主导航收敛到 4 个：`消息 / 通讯录 / 发现 / 我`，与手机同序同名；删除 `遇见` 顶栏项与独立 `设置` 齿轮按钮（`AppMainLayout.vue:27,67-69`）。
- 列表列保留微信式行高、头像、未读角标；详情列是会话/联系人/设置二级页，返回带上一级标题。
- 搜索与 `+` 跟随当前列表栏目，不放在全局顶栏右侧乱堆；消息 tab 显示未读角标。
- 二/三级页不显示当前“设置高亮”与“我高亮”互斥的 hack（`AppMainLayout.vue:42`、`AppSideNav.vue:37-39`），因为设置页本身属于“我 → 设置”路径，可由“我”栏目承载高亮。

### 1.3 PC（≥1024，三栏：64 导轨 + 列表 + 详情 + 资料栏）

- 64 导轨只保留 4 个栏目：消息、通讯录、发现、我；删除底部独立设置按钮（`AppSideNav.vue:72-75`）和顶层“遇见”（`AppSideNav.vue:33`）。
- 设置入口移到“我”列表行（`MeNavList.vue:76-78` 已存在，保留为唯一入口）。
- 导轨消息图标保留未读数字角标（当前 `AppSideNav.vue:68` 已有，样式与手机/平板统一为 `99+`）。
- 右键/长按语义：列表行右键出现与手机长按一致的菜单；PC 用就近弹出菜单，不用底部抽屉。

---

## 2. 逐屏高优先级问题清单（20 条）

| # | 文件/行号 | 症状 | 改法（可执行） |
|---|---|---|---|
| 1 | `src/layouts/AppMainLayout.vue:23-36`；`src/layouts/AppSideNav.vue:29-35,72-75` | 平板/PC 出现 5 个导航项（消息/通讯录/发现/遇见/我）+ 独立设置齿轮，违背“底部 4 tab 与微信一致”和“设置入口唯一” | `quickTabs` 与 `items` 删除 `meet`、`设置` 两项；只留 4 栏目；“遇见”保留在 `DiscoverView.vue:13` 的发现列表里；设置只从 `/me` 的“设置”行进入 |
| 2 | `src/layouts/AppMainLayout.vue:20` | `hideTabbar` 只隐藏 `/chat/`、`/group/`；`/settings`、好友资料、二维码、请求页仍显示 tabbar，不像微信 push 页面 | 改为 `const hideTabbar = computed(() => !route.meta.tab)`，仅 `router.ts:156,158,162,167` 这 4 个根 tab 显示 tabbar |
| 3 | `src/layouts/AppMainLayout.vue:84-93`；`src/layouts/AppSideNav.vue:68` | 手机消息 tab、平板消息入口无未读角标；PC 有但样式独立 | 在 `.nc-tab` 内加 `<span class="nc-tab__badge">`，读 `store.unread` 汇总，>99 显示 `99+`；静音会话显示红点；三端共用 `.nc-badge` token |
| 4 | `src/components/NcIcon.vue:53`；`src/styles/theme.css:1077`；125 处内联 `<svg>` | 图标描边 1.6/1.7/1.8/2 混用；选中 tab 还有 `fill` 覆盖；不是统一线性 24 视框 | `NcIcon` 固定 `stroke-width=1.8`；删除 `fill` 覆盖；所有内联 `<svg>` 改为 `<NcIcon>`，见第 4 节清单 |
| 5 | `src/layouts/AppMainLayout.vue:63-64,89`；`src/layouts/AppSideNav.vue:65-66`；`src/views/DiscoverView.vue:29-38` | `circle`、`compass`、`image`、`play` 等图标 NcIcon 中没有，代码用裸 `<svg>` 顶替 | 按第 4.3 节新增 icon；模板统一 `NcIcon name="circle"` 等，不再写内联 path |
| 6 | `src/views/MessagesView.vue:197-213,363,382` | 消息页没有微信式右上「搜索/+」，反而在右下放蓝色悬浮 `＋`；搜索框常驻列表上方 | 顶栏加 `.nc-header__actions`：搜索 → `/search`，+ → 现有 `showMenu`；删除 `.nc-fab`；列表搜索框只在 `/search` 页出现 |
| 7 | `src/views/MessagesView.vue:216-309` | 会话按联系人/群组的数组顺序渲染而非最后消息时间；“新的朋友”混进消息列表；群头像用文字“群” | 会话按 `lastById[id].ts` 倒序；置顶项单独分组；删除消息页“新的朋友”行（通讯录已有）；群头像换 `users-round` |
| 8 | `src/views/MessagesView.vue:264-267` | 未接来电用 emoji `📹/📞`，并出现“点击回拨”说明文字 | 换 `NcIcon name="video-missed/phone-missed"`，保留“未接来电/对方未接听”状态；删“点击回拨” |
| 9 | `src/views/MessagesView.vue:201-207`；`src/i18n/locales/zh-CN.ts:786` | 转话站离线 banner 带“换一个转话站”按钮并跳 `/me`，暗示用户可改开关，与强制默认开启冲突 | 只保留状态“转话站离线 · 消息将排队补发”；删除按钮与 `msg.relay.switch` 文案；恢复入口不暴露 |
| 10 | `src/views/ContactsView.vue:147-154,204,224` | 通讯录无右上 `+`，右下是文字按钮“添加朋友”，不符合微信 | 顶栏右侧加 `NcIcon name="plus"` → `/add-friend/no`；删除 `.nc-contacts-fab` |
| 11 | `src/views/ContactsView.vue:174-198`；`src/i18n/locales/zh-CN.ts:838` | 通讯录无 A–Z 分组/右侧索引；空态有长说明“这里还不提供查找…” | 好友按首字母分组 + 右侧索引条；空态只留标题 + “添加第一位好友”按钮；删 `contacts.empty.desc` 展示 |
| 12 | `src/views/ContactsView.vue:55,80`；`src/views/ChatView.vue:566`；`src/views/SettingsView.vue:92` | 返回用硬编码 `router.push('/contacts')` 或只有箭头；删除/翻译确认用浏览器 `confirm` | 统一返回组件：左箭头 `NcIcon arrow-left` + 上一级标题，`router.back()`，无历史回退父路由；确认改自定义 action sheet |
| 13 | `src/views/MeView.vue:116-201` | “我”页塞了设置、账号与安全、隐私、我的设备、离线提醒、通知、转话站、关于，微信层级过重 | “我”页只留：头像卡、我的二维码、我的身份码、设置；账号/隐私/设备/通知/关于/网络状态全部下沉到 `/settings` |
| 14 | `src/views/MeView.vue:182-191`；`src/views/NetworkView.vue:51-71`；`src/i18n/locales/zh-CN.ts:350` | “转话站设置”入口仍挂在“我”页；网络页有重连按钮，文案仍像可配置 | 设置页新增只读“网络状态”行（连接状态 + 在线数），无开关；“重试”仅在离线状态出现，且不叫“设置”；不显示互助转话站任何开关 |
| 15 | `src/views/SettingsView.vue:87-99,129-179` | 语言入口两处（界面语言、翻译目标语言）+ 页内 chips 选择器；翻译同意用 `window.confirm` | 合并到 `/settings/language`：界面语言 + 翻译目标语言两组；设置页只显示当前值 `›`；同意弹层改自定义 sheet |
| 16 | `src/views/ChatView.vue:565-570` | 会话页右上无任何操作，进不去聊天详情；返回只有箭头 | 顶栏右侧加 `NcIcon name="more-horizontal"` → `/chat/:id/detail`；返回文案取父路由标题（消息/群聊） |
| 17 | `src/views/ChatView.vue:573,608,655,661,667,682,687,692,695,701,706,733-738` | 输入栏、文件、语音、设备、引用关闭等多处内联 SVG 与文字 `×` | 逐行换 NcIcon：bolt/check/file/download/play/x/mic/smile/plus-circle/image/paperclip/phone-device/tablet/monitor；删除文字 `×` |
| 18 | `src/views/ChatView.vue:724`；`src/layouts/AppDetailPane.vue:13`；`src/i18n/locales/zh-CN.ts:61,109,789-790,794,838,873` | 说明性文案过多：NcInfoTip 直传说明、占位说明、空态副文案、长身份码警告 | 隐藏所有解释；身份码安全提示统一为 12 汉字“身份码勿示人勿截图勿外传”；错误/状态文案保留 |
| 19 | `src/core/auto-defaults.ts:15-25` | `isAutoP2PEnabled()` 仍可能返回 `false`，`setAutoP2PEnabled()` 仍可写关闭值；不满足“强制默认开启、用户不可关闭” | 改为 `isAutoP2PEnabled(): Promise<boolean> { return true }`；移除或兼容保留但禁止任何 UI 调用；迁移历史 `false` 为 `true` |
| 20 | `index.html:23-33` vs `public/nochat-seed.html:23-27` | 主 HTML 有首屏主题引导脚本，离线种子页注释说有但脚本缺失；暗色用户冷启先白后暗 | 重新生成 `public/nochat-seed.html`，把 `dataset.theme` 引导脚本原样保留在样式前；静态壳背景跟随主题，禁止白屏帧 |

---

## 3. 全局交互规范

### 3.1 导航与返回

- 只有 4 个根 tab 显示底部 TabBar；任意二/三级页隐藏。
- 返回组件统一：`[arrow-left] 上一级标题`，点击 `router.back()`；无历史时回退到显式父路由。PC/平板详情区同样显示返回文案，不只裸箭头。
- tab 切换保留各列表滚动位置与搜索状态；重复点当前 tab 回到列表顶部（微信习惯）。
- 会话页、好友资料、设置、二维码、请求页均为 push 层级，不出现 tabbar 高亮歧义。

### 3.2 顶栏与按钮

- 一级页顶栏 54px、标题 18/600 居中；二级页 50px、标题 16/600 居中。
- 右上角操作区统一 `.nc-header__actions`，图标 20–23px，点击区 ≥44×44px；消息页为 `search + plus`，通讯录为 `plus`，会话页为 `more-horizontal`，其他页无操作区时保留等宽占位。
- 删除悬浮 FAB（消息 `+`、通讯录“添加朋友”、会话直连入口改为详情内条目或顶栏操作）。
- 主按钮只在表单/确认场景出现；禁止渐变、阴影、大色块；沿用 `theme.css` 的 none shadow 口径。

### 3.3 列表行

- 会话行 74px、头像 49px；通讯录/设置行 52–56px、头像 40px；分隔线左边缘与文字对齐（头像 + 12px），不是从屏幕最左拉通。
- 行内只放：图标/头像、主文案、状态或时间、角标、`chevron-right`；不放解释文案。
- 时间格式：今天 `HH:MM`，昨天“昨天”，更早 `MM-DD`；无消息不显示时间。
- 选中/按压态用 `--surface-tint`，不用蓝色大底；激活 tab 仅图标+文字变 `--primary`，不加 fill。

### 3.4 未读角标

- 数字角标：高 18px、最小宽 18px、11px 字、红底白字、`99+` 封顶。
- 位置：消息 tab 图标右上；列表行时间在左、角标在时间左侧（沿用 `.nc-list-item__ags`）。
- 免打扰/仅红点场景用 9px 红点（`.nc-list-item__dot`），无数字。
- PC 导轨、平板顶栏、手机 tabbar 共用同一汇总函数与角标样式类。

### 3.5 空状态

- 结构固定：`NcIcon`（54px、tertiary 色）→ 一行标题（16/600）→ 可选一个主按钮。
- 不显示 `description`、不显示副文案、不显示“换个关键词重试”等说明。
- 搜索无结果：`未找到相关联系人或聊天`；通讯录无好友：`还没有好友` + `添加第一位好友`；会话空态：`还没有消息`。

### 3.6 Toast

- 统一固定在底部：手机 `bottom: calc(88px + safe-bottom)`，二/三级页无 tabbar 时 `bottom: calc(24px + safe-bottom)`；键盘弹起时跟随可视区。
- 单条展示 3 秒；新消息替换旧消息，不堆叠；同一文案 1 秒内不重复。
- 只承载成功/失败/状态结果，不承载解释性教程。

### 3.7 长按 / 右键菜单

| 场景 | 手机 | 平板 / PC |
|---|---|---|
| 消息列表会话 | 底部 action sheet：标为未读 / 删除该聊天 / 取消 | 就近右键菜单，同样三项 |
| 会话气泡 | 底部 action sheet：复制 / 翻译（文本）/ 引用 / 转发 / 多选 / 撤回（2 分钟内）/ 删除 | 就近菜单，坐标 clamp 到视口内 |
| 通讯录好友 | 底部 action sheet：发消息 / 设置备注 / 删除联系人 | 就近菜单 |
| 设置/表单行 | 不提供长按 | 不提供右键 |

- 菜单项 44px 高；危险项红色；点击遮罩关闭；PC/平板菜单不得溢出窗口。
- 删除确认统一自定义 action sheet，禁止 `window.confirm`。

### 3.8 文案收敛

- 全局唯一身份码安全提示：`身份码勿示人勿截图勿外传`。
- 允许保留：错误、权限拒绝、连接状态、发送状态、撤回状态、复制成功、删除成功。
- 禁止展示：`点击回拨`、`请更换关键词重试`、`这里还不提供查找`、`仅显示你已添加的好友`、`NcInfoTip` 的说明 body、长串“为什么/边界/名词”解释。

### 3.9 低版本 iPhone / PWA 冷启动

- `IdentityView.vue:80-86`、`InstallView.vue:325-331` 的 `color-scheme: light` + 本地语义变量必须保留；按钮补 `-webkit-appearance: none`（Identity 已有，Install `.install__link` 已有）。
- `public/nochat-seed.html` 必须与 `index.html` 一样，在 `<style>` 前同步设置 `document.documentElement.dataset.theme`；启动壳背景与 `html[data-theme]` 对齐，暗色用户不能先白后暗。
- `theme-color` 随主题更新；首帧 shell 不依赖 JS 与外链 CSS。

---

## 4. SVG 图标替换清单

### 4.1 图标基座改造

```vue
<!-- src/components/NcIcon.vue 目标形态 -->
<svg
  :width="size" :height="size" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="1.8"
  stroke-linecap="round" stroke-linejoin="round"
  aria-hidden="true" focusable="false"
>
  <path v-for="(d, i) in ICON_PATHS[props.name]" :key="i" :d="d" />
</svg>
```

- 删除 `src/styles/theme.css:1077` 的 `.nc-tab--active .nc-tab__icon { fill: ... }`。
- 尺寸只允许 16/18/20/22/24/26/30/32/46/54；文字不可当图标。

### 4.2 emoji / 文字图标出现位置与建议名

| 位置 | 当前字符/文字 | 建议 |
|---|---|---|
| `src/views/MessagesView.vue:264` | `📹` / `📞` | 新增 `video-missed`、`phone-missed`；或 `video`/`phone` + 红点 |
| `src/views/MessagesView.vue:267` | `点击回拨` | 非图标，说明文字，删除 |
| `src/views/MessagesView.vue:296` | `{{ t('msg.groupShort') }}`（群） | 新增 `users-round`，用于群头像 |
| `src/views/MessagesView.vue:363` | `＋` | `plus`，并移入右上操作区 |
| `src/views/ContactsView.vue:204` | `添加朋友` 文字按钮 | `plus` 放右上，删除 FAB |
| `src/views/ChatView.vue:682` | `×` | `x` |
| `src/views/ChatView.vue:695` | 内联 `+` 圆 | `plus-circle` |
| `src/views/ChatView.vue:573` | 闪电内联 SVG | `bolt` |
| `src/views/ChatView.vue:608,738` | `check` 内联 SVG | `check` |
| `src/views/ChatView.vue:655,661` | 文件/下载内联 SVG | `file` / `download` |
| `src/views/ChatView.vue:667,399(PCMain),362(VideoFeed)` | 播放三角内联 SVG | `play`（线性描边三角形） |
| `src/views/ChatView.vue:687` | 麦克风内联 SVG | `mic` |
| `src/views/ChatView.vue:692` | 笑脸内联 SVG | `smile` |
| `src/views/ChatView.vue:701` | 图片内联 SVG | `image` |
| `src/views/ChatView.vue:706` | 回形针内联 SVG | `paperclip` |
| `src/views/ChatView.vue:733-735` | 手机/平板/电脑内联 SVG | `phone-device` / `tablet` / `monitor` |
| `src/App.vue:448,453` | `×` | `x` |
| `src/views/MeetSetupView.vue:217`、`src/views/MeetSquareView.vue:129` | `×` | `x` |
| `src/components/VideoPickerSheet.vue:263,286` | `‹ 返回` | `arrow-left` + 上一级标题，不用文字箭头 |
| `src/components/VideoPickerSheet.vue:228,266` | 内联 X | `x` |
| `src/views/InstallView.vue:237` | `✓ 已安装` | `check` + 状态文案；状态保留，勾选符号改图标 |
| `src/core/install-guide.ts:126,139-140` | `⋯` / `⋮` | 属于浏览器操作说明文案，UI 展示时用 `more-horizontal` / `more-vertical` 图标 + 短文案；否则随说明隐藏 |
| `src/views/ChatView.vue:287`、`src/views/GroupView.vue:32`、`src/views/MeetChatView.vue:33`、`src/views/PCMainView.vue:31` | 表情数组（emoji 内容） | **内容例外**：保留为可发送表情；若执行“全项目零 emoji”，统一改 SVG 表情包资源 ID |
| `src/views/CirclePostView.vue:99` | 输入 `🙂` | 同上，内容例外；图标位禁止 |
| `src/core/config.ts:225,229,232`、`src/core/group.ts:5`、`src/core/handoff.ts:415`、`src/core/types.ts:211,237`、`src/tests/crypto-noble.test.ts:64`、`src/tests/meet.test.ts:253-275` 等 | 注释/测试中的 `⚠/✅/🔐/🎉` | 非 UI 图标；为“全项目零 emoji”口径可一并清理 |
| `public/nochat-seed.html` | 构建产物内嵌 99 个 emoji 字符（含 `📹 📞 🙂 ❤` 等） | 不手改；源修复后重新生成种子页 |

### 4.3 需在 NcIcon 新增的图标名称与语义

| 名称 | 语义/用途 |
|---|---|
| `circle` | 发现 tab、圈子入口；双同心圆 |
| `compass` | 遇见/广场；指南针 |
| `users-round` | 群聊头像、群入口 |
| `more-horizontal` | 会话页右上、列表项更多 |
| `more-vertical` | PC/顶部更多（如替代说明文案中的 ⋮） |
| `video-missed` / `phone-missed` | 未接视频/语音来电 |
| `smile` | 表情入口 |
| `plus-circle` | 输入栏更多功能 |
| `bolt` | 直连传文件/快传 |
| `download` | 文件保存到本机 |
| `play` / `pause` | 语音、视频播放/暂停（线性三角/双竖线） |
| `phone-device` / `tablet` / `monitor` | 设备类型 |
| `share` | 分享/转发到外部 |
| `link` | 链接/直连 |
| `volume-2` / `volume-x` | 音量/静音 |
| `clipboard` | 粘贴身份码 |
| `location` | 遇见位置/附近 |
| `file-transfer` | 文件传输助手（替代当前 paperclip 占位） |
| `info` | 若保留必要说明入口，替代 `NcInfoTip` 的字母 i（本轮默认隐藏说明，不优先实现） |

现有可直接复用：`message-square`、`users`、`user`、`settings`、`search`、`plus`、`arrow-left`、`chevron-right`、`x`、`check`、`trash`、`copy`、`lock`、`shield`、`shield-check`、`scan-line`、`qr-code`、`key-round`、`phone`、`video`、`mic`、`image`、`file`、`paperclip`、`bell`、`inbox`、`user-plus`、`heart`、`sun`、`moon`、`signal`、`wifi`、`battery`、`loader-circle`、`alert-circle`。

### 4.4 内联 SVG 全量替换清单（按文件行号）

> 规则：每一行只允许出现 `<NcIcon name="..."/>`；行号基于当前工作树。名称为建议语义，实施时按组件实际用途映射，禁止保留裸 `<svg>`（`NcIcon.vue:51` 自身除外）。

| 文件 | 行号 → 建议 NcIcon 名称（按出现顺序） |
|---|---|
| `src/App.vue` | 463→`video`；464→`phone` |
| `src/components/PostVideoCard.vue` | 32→`play`；41→`heart`；45→`message-square`；49→`share` |
| `src/components/VEntryCard.vue` | 59→`play` |
| `src/components/VideoPickerSheet.vue` | 228→`x`；234→`video`；242→`image`；250→`link`；266→`x` |
| `src/components/VideoPlayerFull.vue` | 220→`play`；223→`pause`；233→`heart`；237→`x`；256→`volume-2`；257→`volume-x` |
| `src/components/VideoTooLargeDialog.vue` | 23→`video` |
| `src/layouts/AppDetailPane.vue` | 26→`message-square`（空详情占位图标） |
| `src/layouts/AppMainLayout.vue` | 63→`circle`；64→`compass`；89→`circle` |
| `src/layouts/AppSideNav.vue` | 65→`circle`；66→`compass` |
| `src/layouts/MeetNavList.vue` | 27→`compass` |
| `src/views/AddDeviceView.vue` | 487→`qr-code`/`copy`（按实际动作） |
| `src/views/AddFriendNoView.vue` | 257→`scan-line` |
| `src/views/CallView.vue` | 410→`phone`；479-492→`mic`/`mic-off`/`video`/`video-off`/`phone-off` |
| `src/views/ChatDetailView.vue` | 111,123,139,146→`bell`/`pin`/`trash`/`chevron-right`（按行语义） |
| `src/views/ChatView.vue` | 573→`bolt`；608→`check`；655→`file`；661→`download`；667→`play`；687→`mic`；692→`smile`；695→`plus-circle`；701→`image`；706→`paperclip`；733→`phone-device`；734→`tablet`；735→`monitor`；738→`check` |
| `src/views/CircleDetailView.vue` | 227→`heart` |
| `src/views/CirclePostView.vue` | 193→`image` |
| `src/views/CircleView.vue` | 396,437,445,471,477,482,487,504,507→`image`/`heart`/`message-square`/`share`/`plus` 等对应动作 |
| `src/views/ContactsView.vue` | 152→`search`；160→`user-plus`；167→`users-round` |
| `src/views/DevicesView.vue` | 91→`phone-device`；92→`tablet`；93→`monitor` |
| `src/views/DiscoverView.vue` | 29→`image`/`circle`；32→`video`；35→`scan-line`；38→`compass` |
| `src/views/FriendProfileView.vue` | 179→`message-square` |
| `src/views/GroupCreateView.vue` | 80→`user-plus` |
| `src/views/GroupInfoView.vue` | 124→`users-round` |
| `src/views/GroupQrView.vue` | 69→`qr-code` |
| `src/views/GroupView.vue` | 285,297,300,304→`video`/`mic`/`phone`/`more-horizontal` |
| `src/views/IdentityCreateView.vue` | 122→`copy` |
| `src/views/IdentityInputView.vue` | 109→`clipboard` |
| `src/views/MeetChatView.vue` | 224→`smile`；227→`plus-circle` |
| `src/views/MeetProfileView.vue` | 116→`message-square` |
| `src/views/MeetSetupView.vue` | 202→`location` |
| `src/views/MeetSquareView.vue` | 140→`x` |
| `src/views/MessagesView.vue` | 333→`message-square`；337→`users-round`；341→`user-plus` |
| `src/views/MyQrView.vue` | 129→`scan-line` |
| `src/views/PCCircleView.vue` | 180,183,201,226→`heart`/`message-square`/`share`/`more-horizontal` |
| `src/views/PCContactsView.vue` | 106→`search`；109→`user-plus`；127→`chevron-right` |
| `src/views/PCMainView.vue` | 245→`message-square`；248→`phone`；267→`circle`；358→`more-vertical`；399→`play`；411→`smile`（线性化） |
| `src/views/PCSettingsView.vue` | 180→`check`；183→`settings`；201→`more-horizontal` |
| `src/views/RecoveryView.vue` | 254→`copy` |
| `src/views/SearchView.vue` | 204→`chevron-right` |
| `src/views/TabletChatView.vue` | 231→`more-horizontal`；288→`more-vertical`；339→`smile`（线性化） |
| `src/views/VGuestView.vue` | 71→`play` |
| `src/views/VideoAuthorView.vue` | 119→`play` |
| `src/views/VideoFeedView.vue` | 362→`play`；365→`heart`；391→`heart`；401→`share`；418→`volume-x`；419→`volume-2` |
| `src/tests/logo-vector-guard.test.ts:10`、`src/tests/meet-image.test.ts:72` | 测试字符串中的 `<svg`，保留用于守卫；不要加入生产模板扫描白名单 |

---

## 5. 分阶段实施顺序

### 阶段 1：手机核心 4 页 + 图标基座

范围：`NcIcon.vue`、`theme.css`、`AppMainLayout.vue`、`MessagesView.vue`、`ChatView.vue`、`ContactsView.vue`、`MeView.vue`。

动作：
1. `NcIcon` 改 1.8 描边，新增 `circle/more-horizontal/users-round/video-missed/phone-missed` 等第一批图标；删 tab `fill` 覆盖。
2. 手机 tabbar 收敛 4 项、补未读角标、按 `route.meta.tab` 隐藏二/三级页 tabbar。
3. 消息页上移搜索/+ 到顶栏，删除 FAB；会话排序与置顶修正；未接来电图标化；说明文字隐藏。
4. 会话页加右上 `…` 与带标题返回；长按菜单 clamp；确认改 action sheet。
5. 通讯录加右上 + 与 A–Z 索引；我页瘦身到 4 组。

退出条件：4 个根页与会话页静态断言通过；无 emoji/文字图标；无二/三级页 tabbar。

### 阶段 2：设置与强制默认项

范围：`SettingsView.vue`、`AppearanceView.vue`、`NetworkView.vue`、`MeView.vue`、`src/core/auto-defaults.ts`、`zh-CN.ts`。

动作：
1. 语言/翻译目标合并到 `/settings/language`；设置页保留语言、字体、外观三个唯一入口。
2. 账号安全/隐私/设备/通知/关于/网络状态下沉设置；我页只保留入口。
3. 互助转话站改为强制 `true`，移除任何可写关闭路径；网络页只显示状态，不显示开关。
4. 身份码安全提示统一 12 汉字；删除长说明；保留错误/状态反馈。
5. 低版本 iPhone 浅色约束加静态守卫。

退出条件：现有 `settings-layout.test.ts`、`onboarding-contrast.test.ts` + 新增 relay 强制断言通过。

### 阶段 3：PC / 平板

范围：`AppMainLayout.vue`、`AppSideNav.vue`、`MeNavList.vue`、`PC*View.vue`、`Tablet*View.vue`。

动作：
1. 平板顶栏、PC 导轨删除“遇见”和独立“设置”；设置只从“我”进入。
2. 三端未读角标统一；设置页不再高亮独立齿轮。
3. PC/平板右键菜单与手机长按菜单对齐；详情返回文案补齐。
4. 占位空态删说明副文案。

退出条件：三端导航项数=4；设置入口出现次数=1；右键菜单存在。

### 阶段 4：全量图标替换 + 冷启动收尾

范围：第 4.4 节全部文件 + `index.html`/`public/nochat-seed.html`。

动作：
1. 按表逐行替换 125 处内联 `<svg>`（测试守卫除外）。
2. 清理 emoji/文字图标：UI 位清零；内容表情按产品口径决定保留或 SVG 化。
3. 重新生成 `public/nochat-seed.html`，保留主题引导脚本与首帧品牌壳。
4. 加静态门禁测试，CI 禁止新增裸 `<svg>`、emoji 图标位、`window.confirm`、说明性 desc。

退出条件：全量扫描通过；PWA 冷启动首帧与主题一致。

---

## 6. 验收清单（可用静态测试断言）

建议新增：`src/tests/ui-wechat-audit.test.ts`、`src/tests/svg-icon-audit.test.ts`、`src/tests/pwa-cold-start-audit.test.ts`。以下为断言口径清单。

### 6.1 导航与层级

```ts
const layout = read('src/layouts/AppMainLayout.vue')
expect(layout).toContain("path: '/messages'")
expect(layout).toContain("path: '/contacts'")
expect(layout).toContain("path: '/circle'")
expect(layout).toContain("path: '/me'")
expect(layout).not.toContain("path: '/meet'")
expect(layout).not.toContain("goTab('/settings')")
expect(layout).toContain('!route.meta.tab')

const side = read('src/layouts/AppSideNav.vue')
expect(side).not.toContain("path: '/meet'")
expect(side).not.toContain("aria-label=\"设置\"")
expect(side).toContain('nc-rail-btn__badge')
```

### 6.2 图标基座与全量替换

```ts
const icon = read('src/components/NcIcon.vue')
expect(icon).toContain('stroke-width="1.8"')
expect(icon).toContain('viewBox="0 0 24 24"')
expect(icon).toContain('stroke="currentColor"')

const theme = read('src/styles/theme.css')
expect(theme).not.toContain('.nc-tab--active .nc-tab__icon { fill')

for (const f of UI_FILES) {
  const s = read(f) // 上表所有生产 .vue
  expect(s).not.toMatch(/<svg[\s>]/)
}
expect(read('src/views/MessagesView.vue')).not.toContain('＋')
expect(read('src/views/MessagesView.vue')).not.toContain('📹')
expect(read('src/views/MessagesView.vue')).not.toContain('📞')
expect(read('src/views/ChatView.vue')).not.toContain('window.confirm')
expect(read('src/views/ChatView.vue')).not.toContain('NcInfoTip')
```

### 6.3 页面行为静态断言

```ts
const msg = read('src/views/MessagesView.vue')
expect(msg).not.toContain('nc-fab')
expect(msg).toContain('name="search"')
expect(msg).toContain('name="plus"')
expect(msg).toContain('nc-header__actions')
expect(msg).not.toContain('msg.tryAnother')

const contacts = read('src/views/ContactsView.vue')
expect(contacts).not.toContain('nc-contacts-fab')
expect(contacts).not.toContain('contacts.empty.desc')
expect(contacts).toContain('nc-index') // A-Z 索引容器类名

const chat = read('src/views/ChatView.vue')
expect(chat).toContain('name="more-horizontal"')
expect(chat).toContain('nc-trans-menu')

const me = read('src/views/MeView.vue')
expect(me).toContain("router.push('/settings')")
expect(me).not.toContain("router.push('/settings/appearance')")
expect(me).not.toContain("router.push('/settings/language')")
expect(me).not.toContain('settings.relayStation')
```

### 6.4 设置唯一化与强制默认

```ts
const settings = read('src/views/SettingsView.vue')
expect(settings).toContain("router.push('/settings/language')")
expect(settings).toContain("router.push('/settings/font')")
expect(settings).toContain("router.push('/settings/appearance')")
expect(settings).not.toContain('window.confirm')

const network = read('src/views/NetworkView.vue')
expect(network).not.toContain('nc-switch')
expect(network).not.toContain('toggleP2P')
expect(network).not.toContain('me.p2p.title')

const auto = read('src/core/auto-defaults.ts')
expect(auto).toMatch(/isAutoP2PEnabled\(\): Promise<boolean> \{\s*return true/)
expect(auto).not.toContain('setAutoP2PEnabled(') // 或仅允许兼容导出但无 UI 引用
```

### 6.5 文案与低版本 iPhone

```ts
const zh = read('src/i18n/locales/zh-CN.ts')
expect(zh).toContain('身份码勿示人勿截图勿外传')
expect(zh).not.toContain('msg.relay.switch')
expect(zh).not.toContain('请更换关键词重试')

expect(read('src/views/IdentityView.vue')).toContain('color-scheme: light')
expect(read('src/views/IdentityView.vue')).toContain('-webkit-appearance: none')
expect(read('src/views/InstallView.vue')).toContain('.install__link { background: none;')
expect(read('src/views/InstallView.vue')).toContain('.install__main--done { background: #ededed; color: #111318; }')
```

### 6.6 PWA 冷启动

```ts
const indexHtml = read('index.html')
const seedHtml = read('public/nochat-seed.html')
expect(indexHtml).toContain("localStorage.getItem('nochat-theme')")
expect(seedHtml).toContain("localStorage.getItem('nochat-theme')")
expect(seedHtml).toContain('document.documentElement.dataset.theme')
expect(seedHtml).toContain('html[data-theme="dark"]')
expect(seedHtml).toContain('html[data-theme="light"]')
```

### 6.7 允许的例外

- `src/components/NcIcon.vue:51` 的 `<svg>` 是图标基座，允许。
- `src/tests/logo-vector-guard.test.ts:10`、`src/tests/meet-image.test.ts:72` 中的 `<svg` 是测试字符串，允许。
- 表情数组（消息内容）默认允许；若产品口径选“全项目零 emoji”，则把例外改为失败断言并替换表情面板资源。

---

## 7. 本次未做 / 风险

- 本文件是审计与设计整改说明，**未改任何源码**，因此上述断言在整改前不会通过。
- 审计开始时仓库已有未提交改动；审计期间 HEAD 被外部提交更新到 `09f2892`（非本次操作）。本审计未提交 git、未修改源码；实施前需确认该提交内容与本方案不冲突。
- 本会话未提供可调用的 `agent-brain` MCP 工具，无法查询/写回共享大脑；本次结论尚未入脑，需人工同步。