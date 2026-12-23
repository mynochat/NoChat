// 核心数据模型与接口契约。所有模块以此为准。

// 身份密钥（全部仅存本地）。由 12 字节身份码种子确定性派生。
export interface IdentityKeys {
  seedHex: string     // 12B 种子（=身份码还原出的东西）
  edSeedHex: string   // 32B Ed25519 私钥种子
  xSeedHex: string    // 32B X25519 私钥种子
  edPubHex: string    // 身份 ID
  xPubHex: string     // 加密公钥
}

export interface Profile {
  pubkey: string        // Ed25519 公钥 = 身份 ID
  xpub: string          // X25519 公钥 = 加密用（随签名资料发布）
  displayName: string   // 昵称
  realName: string      // 真名，可空
  avatar: string        // dataURL 或内置头像标识，可空
  bio: string           // 签名，可空
  sig: string           // 私钥对资料规范串的签名
  updatedAt: number
}

export interface Contact {
  pubkey: string
  remark: string        // 仅本地，不传播
  profile?: Profile     // 缓存的名片
  addedAt: number
}

export interface Member {
  pubkey: string
  invitedBy: string     // 谁拉进来的（pubkey），用于「谁拉谁负责」
  /** 群昵称（R2：补进公共 Member 类型，避免各处 casts） */
  groupNick?: string
  groupNickAt?: number
}

export interface Group {
  id: string            // 随机 group_id
  name?: string         // 群名（本地可改；老数据无此字段，UI 显示「群聊」）
  announcement?: string // 群公告（本地可改）
  key: string           // base64 群对称密钥（仅本地）
  keyVersion: number    // 群钥匙版本号，递增防重放
  members: Member[]
  createdAt: number
  owner?: string
  admins?: string[]
  metaRev?: number
  joinPolicy?: 'confirm' | 'open'
  metaCreatedAtSec?: number
}

export type MessageStatus = 'sending' | 'sent' | 'failed' | 'retrying'
export type MessageType = 'text' | 'voice' | 'image' | 'emoji' | 'file'

// 媒体载荷（图片/语音在发送前加密，明文仅本地留存用于展示）
export interface LocationPayload {
  lat: number
  lng: number
  name: string
}

export interface MediaPayload {
  mime: string
  dataUrl: string     // 本地明文 dataURL（仅本机存储展示）
  durationMs?: number // 语音时长
  fileName?: string   // 文件名（自我副本）
  cipher?: string     // 加密后的 dataURL（走中继传输）
}

export interface Message {
  id: string            // 事件 id
  convId: string        // 会话 id：单聊=对方 pubkey；群聊=group id；自我副本='self'
  kind: 'dm' | 'group'
  from: string          // 发送者 pubkey
  to?: string           // 单聊接收者
  groupId?: string
  type: MessageType     // 文字/语音/图片/表情
  plaintext: string     // 文本或表情；图片的 dataURL 见 media
  media?: MediaPayload  // 图片/语音载荷
  location?: LocationPayload // 位置消息（明文文本 + 坐标）
  ciphertext: string    // 原始密文（审计/重解用）
  ts: number            // 唯一排序依据（ev.created_at * 1000，秒级）
  status: MessageStatus
  seq?: number        // 发送端本地单调计数，只用于同一发送端内检测重放/丢失（不跨设备比较）
  clientId?: string   // 发送端生成的全局唯一 id，跨设备去重（L2 去重主键）
  syncedFrom?: string // 来自另一台设备的同步副本（记录发送端 deviceId，仅调试/角标用）
  recalled?: boolean  // 已撤回：保留记录与时间，不展示原文/媒体
  replyTo?: string    // 引用消息：被引用消息的 id
  forwarded?: boolean // 转发消息标记
  forwardFrom?: string // 转发消息的原作者摘要（昵称或公钥前缀）
}

// 中继上传输的事件（Nostr 风格），密文 + 签名，中继看不到内容
export interface WireEvent {
  id: string
  pub: string           // 发布者公钥
  created_at: number
  kind: number          // 见 EVENT_KIND（禁止裸写数字）
  tags: string[][]      // 见 TAGS：[['p', 接收者], ['g', groupId], ['v','1']]
  content: string       // 密文（或资料签名包）
  sig: string
}

