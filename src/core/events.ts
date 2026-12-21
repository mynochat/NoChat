// 事件层：把消息封装成 Nostr 风格签名事件。中继只见密文与路由标签，看不到内容。
//
// 标签纪律（03 §2.4）：这里只允许出现 TAGS.xxx，禁止裸写 'p' / 'g' / 'v' 之类的字符串。
// 新增标签字母前必须先改 types.ts 的 TAGS 与 03 篇 §2.4.1/§2.4.2。
import { PROTOCOL_VERSION, TAGS, firstTag, tagValues, type WireEvent, type Profile, type LocationPayload } from './types'
import { sign, verify, toHex, fromHex } from './crypto'

export interface MessageBody {
  v: string
  type: 'text' | 'voice' | 'image' | 'emoji' | 'file' | 'group-key'
  text?: string
  media?: { mime: string; dataUrl: string; durationMs?: number; fileName?: string }
  location?: LocationPayload
  clientId: string
  seq?: number        // 会话内递增序号，接收端据此防重放/乱序（老消息无此字段）
  groupId?: string   // group-key 分发的群 id
  key?: string       // group-key 分发的新群钥匙
  keyVersion?: number // 群钥匙版本号，递增防重放
  replyTo?: string   // 引用消息：被引用消息的事件 id
  forwarded?: boolean // 转发消息标记
  forwardFrom?: string // 转发消息的原作者摘要（昵称/公钥前缀）
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return toHex(buf)
}

export async function buildSignedEvent(
  edSeedHex: string,
  edPubHex: string,
  kind: number,
  tags: string[][],
  content: string
): Promise<WireEvent> {
  const created_at = Math.floor(Date.now() / 1000)
  const base = JSON.stringify([0, edPubHex, created_at, kind, tags, content])
  const id = await sha256Hex(base)
  const sig = await sign(edSeedHex, id)
  return { id, pub: edPubHex, created_at, kind, tags, content, sig }
}

export async function verifyEvent(ev: WireEvent): Promise<boolean> {
  const base = JSON.stringify([0, ev.pub, ev.created_at, ev.kind, ev.tags, ev.content])
  const id = await sha256Hex(base)
  if (id !== ev.id) return false
  return verify(ev.pub, ev.sig, ev.id)
}

// ---------- 路由标签构造器（唯一出口，业务代码只用这些函数） ----------

/** 版本位：所有对外事件都带 ['v','1'] */
function versionTag(): string[] { return [TAGS.version, PROTOCOL_VERSION] }

/** 1026 分布式推送节点公告：p=nodePub，d=deviceId，t=name，v=1。 */
export function pushNodeAnnounceTags(nodePub: string, deviceId: string, name: string): string[][] {
  return [[TAGS.recipient, nodePub], [TAGS.device, deviceId], [TAGS.topic, name], versionTag()]
}

/** 1037 唤醒授权：p=nodePub，o=ownerPub，d=deviceId，x=expirySec，v=1。 */
export function wakeGrantTags(nodePub: string, ownerPub: string, deviceId: string, expirySec: number): string[][] {
  return [[TAGS.recipient, nodePub], [TAGS.owner, ownerPub], [TAGS.device, deviceId], [TAGS.expire, String(expirySec)], versionTag()]
}

/** 1004 零内容推送提示：p/to、e、t、x、d、v。 */
export function pushHintTags(toPub: string, eventId: string, type: string, ttlSec: number, deviceId: string): string[][] {
  return [[TAGS.recipient, toPub], [TAGS.event, eventId], [TAGS.topic, type], [TAGS.expire, String(ttlSec)], [TAGS.device, deviceId], versionTag()]
}

