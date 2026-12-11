import { createRouter, createWebHashHistory, type RouteRecordRaw, type RouteLocation, type RouteLocationRaw } from 'vue-router'
import { useAppStore } from './stores/app'

/**
 * 首启落地分家（纯函数，便于确定性单测）：无身份→欢迎页；有身份按微信式三端分流——
 * 手机进两栏消息壳 /messages，平板进平板整页 /tablet，桌面进 PC 三栏 /pc。
 * UA 判定与 core/device.ts::deviceType 保持一致（iPad/Tablet 优先于 Mobile）。
 */
export function resolveLanding(hasIdentity: boolean, ua: string, touchTablet = false): string {
  if (!hasIdentity) return '/welcome'
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || touchTablet) return '/tablet'
  if (/Android|iPhone|iPod|Mobile/i.test(ua)) return '/messages'
  return '/pc'
}

/** 无身份时 '/' 与通配不得裸落 /messages 空壳（首启统一回欢迎页）。 */
function landingRoute(): string {
  let hasIdentity = false
  try { hasIdentity = !!useAppStore().myPub } catch { /* 冷启动 store 未就绪 */ }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const touchTablet = typeof navigator !== 'undefined' && /Macintosh/i.test(ua)
    && (navigator as Navigator & { maxTouchPoints?: number }).maxTouchPoints > 1
  return resolveLanding(hasIdentity, ua, touchTablet)
}