// ============================================================
// 协议常量：唯一真源。业务代码禁止裸写 kind 数字与 tag 字符串。
// 权威编号见 docs/dev-spec/03-协议与数据模型.md §2.4 / §2.5 / §2.6.1。
// 纪律：已发布的值永不修改、永不复用空号；新增只能追加。
// ============================================================

/** 事件 kind 唯一字典（1001–1017 已上线冻结；1018–1023 圈子；1030–1039 控制+分布式；1040–1044 群） */
export const EVENT_KIND = Object.freeze({
  // ---- 1001–1017：v0.4.0 已上线，冻结，不得改值/改语义 ----
  DM: 1001,                      // 单聊
  GROUP: 1002,                   // 群聊
  PROFILE: 1003,                 // 资料包
  PUSH_HINT: 1004,               // 推送提示（保留未启用）
  BACKUP: 1005,                  // 备份
  FRIEND_REQUEST: 1006,          // 扫码=拨号：请求加好友，content 加密给对方
  FRIEND_ACCEPT: 1007,           // 通过=接听：同意后互进通讯录，content 加密给请求方
  DEVICE_ANNOUNCE: 1008,         // 设备上线广播：让同号的其他设备发现彼此
  DEVICE_REVOKE: 1009,           // 移出某设备：身份私钥签名 + rev 防重放；目标设备软下线
  /** @deprecated 主副设备模型的遗留：三端平等后不再有「重新授权上线」。仅保留常量值避免旧数据误判。 */
  DEVICE_GRANT: 1010,
  /** @deprecated 主副设备模型的遗留：不再有「控制权转移」。仅保留常量值。 */
  DEVICE_ROTATE: 1011,
  NC_CLAIM: 1012,                // NC号声明：签名公布「这个号 -> 我的名片」
  SELF_NOTE: 1013,               // 自我副本（旧版）。兼容接收，新发送走 SELF_SYNC
  DIRECT_SIGNAL: 1014,           // 同一 WiFi 直连：交换 WebRTC 连接信息
  VERSION_BEACON: 1015,          // 版本信标：签名广播「我在用 vX」
  IDENTITY_HANDOFF: 1016,        // 身份交接：老设备用新设备临时公钥加密 12 词身份码
  SELF_SYNC: 1017,               // 多端同步：消息副本 + 通讯录/群/设置/设备清单增量

  // ---- 1018–1023：圈子段（03 §7）----
  CIRCLE_POST: 1018,             // 圈子动态索引（明文元数据 + 签名，正文在碎片里）
  CIRCLE_CHUNK: 1019,            // 圈子密文碎片（RS(5,8)，片 ≤ 32 KiB）
  CIRCLE_COMMENT: 1020,          // 圈子评论（postKey 加密）
  CIRCLE_LIKE: 1021,             // 圈子点赞（明文 {q, act, ts}）
  CIRCLE_TOMBSTONE: 1022,        // 圈子删除墓碑
  CIRCLE_FETCH: 1023,            // 圈子取件请求（缺哪几片）

  // ---- 1024–1025：圈子短视频段（只增不改；1018–1023 已占）----
  CIRCLE_VIDEO_MANIFEST: 1024,   // 短视频清单：明文元数据 + postKey 信封
  CIRCLE_VIDEO_CHUNK: 1025,      // 短视频分片：48KB 密文片 + SHA256 校验
  PUSH_NODE_ANNOUNCE: 1026,      // 分布式推送节点公告：签名公开，零内容索引

  // ---- 1030–1039：消息控制段 + 分布式段（编号以 03 §2.5 总表为准）----
  MSG_RECALL: 1030,              // 撤回（主标签 e = 被撤回的消息 id）
  RECOVER_REQ: 1031,             // 05：恢复请求
  RECOVER_RES: 1032,             // 05：恢复应答
  KEEPALIVE: 1033,               // 05：保活/心跳
  SHARD_REQ: 1034,               // 05：分片请求
  SHARD_RES: 1035,               // 05：分片应答
  SHARD: 1036,                   // 05：分片本体
  WAKE_GRANT: 1037,             // 04：唤醒授权（原 1018 撞号，已挪出）
  MSG_READ: 1038,               // MSG-25：已读回执（1034 已被 SHARD_REQ 占用，改用 1038）
  MSG_DELIVERED: 1039,          // 投递回执：证明目标设备已收到原事件，发件人据此结束中转

  // ---- 1040–1049：群段（03 §5）----
  GROUP_JOIN_REQUEST: 1040,      // 扫码入群申请
  GROUP_JOIN_DECIDE: 1041,       // 批准/拒绝
  GROUP_DISMISS: 1042,           // 解散通知
  GROUP_META: 1043,              // 群元数据（群主/管理员/转让，rev + LWW）
  GROUP_NICK: 1044,               // 群昵称

  // ---- 1050+：通话段（语音/视频 WebRTC 信令）----
  CALL_SIGNAL: 1050,             // 通话信令：offer/answer/ice/bye，content 加密给对端
  TERMINAL_RELAY_ANNOUNCE: 1051, // 终端转话站公告：在线终端声明可缓存/转发（零内容）
  TERMINAL_RELAY_SIGNAL: 1052,   // 终端转话站 P2P 信令：offer/answer，加密给目标终端所属身份

  // ---- 1060–1066：社交段（Lead 2026-12-13 裁决：1018–1022 已被圈子占用，改用空闲号段）----
  INTRO: 1060,                   // 好友介绍：content 加密给接收方，p=接收者
  AREA_CARD: 1061,               // 遇见区域名片：公开签名名片，a=区域
  AREA_REVOKE: 1062,             // 遇见名片下架：仅从广场移除
  HELLO: 1063,                   // 遇见打招呼：加密给对方临时公钥，p=对方临时公钥
  HELLO_REPLY: 1064,             // 回应招呼 / 交换真实名片（加好友）
  MEET_MEDIA_MANIFEST: 1065,     // 遇见图片清单：cid/mime/size/逐片 SHA256，加密给临时身份
  MEET_MEDIA_CHUNK: 1066,        // 遇见图片分片：32KiB 明文片，加密给临时身份，p=对方临时公钥
} as const)

