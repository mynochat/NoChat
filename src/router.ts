import { createRouter, createWebHashHistory, type RouteRecordRaw, type RouteLocation, type RouteLocationRaw } from 'vue-router'
import { useAppStore } from './stores/app'
import { readIdentityHint } from './core/db'

/**
 * 首启落地分家（纯函数，便于确定性单测）：
 * 无身份：手机→身份页（创建/恢复）；PC/平板→登录码页（手机扫一扫把身份传过来，唯一登录方式）。
 * 有身份按微信式三端分流——手机进两栏消息壳 /messages，平板进平板整页 /tablet，桌面进 PC 三栏 /pc。
 * UA 判定与 core/device.ts::deviceType 保持一致（iPad/Tablet 优先于 Mobile）。
 */
export function resolveLanding(hasIdentity: boolean, ua: string, touchTablet = false, standalone = false): string {
  if (!hasIdentity) {
    if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || touchTablet) return '/add-device'
    // 2026-12-14 老板实测：手机上删掉桌面图标后，用浏览器打开站点会直接落到「创建身份」，
    // 用户以为身份丢了（其实身份在已装的 App 里）。规矩：手机 + 无身份 + **不在独立窗口**里
    // 一律先进「安装/更新入口页 /install」，由用户自己选：装到桌面 / 打开已装的 App / 创建 / 接入。
    if (/Android|iPhone|iPod|Mobile/i.test(ua)) return standalone ? '/identity' : '/install'
    // 2026-12-14 晚 老板实测：PC 删掉 PWA 后用浏览器打开站点，仍显示“选择接入方式”的接入页 —— 错。
    // PC 无身份一律先进 /install：浏览器标签页 → 安装引导页；已装 PWA 独立窗口 → 接入方式选择页。
    return '/install'
  }
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || touchTablet) return '/tablet'
  if (/Android|iPhone|iPod|Mobile/i.test(ua)) return '/messages'
  return '/pc'
}

/**
 * 新统一入口（批次 4）：有身份一律进 /messages，由 useLayout 按视口宽度选 phone/tablet/pc 壳。
 * 老的 /pc、/tablet 整页仍注册可达（书签兼容），但不再作为首启落点。
 */
/**
 * 是否运行在「装到桌面」的独立窗口里（PWA standalone / iOS 主屏图标）。
 * 2026-12-14 老板实测：手机上删掉桌面图标后用浏览器打开站点，会直接落到「创建身份」，
 * 用户以为身份丢了（其实身份在已装的 App 里）。分家靠这个判断。
 */
export function isStandaloneShell(): boolean {
  if (typeof window === 'undefined') return false
  // PWA manifest 启动地址带 ?pwa=1：即使某些桌面 PWA 窗口不报告 standalone，也能稳定识别已安装态。
  try { if (new URLSearchParams(window.location.search).get('pwa') === '1') return true } catch { /* ignore */ }
  try { if (localStorage.getItem('nochat:pwa-installed') === '1') return true } catch { /* ignore */ }
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true
    if (window.matchMedia?.('(display-mode: fullscreen)').matches) return true
  } catch { /* 老浏览器没有 matchMedia */ }
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true
}

export function resolveEntry(hasIdentity: boolean, ua: string, touchTablet = false, standalone = false): string {
  if (!hasIdentity) {
    const landing = resolveLanding(false, ua, touchTablet, standalone)
    // PC/平板首次使用：不要直接甩“添加设备”二维码（那是在假设已有一台装了 NoChat 的手机）。
    // 先到 /install 的桌面分支：
    //   · 浏览器标签页（未安装 PWA）→ InstallView 显示「安装引导页」（主按钮=安装到电脑）；
    //   · 已装 PWA 独立窗口 → InstallView 显示「这台电脑还没有身份」（扫码 / 输入身份码）。
    const mobilePhone = /Android|iPhone|iPod|Mobile/i.test(ua) && !(/iPad|Tablet|PlayBook|Silk/i.test(ua) || touchTablet)
    if (mobilePhone) return landing
    // 老板 #936（微信式 PC 登录）：已装桌面 App（PWA 独立窗口/托盘壳）打开且无身份 → 直接出登录二维码，
    // 由手机扫码批准；不再先给「这台电脑还没有身份」两张大卡片。浏览器标签页仍先走安装引导 /install。
    return standalone ? '/add-device?role=new' : '/install?mode=desktop&guide=1'
  }
  return '/messages'
}