export function dmTags(toPub: string): string[][] {
  return [[TAGS.recipient, toPub], versionTag()]
}
export function groupTags(groupId: string): string[][] {
  return [[TAGS.group, groupId], versionTag()]
}
/** 1043 群元数据：g + v + r(rev)；toPub 存在时补 p，兼容现网只订阅 #p 的中继。 */
export function groupMetaTags(groupId: string, rev: number, toPub?: string): string[][] {
  const tags: string[][] = [[TAGS.group, groupId], versionTag(), [TAGS.role, String(rev)]]
  if (toPub) tags.push([TAGS.recipient, toPub])
  return tags
}
/** 1042 解散通知：g + v（逐成员副本补 p）。 */
export function groupDismissTags(groupId: string, toPub?: string): string[][] {
  const tags: string[][] = [[TAGS.group, groupId], versionTag()]
  if (toPub) tags.push([TAGS.recipient, toPub])
  return tags
}
/** 1044 群昵称：g + v（逐成员副本补 p）；content 由群钥加密。 */
export function groupNickTags(groupId: string, toPub?: string): string[][] {
  const tags: string[][] = [[TAGS.group, groupId], versionTag()]
  if (toPub) tags.push([TAGS.recipient, toPub])
  return tags
}
/** 1040 扫码入群申请：p=审批人，g=群 id。 */
export function groupJoinRequestTags(groupId: string, approver: string): string[][] {
  return [[TAGS.group, groupId], [TAGS.recipient, approver], versionTag()]
}
/** 1041 入群审批结果：p=申请人，g=群 id。 */
export function groupJoinDecideTags(groupId: string, applicant: string): string[][] {
  return [[TAGS.group, groupId], [TAGS.recipient, applicant], versionTag()]
}
/** 发给我自己（备份/自我副本/自我副本）：p = 我的 pubkey */
export function selfTags(myPub: string): string[][] {
  return [[TAGS.recipient, myPub], versionTag()]
}
/** 设备清单类：p = 自己，d = 目标/发布设备 */
export function deviceTags(myPub: string, deviceId: string): string[][] {
  return [[TAGS.recipient, myPub], [TAGS.device, deviceId], versionTag()]
}
/** 同号其他设备之间的端到端同步副本：p/d/sid */
export function syncTags(myPub: string, deviceId: string, sid: string): string[][] {
  return [[TAGS.recipient, myPub], versionTag(), [TAGS.device, deviceId], [TAGS.sid, sid]]
}
/** 同一 WiFi 直连信令：发给自己的目标设备 */
export function directTags(myPub: string, toDevice: string, sessionId: string): string[][] {
  return [[TAGS.recipient, myPub], [TAGS.device, toDevice], [TAGS.shard, sessionId], versionTag()]
}
/** 添加设备交接：只带 claim 会话标签（新设备按 #claim 订阅等待批准） */
export function claimTags(sessionId: string): string[][] {
  return [[TAGS.claim, sessionId], versionTag()]
}
/** NC号声明：p = 自己，n = 号码 */
export function ncTags(myPub: string, number: string): string[][] {
  return [[TAGS.recipient, myPub], [TAGS.ncNumber, number], versionTag()]
}
/** 版本信标：t = 主题串 */
export function versionTags(): string[][] {
  return [[TAGS.topic, 'version'], versionTag()]
}
/** 资料包：只带版本位 */
export function profileTags(): string[][] {
  return [versionTag()]
}
/** 撤回：e = 被撤回的消息事件 id；单聊带 p，群聊带 g */
export function recallTags(targetEventId: string, route: { toPub?: string; groupId?: string }): string[][] {
  const tags: string[][] = [[TAGS.event, targetEventId]]
  if (route.toPub) tags.push([TAGS.recipient, route.toPub])
  if (route.groupId) tags.push([TAGS.group, route.groupId])
  tags.push(versionTag())
  return tags
}

// ---------- 圈子（03 §7）：作者用 o，不用 p（p = 最终接收者；feed 靠 authors 订阅） ----------