export type EventKind = (typeof EVENT_KIND)[keyof typeof EVENT_KIND]

/** 全部已分配 kind 值（测试与"未知 kind 一律忽略"路径共用） */
export const EVENT_KIND_VALUES: readonly EventKind[] = Object.freeze(Object.values(EVENT_KIND))

/** kind 是否已登记（未登记 = 新版本事件，老端必须忽略而不是报错） */
export function isKnownKind(kind: number): kind is EventKind {
  return (EVENT_KIND_VALUES as readonly number[]).includes(kind)
}

/** kind 值 → 常量名（日志/审计/测试可读性用，**不要**拿它做业务分支） */
// 低版本 iOS 兼容：Object.fromEntries 在 iOS 12 不存在，改等价循环（无运行时差异）。
export const EVENT_KIND_NAME: Readonly<Record<number, keyof typeof EVENT_KIND>> = Object.freeze(
  (() => {
    const out = {} as Record<number, keyof typeof EVENT_KIND>
    for (const [name, value] of Object.entries(EVENT_KIND)) out[value as number] = name as keyof typeof EVENT_KIND
    return out
  })()
)

/** kind 值 → 常量名；未登记返回 undefined（不抛错：未知 kind 必须能安全忽略） */
export function kindName(kind: number): keyof typeof EVENT_KIND | undefined {
  return EVENT_KIND_NAME[kind]
}

/**
 * 标签命名空间（03 §2.4）。一个字母一个语义；`e`=事件引用（NIP-01），`ep`=身份代数（epoch 已作废），`o`=归属身份。
 * 扩展字母（o/ep/h/a/r/k/x）语义由 05 篇定义，本篇只承认；新增字母必须先登记 03 §2.4 再改这里。
 */