/**
 * 冷启动二次纠偏（store.init() 完成、router.isReady() 之后调用；V080-pc-04 / #925）。
 * 根因：'/' 与通配重定向在 store.init() 之前执行，此时 myPub 还是空 → 有身份的老用户
 * （尤其已装 PWA 从 start_url './' 冷启）会先落到 /install?mode=desktop，独立窗口里显示
 * 「这台电脑还没有身份 / 登录码接入」；原纠偏只覆盖 /identity 与 /add-device，漏了 /install，
 * 导致每次关掉 PWA 重开都被要求重新用登录码接入。
 * 返回需要 replace 的目标路径；null 表示当前路由保持不动。
 */
export function correctEntryAfterInit(input: {
  path: string
  hasIdentity: boolean
  deviceRemoved: boolean
  hasGrantQuery: boolean
  ua: string
  touchTablet?: boolean
}): string | null {
  const { path, hasIdentity, deviceRemoved, hasGrantQuery, ua, touchTablet = false } = input
  if (hasIdentity) {
    if (deviceRemoved || hasGrantQuery) return null
    if (path === '/identity' || path === '/add-device' || path === '/install') {
      return resolveEntry(true, ua, touchTablet)
    }
    return null
  }
  // /v*（视频号 + 游客只读 /v/:pub/:q）对无身份游客开放：公开视频不需要身份（裁决④/⑦）
  if (['/identity', '/add-device', '/recovery', '/install', '/v'].some(x => path.startsWith(x))) return null
  return resolveEntry(false, ua, touchTablet)
}

/** 无身份时 '/' 与通配不得裸落 /messages 空壳（首启统一回欢迎页）。 */
export function landingRoute(): string {
  let hasIdentity = false
  try { hasIdentity = !!useAppStore().myPub } catch { /* 冷启动 store 未就绪 */ }
  // #986 P2：store.init() 完成前 myPub 为空 → 用同步身份提示兜底，已登录用户冷启直接落主壳，
  // 不再先跳 /add-device?role=new 再纠回（慢机可能闪一下登录页）。提示过期时由 correctEntryAfterInit 纠偏。
  if (!hasIdentity) { try { hasIdentity = readIdentityHint() } catch { /* ignore */ } }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const touchTablet = typeof navigator !== 'undefined' && /Macintosh/i.test(ua)
    && (navigator as Navigator & { maxTouchPoints?: number }).maxTouchPoints > 1
  return resolveEntry(hasIdentity, ua, touchTablet, isStandaloneShell())
}

// 路由总表：与 docs/dev-spec/02-前端架构规格.md §3.2（59 条）逐条对齐。
//
// 现状（2026-12-15 0.6.8）：
//   · 老板裁：4 条占位死路由已删（identity-restore / add-friend-search /
//     add-friend-send / add-friend-pending），加好友只剩「面对面扫码 + NC号」两路，
//     恢复入口只走 /recovery。
//   · 只剩 1 条 pending：group-leave（弹层已在 GroupInfoView 内实现，路由仅作旧链接兜底）。
//   · 契约铁律：接组件只换 component 字段，path / name / query 一律不动（02 篇 §3.2 权威表）。
//   · 未占路由的多余视图：FriendScanResultView 是 FriendScanView 的内嵌子组件（同页三态）；
//     ClaimView 与 NcEditView 是同一屏（/settings/nc）的两份实现，本次接较新的 NcEditView。
//
// 兼容重定向（不算路由，§3.2 表末 4 条）保留在最后。
// 退出语义（A-3 硬红线）：退出 = 锁界面，不删任何记录；唯一删数据入口是 /settings/clear-data。

/** 形态：O=onboarding 壳，M=主壳，B=全屏独立。 */
export type ShellKind = 'O' | 'M' | 'B'