// 路由总表：与 docs/dev-spec/02-前端架构规格.md §3.2（59 条）逐条对齐。
//
// 现状（第二波 ui 交付接入后）：
//   · 52 条已经落到真实组件（首波 18 条 + 本波接入的 34 个新建视图）。
//   · 其余 7 条仍用 redirect 落到最接近的既有屏，并带 meta.pending = '待交付组件名'：
//     identity-restore / contacts-groups / my-profile / add-friend-search /
//     add-friend-send / add-friend-pending / group-leave。
//     这几条第二波没有产出同名视图，保留"先有契约"的兜底，避免页面上任何跳转 404。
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
  // ---- 1–11 onboarding / 门禁 ----
  { name: 'welcome', path: '/welcome', shell: 'O', component: () => import('./views/WelcomeView.vue') },
  { name: 'identity', path: '/identity', shell: 'O', component: () => import('./views/IdentityView.vue') },
  { name: 'identity-create', path: '/identity/create', shell: 'O', component: () => import('./views/IdentityCreateView.vue') },
  // 第二波没有产出 IdentityRestoreView：恢复入口仍由 recovery 页承担（identity-restore 只做路径别名）
  { name: 'identity-restore', path: '/identity/restore', shell: 'O', redirectTo: '/recovery', pending: 'IdentityRestoreView' },
  { name: 'identity-scan', path: '/identity/scan', shell: 'O', component: () => import('./views/IdentityScanView.vue') },
  { name: 'identity-input', path: '/identity/input', shell: 'O', component: () => import('./views/IdentityInputView.vue') },
  { name: 'add-device', path: '/add-device', shell: 'O', component: () => import('./views/AddDeviceView.vue') },
  { name: 'recovery', path: '/recovery', shell: 'O', component: () => import('./views/RecoveryView.vue') },
  { name: 'lock', path: '/lock', shell: 'B', component: () => import('./views/LockView.vue'), meta: { fullscreen: true } },
  { name: 'unlock', path: '/unlock', shell: 'B', component: () => import('./views/LockView.vue'), meta: { fullscreen: true } },
  // 退出：只锁界面、保留记录（A-3）。LockView 见到 meta.action='logout' 就先执行 store.logout()
  { name: 'logout', path: '/logout', shell: 'B', component: () => import('./views/LockView.vue'), meta: { fullscreen: true, action: 'logout' } },

  // ---- 12–18 主壳：消息 / 搜索 / 圈子 / 通讯录 ----
  { name: 'messages', path: '/messages', shell: 'M', component: () => import('./views/MessagesView.vue'), meta: { tab: 'messages', pane: 'list' } },
  { name: 'search', path: '/search', shell: 'M', component: () => import('./views/SearchView.vue') },
  { name: 'circle', path: '/circle', shell: 'M', component: () => import('./views/CircleView.vue'), meta: { tab: 'circle' } },
  { name: 'circle-post', path: '/circle/post', shell: 'M', component: () => import('./views/CirclePostView.vue') },
  { name: 'circle-detail', path: '/circle/:postId', shell: 'M', component: () => import('./views/CircleDetailView.vue') },
  { name: 'contacts', path: '/contacts', shell: 'M', component: () => import('./views/ContactsView.vue'), meta: { tab: 'contacts' } },
  // 画布 #contacts-groups（L2910）：群聊列表独立屏，第二波补齐
  { name: 'contacts-groups', path: '/contacts/groups', shell: 'M', component: () => import('./views/ContactsGroupsView.vue') },

  // ---- 19–25 我 / 资料 / 身份码门禁 ----
  { name: 'me', path: '/me', shell: 'M', component: () => import('./views/MeView.vue'), meta: { tab: 'me' } },
  { name: 'me-qr', path: '/me/qr', shell: 'M', component: () => import('./views/MyQrView.vue') },
  { name: 'me-phrase', path: '/me/phrase', shell: 'M', component: () => import('./views/MyPhraseView.vue') },
  { name: 'me-phrase-reveal', path: '/me/phrase/reveal', shell: 'M', component: () => import('./views/MyPhraseShowView.vue') },
  // 画布 #my-profile（L1437）：我的资料展示屏，与 #me 个人中心是两张不同屏；第二波补齐
  { name: 'my-profile', path: '/me/profile', shell: 'M', component: () => import('./views/MyProfileView.vue') },
  { name: 'profile-edit', path: '/profile/edit', shell: 'M', component: () => import('./views/ProfileEditView.vue') },
  { name: 'friend-profile', path: '/contacts/:pub', shell: 'M', component: () => import('./views/FriendProfileView.vue') },

  // ---- 26–32 加好友 / 新的朋友 ----
  { name: 'add-friend', path: '/add-friend', shell: 'M', component: () => import('./views/AddFriendView.vue') },
  // AddFriendNoView 自己把「输入NC号 → 查找结果 → 发送申请 → 已发出」串成一页三态，
  // 所以 add-friend-search / add-friend-send 这两条没有独立组件，仍按 02 篇保留路径别名。
  { name: 'add-friend-no', path: '/add-friend/no', shell: 'M', component: () => import('./views/AddFriendNoView.vue') },
  { name: 'add-friend-search', path: '/add-friend/search', shell: 'M', redirectTo: to => ({ path: '/add-friend', query: { nc: String(to.query.nc || '') } }), pending: 'FriendSearchView' },
  { name: 'add-friend-send', path: '/add-friend/send', shell: 'M', redirectTo: to => ({ path: '/add-friend', query: { pub: String(to.query.pub || '') } }), pending: 'FriendAddView' },
  // 等待同意 / 对方视角由 FriendProfileView 的 pending 态承担（见 01 篇 S21），列表页落回 /requests
  { name: 'add-friend-pending', path: '/add-friend/pending', shell: 'M', redirectTo: '/requests', pending: 'FriendPendingView' },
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
  { name: 'settings', path: '/settings', shell: 'M', component: () => import('./views/SettingsView.vue') },
  { name: 'settings-language', path: '/settings/language', shell: 'M', component: () => import('./views/SettingsLanguageView.vue') },
  // 02 篇组件名是 NcNumberView，第二波实际交付的是 NcEditView（同一屏：编辑态 + 保存成功态）
  { name: 'settings-nc', path: '/settings/nc', shell: 'M', component: () => import('./views/NcEditView.vue') },
  // 老板反馈问题12/14：外观（主题+字体号）独立二级页，不在「我」一级铺开
  { name: 'settings-appearance', path: '/settings/appearance', shell: 'M', component: () => import('./views/AppearanceView.vue') },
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
  welcome: 'NoChat', // 欢迎页标签纯 NoChat（拼接处对等于 DEFAULT_TITLE 的标题不再加后缀）
  identity: '你的身份',
  'identity-create': '创建身份',
  'identity-restore': '找回身份',
  'identity-scan': '扫码找回',
  'identity-input': '输入身份码',
  'add-device': '添加这台设备',
  recovery: '输入身份码',
  lock: '已锁定',
  unlock: '扫码唤醒',
  logout: '退出登录',

  messages: '消息',
  search: '搜索',
  circle: '圈子',
  'circle-post': '发动态',
  'circle-detail': '动态详情',
  contacts: '通讯录',
  'contacts-groups': '群聊',

  me: '我',
  'me-qr': '我的二维码',
  'me-phrase': '我的身份码',
  'me-phrase-reveal': '我的身份码',
  'my-profile': '我的资料',
  'profile-edit': '编辑资料',
  'friend-profile': '联系人资料',

  'add-friend': '加好友',
  'add-friend-no': '加好友',
  'add-friend-search': '按 NC号查找',
  'add-friend-send': '发送好友请求',
  'add-friend-pending': '等待通过',
  'add-friend-scan': '扫码加好友',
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
  'settings-nc': '我的 NC号',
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

export const routes: RouteRecordRaw[] = [...ROUTE_SPECS.map(toRecord), ...desktopRoutes, ...compat]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

// 锁屏门禁（A-3）：锁着的时候只有 /lock /unlock /logout 能进，其余一律回锁屏页——
// 注意这里**只挡界面**，不碰任何数据（数据仍在 IndexedDB，S-7.2-2）。
// 带 ?next= 记住原目标，解锁后回跳（§3.1 守卫第 4 步）。
router.beforeEach((to) => {
  const locked = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('nochat_locked') === '1'
  if (!locked) return true
  if (to.name === 'lock' || to.name === 'unlock' || to.name === 'logout') return true
  // 目标是锁屏自己时不再套 next，否则解锁后会绕回锁屏
  return { name: 'lock', query: { next: to.fullPath } }
})

// 浏览器标题跟随路由（02 篇 §3.1 titleKey）。i18n 接管后这里改成按 titleKey 取词条即可。
router.afterEach((to) => {
  if (typeof document === 'undefined') return
  const title = (to.meta as Record<string, unknown>).title
  // 标题等于 DEFAULT_TITLE（如欢迎页）时不再拼接，避免「NoChat · NoChat」双标题
  document.title = typeof title === 'string' && title && title !== DEFAULT_TITLE ? `${title} · NoChat` : DEFAULT_TITLE
})

export default router