export const TAGS = Object.freeze({
  // ---- 核心字母（03 定义）----
  recipient: 'p',   // 最终接收者 pubkey hex（订阅路由主键）
  group: 'g',       // 群 id（UUID）
  version: 'v',     // 协议版本（唯一版本位）
  device: 'd',      // 设备 id：发布设备或目标设备
  sid: 'sid',       // 副本对应的消息业务 id（clientId）
  event: 'e',       // 事件 id（NIP-01 事件引用）：撤回/引用的目标
  query: 'q',       // 圈子对象取件暗号（16B 随机 → 32 hex）
  shard: 's',       // 按 kind 域解释：1014=直连 sessionId；1019=分片序号 "i/n"
  claim: 'claim',   // 添加设备交接的会话标签（sessionId）
  ncNumber: 'n',    // 按 kind 域解释：1012=NC号；分布式事件=nonce
  topic: 't',       // 按 kind 域解释：1015=主题串；分布式事件=Unix 秒

  // ---- 扩展字母（05 定义）----
  owner: 'o',       // 归属身份 pubkey（这条数据属于谁）
  epoch: 'ep',      // 身份代数（从 1 起）。⚠ 不是 `e`
  hash: 'h',        // 内容指纹（b64url / 前 16 hex）
  audience: 'a',    // 受众标签（HMAC，中继不可反推）
  role: 'r',        // 持有角色：author/recipient/cache/relay/guardian
  threshold: 'k',   // 还原阈值 k（任意 k 片可还原）
  expire: 'x'       // 过期时间（Unix 秒；0 = 只留本地）
} as const)

export type TagName = keyof typeof TAGS
export type TagKey = (typeof TAGS)[TagName]

/** 全部已登记 tag key（CI 断言「没有未登记的裸写 tag key」用） */
export const TAG_KEYS: readonly TagKey[] = Object.freeze(Object.values(TAGS))

/** 核心字母（03 §2.4.1 定义） */
export const CORE_TAG_KEYS: readonly TagKey[] = Object.freeze([
  TAGS.recipient, TAGS.group, TAGS.version, TAGS.device, TAGS.sid,
  TAGS.event, TAGS.query, TAGS.shard, TAGS.claim, TAGS.ncNumber, TAGS.topic
])

/** 扩展字母（05 定义，03 §2.4.2 只承认） */
export const EXT_TAG_KEYS: readonly TagKey[] = Object.freeze([
  TAGS.owner, TAGS.epoch, TAGS.hash, TAGS.audience, TAGS.role, TAGS.threshold, TAGS.expire
])

/**
 * tag key 是否已登记。⚠ 未登记**不是错误**：03 §2.4.3 规定未知 tag key 必须忽略，
 * 这个函数只用于发送侧自检与 CI 断言，接收侧不得用它拒收事件。
 */
export function isKnownTag(key: string): key is TagKey {
  return (TAG_KEYS as readonly string[]).includes(key)
}

/** Nostr 过滤器用的带井号标签名：TAGS.recipient → '#p' */
export function tagFilter(key: TagKey): `#${TagKey}` {
  return `#${key}`
}

/** 取某个标签的全部值（同一标签可出现多次，如多片 ['s','1/8'] ['s','2/8']） */
export function tagValues(tags: string[][], key: TagKey): string[] {
  const out: string[] = []
  for (const t of tags) if (t[0] === key && typeof t[1] === 'string') out.push(t[1])
  return out
}

/** 取第一个匹配的标签值（路由用：p / g / d / e …） */
export function firstTag(tags: string[][], key: TagKey): string | undefined {
  return tags.find(t => t[0] === key)?.[1]
}

/** 判断是否含某标签（可选同时比对值） */
export function hasTag(tags: string[][], key: TagKey, value?: string): boolean {
  return tags.some(t => t[0] === key && (value === undefined || t[1] === value))
}