export interface RouteSpec {
  name: string
  path: string
  shell: ShellKind
  /** 已交付组件（懒加载）；与 redirectTo 二选一 */
  component?: () => Promise<unknown>
  /** 未交付时的临时落点（组件交付后删除本字段） */
  redirectTo?: string | ((to: RouteLocation) => RouteLocationRaw)
  /** 待交付的组件名（ui 模块用） */
  pending?: string
  /** 额外 meta（tab / pane / 动作等） */
  meta?: Record<string, unknown>
}

/**
 * 59 条路由的唯一真源（顺序与 02 篇 §3.2 表一致），测试直接断言这张表。
 */
export const ROUTE_SPECS: RouteSpec[] = [
  // ---- 1–11 onboarding ----
  // 老板 2026-12-12：00-欢迎、02-身份扫码、05-添加设备（手机端）、34-锁定 全部废除。
  // 手机唯一身份源头：/identity 创建或恢复；PC/平板 /add-device 只出登录码等手机扫。
  // 加好友只留两路：面对面扫码（/add-friend/scan 全屏相机）+ NC号（/add-friend/no）。
  { name: 'identity', path: '/identity', shell: 'B', component: () => import('./views/IdentityView.vue') },
  // 安装/更新入口（2026-12-14）：手机浏览器里无身份时先来这，别直接把人推到「创建身份」。
  { name: 'install', path: '/install', shell: 'B', component: () => import('./views/InstallView.vue') },
  { name: 'identity-create', path: '/identity/create', shell: 'O', component: () => import('./views/IdentityCreateView.vue') },
  // 恢复入口只由 recovery 页承担；老板 2026-12-15 裁：/identity/restore 死路由已删。
  { name: 'identity-input', path: '/identity/input', shell: 'O', component: () => import('./views/IdentityInputView.vue') },
  // 设备登录码页：PC/平板无身份时的唯一登录形态（全屏出码）；?s=&x= 时=手机批准端。
  { name: 'add-device', path: '/add-device', shell: 'B', component: () => import('./views/AddDeviceView.vue') },
  { name: 'recovery', path: '/recovery', shell: 'O', component: () => import('./views/RecoveryView.vue') },

  // ---- 12–18 主壳：消息 / 搜索 / 圈子 / 通讯录 ----
  { name: 'messages', path: '/messages', shell: 'M', component: () => import('./views/MessagesView.vue'), meta: { tab: 'messages', pane: 'list' } },
  { name: 'search', path: '/search', shell: 'M', component: () => import('./views/SearchView.vue') },
  { name: 'circle', path: '/circle', shell: 'M', component: () => import('./views/DiscoverView.vue'), meta: { tab: 'circle' } },
  { name: 'circle-feed', path: '/circle/feed', shell: 'M', component: () => import('./views/CircleView.vue') },
  { name: 'circle-post', path: '/circle/post', shell: 'M', component: () => import('./views/CirclePostView.vue') },
  { name: 'circle-detail', path: '/circle/:postId', shell: 'M', component: () => import('./views/CircleDetailView.vue') },
  { name: 'contacts', path: '/contacts', shell: 'M', component: () => import('./views/ContactsView.vue'), meta: { tab: 'contacts' } },
  // 画布 #contacts-groups（L2910）：群聊列表独立屏，第二波补齐
  { name: 'contacts-groups', path: '/contacts/groups', shell: 'M', component: () => import('./views/ContactsGroupsView.vue') },

  // ---- 19–25 我 / 资料 / 身份码门禁 ----
  { name: 'me', path: '/me', shell: 'M', component: () => import('./views/MeView.vue'), meta: { tab: 'me' } },
  { name: 'me-qr', path: '/me/qr', shell: 'M', component: () => import('./views/MyQrView.vue') },
  // 老板 2026-12-12：20-身份码展示门禁与 19-我的身份码 重复，废除 reveal 路由。
  { name: 'me-phrase', path: '/me/phrase', shell: 'M', component: () => import('./views/MyPhraseView.vue') },
  // 画布 #my-profile（L1437）：我的资料展示屏，与 #me 个人中心是两张不同屏；第二波补齐
  { name: 'my-profile', path: '/me/profile', shell: 'M', component: () => import('./views/MyProfileView.vue') },
  { name: 'profile-edit', path: '/profile/edit', shell: 'M', component: () => import('./views/ProfileEditView.vue') },
  { name: 'friend-profile', path: '/contacts/:pub', shell: 'M', component: () => import('./views/FriendProfileView.vue') },
  { name: 'mutual', path: '/mutual/:pubkey', shell: 'M', component: () => import('./views/MutualView.vue') },
  { name: 'introduce', path: '/introduce/:pubkey', shell: 'M', component: () => import('./views/IntroduceView.vue') },
  { name: 'intro', path: '/intro/:id', shell: 'M', component: () => import('./views/IntroView.vue') },
  { name: 'hello', path: '/hello/:pubkey', shell: 'M', component: () => import('./views/HelloView.vue') },
  { name: 'video-feed', path: '/v', shell: 'B', component: () => import('./views/VideoFeedView.vue') },
  { name: 'video-inbox', path: '/v/messages', shell: 'M', component: () => import('./views/VideoInboxView.vue') },
  { name: 'video-author', path: '/v/:pub', shell: 'B', component: () => import('./views/VideoAuthorView.vue') },
  { name: 'video-guest', path: '/v/:pub/:q', shell: 'B', component: () => import('./views/VGuestView.vue') },
  { name: 'meet-setup', path: '/meet/setup', shell: 'M', component: () => import('./views/MeetSetupView.vue') },
  { name: 'meet', path: '/meet', shell: 'M', component: () => import('./views/MeetSquareView.vue') },
  { name: 'meet-hellos', path: '/meet/hellos', shell: 'M', component: () => import('./views/MeetHelloView.vue') },
  { name: 'meet-chat', path: '/meet/chat/:id', shell: 'M', component: () => import('./views/MeetChatView.vue') },
  { name: 'meet-profile', path: '/meet/u/:tempPub', shell: 'M', component: () => import('./views/MeetProfileView.vue') },

  // ---- 26–32 加好友 / 新的朋友 ----
  // 老板 2026-12-12：12-加好友汇聚页废除（第三方必屏蔽邀请链接，加好友只剩
  // 面对面扫码 + NC号两条路）。老链接兜底重定向到 NC号加人页。
  { name: 'add-friend', path: '/add-friend', shell: 'M', redirectTo: '/add-friend/no' },
  { name: 'add-friend-no', path: '/add-friend/no', shell: 'M', component: () => import('./views/AddFriendNoView.vue') },
  { name: 'add-friend-scan', path: '/add-friend/scan', shell: 'M', component: () => import('./views/FriendScanView.vue') },
  { name: 'requests', path: '/requests', shell: 'M', component: () => import('./views/RequestsView.vue') },

  // ---- 33–36 聊天 / 通话 / 群聊 ----
  { name: 'chat', path: '/chat/:convId', shell: 'M', component: () => import('./views/ChatView.vue') },
  { name: 'chat-detail', path: '/chat/:convId/detail', shell: 'M', component: () => import('./views/ChatDetailView.vue') },
  { name: 'call', path: '/call/:convId', shell: 'B', component: () => import('./views/CallView.vue') },
  { name: 'group', path: '/group/:gid', shell: 'M', component: () => import('./views/GroupView.vue') },

  // ---- 37–49 群资料 / 群管理（组内子页，参数 gid 原样透传）----
  { name: 'group-info', path: '/group/:gid/info', shell: 'M', component: () => import('./views/GroupInfoView.vue') },
  { name: 'group-manage', path: '/group/:gid/manage', shell: 'M', component: () => import('./views/GroupManageView.vue') },
  { name: 'group-members', path: '/group/:gid/members', shell: 'M', component: () => import('./views/GroupMembersView.vue') },
  { name: 'group-notice', path: '/group/:gid/notice', shell: 'M', component: () => import('./views/GroupNoticeView.vue') },
  { name: 'group-notice-edit', path: '/group/:gid/notice/edit', shell: 'M', component: () => import('./views/GroupNoticeEditView.vue') },
  { name: 'group-name-edit', path: '/group/:gid/name', shell: 'M', component: () => import('./views/GroupNameEditView.vue') },
  { name: 'group-nickname-edit', path: '/group/:gid/nickname', shell: 'M', component: () => import('./views/GroupNicknameEditView.vue') },
  { name: 'group-invite', path: '/group/:gid/invite', shell: 'M', component: () => import('./views/GroupInviteView.vue') },
  { name: 'group-transfer', path: '/group/:gid/transfer', shell: 'M', component: () => import('./views/GroupTransferView.vue') },
  { name: 'group-dismiss', path: '/group/:gid/dismiss', shell: 'M', component: () => import('./views/GroupDismissView.vue') },
  // 第二波没有产出 GroupLeaveView：退出群聊仍落回群聊页
  { name: 'group-leave', path: '/group/:gid/leave', shell: 'M', redirectTo: groupRedirect('leave'), pending: 'GroupLeaveView' },
  { name: 'group-qr', path: '/group/:gid/qr', shell: 'M', component: () => import('./views/GroupQrView.vue') },
  { name: 'group-create', path: '/group/new', shell: 'M', component: () => import('./views/GroupCreateView.vue') },

  // ---- 50–59 设备 / 设置 / 隐私 / 邀请 / 清数据 ----
  { name: 'devices', path: '/devices', shell: 'M', component: () => import('./views/DevicesView.vue') },
  { name: 'settings', path: '/settings', shell: 'M', redirectTo: '/me' },
  { name: 'settings-language', path: '/settings/language', shell: 'M', component: () => import('./views/SettingsLanguageView.vue') },
  // 02 篇组件名是 NcNumberView，第二波实际交付的是 NcEditView（同一屏：编辑态 + 保存成功态）
  { name: 'settings-nc', path: '/settings/nc', shell: 'M', component: () => import('./views/NcEditView.vue') },
  // 老板反馈问题12/14：外观（主题+字体号）独立二级页，不在「我」一级铺开
  { name: 'settings-appearance', path: '/settings/appearance', shell: 'M', component: () => import('./views/AppearanceView.vue') },
  // ⑧⑨ 字体大小 7 档滑块页（font-page 成员交付），从设置页字体格进入
  { name: 'settings-font', path: '/settings/font', shell: 'M', component: () => import('./views/FontSizeView.vue') },
  { name: 'settings-network', path: '/settings/network', shell: 'M', component: () => import('./views/NetworkView.vue') },
  { name: 'about', path: '/about', shell: 'M', component: () => import('./views/AboutView.vue') },
  { name: 'account-security', path: '/account/security', shell: 'M', component: () => import('./views/AccountSecurityView.vue') },
  { name: 'privacy', path: '/privacy', shell: 'M', component: () => import('./views/PrivacyView.vue') },
  { name: 'invite', path: '/invite', shell: 'O', component: () => import('./views/InviteView.vue') },
  // 唯一会删聊天记录的入口（A-3）：先抄身份码 → 二次确认 → 清本机数据 → 回欢迎页
  { name: 'clear-data', path: '/settings/clear-data', shell: 'M', component: () => import('./views/ClearDataView.vue'), meta: { danger: true } }
]