/** 1018 索引事件：q = 取件暗号，o = 作者，k = 阈值，t = 发布 Unix 秒 */
export function circlePostTags(q: string, author: string, k: number, createdAtSec: number): string[][] {
  return [[TAGS.query, q], [TAGS.owner, author], [TAGS.threshold, String(k)], [TAGS.topic, String(createdAtSec)], versionTag()]
}
/** 1019 碎片事件：q + o + s="i/n" + k + h(前16hex) + x(过期 Unix 秒) + r=角色 */
export function circleChunkTags(p: {
  q: string; author: string; index: number; total: number; k: number
  hash16: string; expireAtSec: number; role?: string
}): string[][] {
  return [
    [TAGS.query, p.q],
    [TAGS.owner, p.author],
    [TAGS.shard, `${p.index}/${p.total}`],
    [TAGS.threshold, String(p.k)],
    [TAGS.hash, p.hash16],
    [TAGS.expire, String(p.expireAtSec)],
    [TAGS.role, p.role ?? 'cache'],
    versionTag()
  ]
}
/** 1024 短视频清单：q=取件暗号，o=作者，k=片数，t=时长秒，x=过期 Unix 秒 */
export function circleVideoManifestTags(p: {
  q: string; author: string; chunks: number; durationSec: number; expireAtSec: number
}): string[][] {
  return [
    [TAGS.query, p.q], [TAGS.owner, p.author],
    [TAGS.threshold, String(p.chunks)], [TAGS.topic, String(p.durationSec)],
    [TAGS.expire, String(p.expireAtSec)], versionTag()
  ]
}

/** 1025 短视频分片：q + o + s="i/n" + h=前16hex + x=过期 Unix 秒 */
export function circleVideoChunkTags(p: {
  q: string; author: string; index: number; total: number; hash16: string; expireAtSec: number
}): string[][] {
  return [
    [TAGS.query, p.q], [TAGS.owner, p.author],
    [TAGS.shard, p.index + "/" + p.total], [TAGS.hash, p.hash16],
    [TAGS.expire, String(p.expireAtSec)], versionTag()
  ]
}

/** 1023 取件请求：have 只放 content，不占标签字母 */
export function circleFetchTags(q: string): string[][] {
  return [[TAGS.query, q], versionTag()]
}

/** 分片标签解析："i/n" → {index,total}；格式不合法返回 null（不静默猜） */
export function parseShardTag(s: string | undefined): { index: number; total: number } | null {
  if (!s) return null
  const m = /^(\d{1,2})\/(\d{1,2})$/.exec(s)
  if (!m) return null
  const index = Number(m[1]); const total = Number(m[2])
  if (total <= 0 || index < 0 || index >= total) return null
  return { index, total }
}

/** 从事件里读回路由信息（接收侧统一入口，替代各处 ev.tags.find(t => t[0] === 'p')） */
export function readRoute(tags: string[][]): { to?: string; groupId?: string; device?: string; sid?: string; eventId?: string; claim?: string } {
  return {
    to: firstTag(tags, TAGS.recipient),
    groupId: firstTag(tags, TAGS.group),
    device: firstTag(tags, TAGS.device),
    sid: firstTag(tags, TAGS.sid),
    eventId: firstTag(tags, TAGS.event),
    claim: firstTag(tags, TAGS.claim)
  }
}

/** 事件引用的全部值（010 引用/撤回校验用；一个事件可引用多条） */
export function referencedEventIds(tags: string[][]): string[] {
  return tagValues(tags, TAGS.event)
}

export function bodyToJson(body: MessageBody): string { return JSON.stringify(body) }
export function jsonToBody(s: string): MessageBody {
  const b = JSON.parse(s)
  if (b?.v !== PROTOCOL_VERSION) throw new Error('incompatible message version')
  return b
}

// 资料签名包：content = JSON(profile without sig)，sig 覆盖它
export function profileCanonical(p: Omit<Profile, 'sig'>): string {
  return JSON.stringify([p.pubkey, p.xpub, p.displayName, p.realName, p.avatar, p.bio, p.updatedAt])
}