// 一台同号设备（三端平等，没有主副之分）
export interface DeviceInfo {
  id: string            // 设备唯一标识（本机首次启动生成，写进各端清单）
  type: 'phone' | 'tablet' | 'desktop'
  name: string          // 友好名称，如「我的手机」
  ts: number            // 最近一次上线时间
  addedBy?: string      // 谁把它加进清单的（deviceId）
  status?: 'active' | 'removed'  // 移出=软下线：不再同步，但本地旧数据仍在（无中心做不到远程销毁）
  rev?: number          // 最后一次变更的时间戳（冲突解决：rev 大者赢）
  /** 被连设备的本机名称与基础信息（桌面壳/浏览器提供），用于去重和展示 */
  machineKey?: string
  profile?: { name?: string; os?: string; arch?: string; appVersion?: string; ua?: string }
  /** 该设备默认承担的互助转话站节点能力（登录即生效） */
  relay?: { kind: string; name: string; enabled: boolean; capabilities: readonly string[] }
}

// ---------- 多端同步包（SELF_SYNC / kind 1017） ----------

/** 同步对象类别：联系人 / 群 / 设置项 / 设备清单 */
export type SyncOp =
  | { op: 'contact'; act: 'put'; entry: Contact; rev: number; device: string }
  | { op: 'contact'; act: 'del'; pubkey: string; rev: number; device: string }
  | { op: 'group'; act: 'put'; entry: Group; rev: number; device: string }
  | { op: 'group'; act: 'del'; id: string; rev: number; device: string }
  | { op: 'setting'; key: SyncSettingKey; value: any; rev: number; device: string }
  | { op: 'device'; entry: DeviceInfo; rev: number; device: string }
  | { op: 'profile'; entry: Profile; rev: number; device: string }

/** 会跨端同步的设置项（外观是 localStorage，由 theme.ts 单独走 setting 通道） */
export type SyncSettingKey = 'theme' | 'msgBackupEnabled' | 'relays' | 'circleCover'

/** 全量快照：新设备首次接入 / 离线太久补拉 */
export interface SyncSnapshot {
  op: 'snapshot'
  contacts: Contact[]
  groups: Group[]
  settings: Partial<Record<SyncSettingKey, any>>
  devices: DeviceInfo[]
  profile?: Profile
  rev: number
  device: string
}

/** 消息副本：把「我发出去的那条」再给自己留一份，让同号的其他端也能看到 */
export interface SelfSyncMsg {
  op: 'msg'
  sid: string                       // = 消息 body.clientId
  conv: string                      // 对方pub / groupId / 'self'
  kind: 'dm' | 'group' | 'note'
  from: string                      // = myPub
  body: { v: string; type: MessageType | 'group-key'; text?: string; media?: MediaPayload; location?: LocationPayload; clientId: string; seq?: number; replyTo?: string; forwarded?: boolean; forwardFrom?: string }
  orig?: { kind: number; tags: string[][]; content: string }  // 原始对外事件（审计/重签）
  ts: number
}

/** 自我副本副本：op:'note'，body 与 op:'msg' 一致（统一处理路径） */
export interface SelfSyncNote {
  op: 'note'
  sid: string
  conv: string
  kind: 'note'
  from: string
  body: { v: string; type: MessageType | 'group-key'; text?: string; media?: MediaPayload; location?: LocationPayload; clientId: string; seq?: number; replyTo?: string; forwarded?: boolean; forwardFrom?: string }
  orig?: { kind: number; tags: string[][]; content: string }
  ts: number
}

/** 所有 SELF_SYNC(1017) 事件的可能载荷 */
export type SelfSyncPacket = SelfSyncMsg | SelfSyncNote | SyncOp | SyncSnapshot

// 收到的好友请求（收件箱，临时状态，不进身份码）
export interface FriendRequest {
  pub: string        // 请求方身份公钥
  card: Profile      // 请求方签名名片（已验签）
  greeting: string   // 请求方留的一句话，如「我是小王」
  ts: number
}

export const PROTOCOL_VERSION = '1'

/** 1026 节点公告的公开内容：只含路由/订阅能力元数据，不含任何消息内容。 */
export interface PushNodeAnnouncement {
  v: 1
  pubkey: string
  xpub: string
  vapidPublicKey: string
  name: string
  ts: number
  relays: string[]
}

/** 本地节点视图：公告内容 + 发现时的路由信息。 */
export interface PushNode extends PushNodeAnnouncement {
  deviceId?: string
  eventId?: string
}

// 中继配置
export interface RelayConfig {
  url: string           // ws:// 或 wss://
  enabled: boolean
}