/** 群子页统一保留 gid 并带上来源，组件交付后自然被替换掉。 */
function groupRedirect(from: string) {
  return (to: RouteLocation): RouteLocationRaw => ({
    path: `/group/${String(to.params.gid)}`,
    query: { ...to.query, sub: from }
  })
}

/**
 * 每条路由的浏览器标题（02 篇 §3.1 `titleKey` 的落地形态）。
 * 独立成表而不是塞进上面 59 行，是为了让「路由契约」和「文案」分开演进：
 * i18n 模块接管后，把这里换成 t(titleKey) 即可，59 行结构一行都不用动。
 */
export const ROUTE_TITLES: Record<string, string> = {
  identity: '你的身份',
  install: '安装 NoChat',
  'identity-create': '创建身份',
  'identity-restore': '找回身份',
  'identity-input': '输入身份码',
  'add-device': '登录这台设备',
  recovery: '输入身份码',

  messages: '消息',
  search: '搜索',
  circle: '发现',
  'circle-feed': '圈子',
  'circle-post': '发动态',
  'circle-detail': '动态详情',
  contacts: '通讯录',
  'contacts-groups': '群聊',

  me: '我',
  'me-qr': '我的二维码',
  'me-phrase': '我的身份码',
  'my-profile': '我的资料',
  'profile-edit': '编辑资料',
  'friend-profile': '联系人资料',
  mutual: '共同好友',
  introduce: '介绍给谁',
  intro: '朋友介绍',
  hello: '打个招呼',
  'meet-profile': '名片',
  'video-feed': '视频号',
  'video-inbox': '互动消息',
  'video-author': '视频号',
  'video-guest': '视频号',
  'meet-setup': '遇见',
  meet: '遇见',
  'meet-hellos': '想认识你的人',
  'meet-chat': '临时对话',

  'add-friend': '加好友',
  'add-friend-no': '加好友',
  'add-friend-scan': '扫一扫',
  requests: '新的朋友',

  chat: '聊天',
  'chat-detail': '聊天详情',
  call: '通话',
  group: '群聊',

  'group-info': '群资料',
  'group-manage': '群管理',
  'group-members': '群成员',
  'group-notice': '群公告',
  'group-notice-edit': '编辑群公告',
  'group-name-edit': '修改群名',
  'group-nickname-edit': '我在本群的昵称',
  'group-invite': '邀请进群',
  'group-transfer': '转让群主',
  'group-dismiss': '解散群聊',
  'group-leave': '退出群聊',
  'group-qr': '群二维码',
  'group-create': '创建群聊',

  devices: '设备与安全',
  settings: '设置',
  'settings-language': '语言',
  'settings-nc': '我的NC号',
  'settings-font': '字体大小',
  'settings-appearance': '外观',
  'settings-network': '网络与转话站',
  about: '关于 NoChat',
  'account-security': '账号与安全',
  privacy: '隐私',
  invite: '加我为好友',
  'clear-data': '清除本机数据'
}

/** 兜底标题：新增路由忘了配标题时不让浏览器标签空着。 */
export const DEFAULT_TITLE = 'NoChat'

function toRecord(spec: RouteSpec): RouteRecordRaw {
  const meta: Record<string, unknown> = {
    shell: spec.shell,
    name: spec.name,
    // titleKey 由 name 派生，i18n 接管后直接按 key 取词条
    titleKey: `route.${spec.name}`,
    title: ROUTE_TITLES[spec.name] || DEFAULT_TITLE,
    ...spec.meta
  }
  if (spec.pending) meta.pending = spec.pending
  const base = { path: spec.path, name: spec.name, meta }
  if (spec.component) return { ...base, component: spec.component } as RouteRecordRaw
  return { ...base, redirect: spec.redirectTo as RouteRecordRaw['redirect'] } as RouteRecordRaw
}

// 老链接兜底：旧的扫码/交接/上线码链接落到唯一入口，不让用户看到空白页。
const compat: RouteRecordRaw[] = [
  // 无身份时不能裸落 /messages 空壳：首启一律回欢迎页（App.vue 覆盖层同口径）。
  { path: '/', redirect: landingRoute },
  { path: '/claim', redirect: (to: RouteLocation) => ({ path: '/add-device', query: to.query }) },
  { path: '/pair', redirect: '/devices' },
  { path: '/grant', redirect: '/devices' },
  { path: '/:pathMatch(.*)*', redirect: landingRoute }
]

/**
 * PC / 平板专用整页路由（不属于 59 条手机路由契约，故独立注册）。
 * 画布桌面三栏（#pc-main/#pc-window/#tablet-landscape）由这 5 个 view 实现，
 * 它们自带 rail+列表+聊天+资料栏，shell='B' 裸壳整页渲染，不再套 App.vue 两栏壳。
 * 放在通配之前注册，避免被兜底吞掉。
 */
const desktopRoutes: RouteRecordRaw[] = [
  { path: '/pc', name: 'pc-main', component: () => import('./views/PCMainView.vue'),
    meta: { shell: 'B', name: 'pc-main', titleKey: 'route.pc-main', title: '消息 · NoChat' } },
  { path: '/pc/contacts', name: 'pc-contacts', component: () => import('./views/PCContactsView.vue'),
    meta: { shell: 'B', name: 'pc-contacts', titleKey: 'route.pc-contacts', title: '通讯录 · NoChat' } },
  { path: '/pc/circle', name: 'pc-circle', component: () => import('./views/PCCircleView.vue'),
    meta: { shell: 'B', name: 'pc-circle', titleKey: 'route.pc-circle', title: '圈子 · NoChat' } },
  { path: '/pc/settings', name: 'pc-settings', component: () => import('./views/PCSettingsView.vue'),
    meta: { shell: 'B', name: 'pc-settings', titleKey: 'route.pc-settings', title: '设置 · NoChat' } },
  { path: '/tablet', name: 'tablet-chat', component: () => import('./views/TabletChatView.vue'),
    meta: { shell: 'B', name: 'tablet-chat', titleKey: 'route.tablet-chat', title: '消息 · NoChat' } },
]

/**
 * 视频号发布页：只新增这一条静态路由，不进入 66 条 ROUTE_SPECS 契约。
 * 放在动态 /v/:pub 之前，避免 /v/publish 被作者页吞掉。
 */
const videoPublishRoute: RouteRecordRaw = {
  path: '/v/publish',
  name: 'video-publish',
  component: () => import('./views/VideoPublishView.vue'),
  meta: { shell: 'B', name: 'video-publish', titleKey: 'route.video-publish', title: '发布视频' }
}

export const routes: RouteRecordRaw[] = [videoPublishRoute, ...ROUTE_SPECS.map(toRecord), ...desktopRoutes, ...compat]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

// v1.1 遇见路由守卫：从未设置 → 设置/隐私；已设置但下线/到期 → 设置；已上线 → 广场。
// 名片、收件箱、临时对话、设置页本身允许直达，由页面自己展示缓存/过期态。
router.beforeEach(async to => {
  if (!to.path.startsWith('/meet')) return true
  if (!['/meet'].includes(to.path)) return true
  try {
    const store = useAppStore()
    if (!store.meetStatus) await store.meetRefresh()
    const status = store.meetStatus?.status
    if (status === 'online') return true
    if (status === 'never') return '/meet/setup'
    if (status === 'offline' || status === 'expired' || status === 'revoked') return '/meet/setup'
    return true
  } catch { return true }
})

// 2026-12-19：新版本发布后，旧 PWA 里引用的旧 chunk 名已不存在 → 动态 import 失败 → 点了没反应
// （老板实测：手机 PWA 点不开「关于」）。捕获一次自动刷新拿新版本，成功后清标记避免循环。
router.onError((err) => {
  if (typeof window === 'undefined') return
  const msg = String((err as Error)?.message || err || '')
  if (!/dynamically imported module|Loading chunk|Importing a module script failed|Failed to fetch/i.test(msg)) return
  try {
    if (sessionStorage.getItem('nochat:chunk-reload') === '1') return
    sessionStorage.setItem('nochat:chunk-reload', '1')
  } catch { /* ignore */ }
  window.location.reload()
})

// 标题跟随路由（02 篇 §3.1 titleKey）。i18n 接管后这里改成按 titleKey 取词条即可。
router.afterEach((to) => {
  try { sessionStorage.removeItem('nochat:chunk-reload') } catch { /* ignore */ }
  if (typeof document === 'undefined') return
  const title = (to.meta as Record<string, unknown>).title
  // BUG-1 修复：PC/平板 5 条路由的 title 已自带「· NoChat」，不再重复拼成「消息 · NoChat · NoChat」。
  if (typeof title !== 'string' || !title || title === DEFAULT_TITLE) {
    document.title = DEFAULT_TITLE
    return
  }
  document.title = /[·•]\s*NoChat$/.test(title) ? title : `${title} · NoChat`
})

export default router



