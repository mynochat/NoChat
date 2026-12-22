// 群角色（群主 / 管理员）本地真源 + GROUP_META(1043) / GROUP_NICK(1044) /
// GROUP_DISMISS(1042) / GROUP_JOIN_REQUEST(1040) / GROUP_JOIN_DECIDE(1041) 同步。
// 规格：docs/dev-spec/03-协议与数据模型.md §5.1/§5.2/§5.5/§5.6/§5.7/§5.8/§5.9。
// 角色字段随 Group 记录存 IndexedDB（db.ts 的 groups store），绝不写 localStorage。
// ⚠ 本模块不修改 types.ts / db.ts（其它任务并行修改）：用本地扩展接口 + 结构兼容写入，
//   老群缺字段时按 §5.6 迁移：owner = members[0].pubkey，admins = []，metaRev = 0。
import { EVENT_KIND, TAGS, firstTag, type Group, type Member, type WireEvent } from './types'
import { getGroup, putGroup, getIdentity, getKV, setKV, delKV, delGroup, delMessagesByConv, getContact, getProfile } from './db'
import { buildSignedEvent, groupDismissTags, groupJoinDecideTags, groupJoinRequestTags, groupMetaTags, groupNickTags, verifyEvent } from './events'
import { relay } from './relay'
import { syncGroupPut, syncGroupDel } from './sync'
import { decryptFrom, decryptSym, encryptFor, encryptSym, sha256Hex } from './crypto'
import {
  applyGroupKeyProof, applyMemberChange, isGroupKeyProof, signGroupKeyProof,
  verifyGroupKeyProof, type GroupKeyAuthority, type GroupKeyProof,
  type GroupMemberRecord
} from './group-key'
export { signGroupKeyProof, verifyGroupKeyProof, applyGroupKeyProof, applyMemberChange } from './group-key'
export type { GroupKeyProof, GroupKeyAuthority, GroupMemberRecord } from './group-key'

type RoleValue = 'owner' | 'admin' | 'member'
interface RoleMember extends Member { role?: RoleValue; joinedAt?: number; groupNick?: string; groupNickAt?: number }
interface GroupWithRoles extends Group {
  owner?: string
  admins?: string[]
  joinPolicy?: 'confirm' | 'open'
  metaRev?: number
  /** 本地记录上一条 GROUP_META 的 created_at（秒），只用于同 rev 冲突裁决（§5.6）。 */
  metaCreatedAtSec?: number
  /** 被移出成员的墓碑；由 applyMemberChange 维护，供 sync.ts 做版本裁决。 */
  memberTombstones?: GroupMemberRecord[]
}

export interface GroupRoles {
  groupId: string
  owner: string
  admins: string[]
  rev: number
  /** 我在本群的角色文案（画布术语：群主 / 管理员 / 成员） */
  myRoleLabel: '群主' | '管理员' | '成员'
  isOwner: boolean
  isAdmin: boolean
}

export interface GroupRoleChange {
  groupId: string
  rev: number
  owner: string
  admins: string[]
  /** 已把事件写进至少一条在线转话站；false = 本机已落库但转话站没连上（不谎报成功） */
  published: boolean
}

export interface GroupMetaBody {
  g: string
  rev: number
  owner: string
  admins: string[]
  joinPolicy: 'confirm' | 'open'
  name: string
  announcement: string
  by: string
  ts: number
}

export interface GroupMetaChange {
  groupId: string
  rev: number
  name: string
  announcement: string
  published: boolean
}

export interface GroupDismissResult {
  groupId: string
  /** 至少一条转话站收下了 1042；false 表示本机已解散但通知没发出去 */
  published: boolean
  dismissed: boolean
}

export interface GroupNickChange {
  groupId: string
  nick: string
  published: boolean
}

export interface GroupInviteInfo {
  gid: string
  token: string
  expiresAtSec: number
  owner: string
  ownerXpub?: string
}

export interface GroupInvite extends GroupInviteInfo {
  code: string
}

export interface PendingGroupJoin {
  gid: string
  from: string
  xpub: string
  name: string
  ts: number
  token: string
  expiresAtSec: number
  eventId?: string
}

export interface GroupJoinRequestResult {
  status: 'sent' | 'already-member'
  groupId: string
  owner: string
  published: boolean
}

export interface GroupJoinDecision {
  groupId: string
  applicant: string
  approved: boolean
  published: boolean
}

const MAX_ADMINS = 5
const MAX_GROUP_NAME = 40
const MAX_ANNOUNCEMENT = 300
const MAX_GROUP_NICK = 20
export const GROUP_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** 群成员角色 → 画布中文文案（术语铁律：群主 / 管理员，不造别的叫法）。 */
export function roleLabel(role: RoleValue): '群主' | '管理员' | '成员' {
  return role === 'owner' ? '群主' : role === 'admin' ? '管理员' : '成员'
}

function memberPubs(g: GroupWithRoles): string[] {
  return (g.members || []).map(m => m.pubkey)
}

function isMember(g: GroupWithRoles, pub: string): boolean {
  return memberPubs(g).includes(pub)
}

/** 从 IndexedDB 的 Group 记录推导角色；老群按 §5.6 迁移（不写库，写入发生在变更时）。 */
function derive(g: GroupWithRoles) {
  const members = (g.members || []) as RoleMember[]
  const pubs = members.map(m => m.pubkey)
  const owner = g.owner && pubs.includes(g.owner)
    ? g.owner
    : members.find(m => m.role === 'owner')?.pubkey || pubs[0] || ''
  const admins = Array.from(new Set([
    ...(g.admins || []),
    ...members.filter(m => m.role === 'admin').map(m => m.pubkey)
  ])).filter(p => p && p !== owner && pubs.includes(p)).slice(0, MAX_ADMINS)
  return { owner, admins, rev: g.metaRev || 0 }
}

/** 读群角色（唯一读入口）；myPub 省略时取本机身份。 */
export async function getGroupRoles(groupId: string, myPub?: string): Promise<GroupRoles> {
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  const { owner, admins, rev } = derive(g)
  const pub = myPub || (await getIdentity())?.edPubHex || ''
  const role: RoleValue = pub && pub === owner ? 'owner' : (pub && admins.includes(pub) ? 'admin' : 'member')
  return {
    groupId, owner, admins, rev,
    myRoleLabel: roleLabel(role),
    isOwner: role === 'owner',
    isAdmin: role === 'admin'
  }
}

export async function isGroupOwner(groupId: string, pub: string): Promise<boolean> {
  return (await getGroupRoles(groupId, pub)).isOwner
}

export async function isGroupAdmin(groupId: string, pub: string): Promise<boolean> {
  const r = await getGroupRoles(groupId, pub)
  return r.isOwner || r.isAdmin
}

/** 把角色写回 Group 记录（IndexedDB），并同步给本机其他端（op:'group' put）。 */
async function persistRoles(g: GroupWithRoles, owner: string, admins: string[], rev: number, createdAtSec?: number) {
  const members: RoleMember[] = ((g.members || []) as RoleMember[]).map(m => {
    const next: RoleMember = { ...m }
    if (m.pubkey === owner) next.role = 'owner'
    else if (admins.includes(m.pubkey)) next.role = 'admin'
    else next.role = 'member'
    return next
  })
  const updated: GroupWithRoles = {
    ...g, owner, admins, metaRev: rev, members,
    metaCreatedAtSec: createdAtSec ?? g.metaCreatedAtSec,
    joinPolicy: g.joinPolicy || 'confirm'
  }
  await putGroup(updated)
  syncGroupPut(updated)
  return updated
}

/**
 * 群内广播：每个收件人各发一份（p=收件人，g=群 id）。
 * 为什么不是只发一条 g 标签事件：当前中继订阅只有 `#p` + kind 1002 群消息，
 * 1040–1044 若不带 p 会被服务端过滤；逐成员发不暴露成员表，也能被现有订阅收到。
 */
async function publishToMembers(
  g: GroupWithRoles,
  kind: number,
  content: string,
  tagsFor: (toPub?: string) => string[][]
): Promise<{ event: WireEvent; published: boolean }> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const recipients = memberPubs(g).filter(p => p && p !== id.edPubHex)
  const targets: Array<string | undefined> = recipients.length ? recipients : [undefined]
  let first: WireEvent | null = null
  let published = false
  for (const to of targets) {
    const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, kind, tagsFor(to), content)
    if (!first) first = ev
    try { if (relay.publish(ev)) published = true } catch { /* 离线时本机变更仍有效 */ }
  }
  return { event: first!, published }
}

async function publishMeta(g: GroupWithRoles, body: GroupMetaBody): Promise<{ event: WireEvent; published: boolean }> {
  return publishToMembers(g, EVENT_KIND.GROUP_META, JSON.stringify(body), to => groupMetaTags(body.g, body.rev, to))
}

/** 变更入口：仅群主本人可发起；所有写操作先落 IndexedDB，再构造并发布 GROUP_META。 */
async function changeRoles(groupId: string, mutate: (cur: { owner: string; admins: string[]; rev: number }, myPub: string) => { owner: string; admins: string[] }): Promise<GroupRoleChange> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  const cur = derive(g)
  if (!cur.owner || cur.owner !== id.edPubHex) throw new Error('只有群主能调整群角色')
  const next = mutate(cur, id.edPubHex)
  if (!next.owner || !memberPubs(g).includes(next.owner)) throw new Error('新群主必须是群成员')
  const admins = Array.from(new Set(next.admins)).filter(p => p && p !== next.owner && memberPubs(g).includes(p)).slice(0, MAX_ADMINS)
  const rev = cur.rev + 1
  const body: GroupMetaBody = {
    g: groupId, rev, owner: next.owner, admins,
    joinPolicy: g.joinPolicy || 'confirm',
    name: typeof g.name === 'string' ? g.name : '群聊',
    announcement: typeof g.announcement === 'string' ? g.announcement : '',
    by: id.edPubHex, ts: Date.now()
  }
  const { event, published } = await publishMeta(g, body)
  await persistRoles(g, body.owner, body.admins, rev, event.created_at)
  return { groupId, rev, owner: body.owner, admins: body.admins, published }
}

/** 转让群主：仅当前群主，目标必须是群成员；不删任何聊天记录。 */
export async function transferOwner(groupId: string, newOwner: string): Promise<GroupRoleChange> {
  return changeRoles(groupId, (cur, myPub) => {
    if (!newOwner || newOwner === cur.owner) throw new Error('不能转让给自己')
    return { owner: newOwner, admins: cur.admins.filter(p => p !== newOwner) }
  })
}

/** 设置 / 撤销管理员：仅群主；管理员上限 5 人（03 §5.1）。 */
export async function setGroupAdmin(groupId: string, pub: string, enabled: boolean): Promise<GroupRoleChange> {
  const target = await getGroup(groupId) as GroupWithRoles | undefined
  if (!target) throw new Error('群不存在')
  if (!isMember(target, pub)) throw new Error('目标不是群成员，不能变更角色')
  return changeRoles(groupId, (cur, myPub) => {
    if (!pub || pub === myPub) throw new Error('不能把群主设为管理员')
    const admins = enabled ? [...cur.admins, pub] : cur.admins.filter(p => p !== pub)
    if (enabled && admins.length > MAX_ADMINS) throw new Error('管理员最多 5 人')
    return { owner: cur.owner, admins }
  })
}

/** 改群名 / 群公告：群主或管理员；走 GROUP_META(1043) 广播，rev+1。 */
export async function updateGroupMeta(
  groupId: string,
  patch: { name?: string; announcement?: string; joinPolicy?: 'confirm' | 'open' }
): Promise<GroupMetaChange> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  const cur = derive(g)
  const me = await getGroupRoles(groupId, id.edPubHex)
  if (!me.isOwner && !me.isAdmin) throw new Error('只有群主或管理员可以修改群信息')
  const name = patch.name === undefined
    ? (typeof g.name === 'string' ? g.name : '群聊')
    : (patch.name.trim().slice(0, MAX_GROUP_NAME) || '群聊')
  const announcement = patch.announcement === undefined
    ? (typeof g.announcement === 'string' ? g.announcement : '')
    : patch.announcement.trim().slice(0, MAX_ANNOUNCEMENT)
  const joinPolicy = patch.joinPolicy || g.joinPolicy || 'confirm'
  const rev = cur.rev + 1
  const body: GroupMetaBody = {
    g: groupId, rev, owner: cur.owner, admins: cur.admins, joinPolicy,
    name, announcement, by: id.edPubHex, ts: Date.now()
  }
  const { event, published } = await publishMeta(g, body)
  const next: GroupWithRoles = { ...g, name, announcement, joinPolicy }
  await persistRoles(next, cur.owner, cur.admins, rev, event.created_at)
  return { groupId, rev, name, announcement, published }
}

/** 接收 GROUP_META：验签由 relay.accept 完成；这里做业务校验 + LWW 落库。返回是否改变了本地角色。 */
export async function receiveGroupMeta(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.GROUP_META) return false
  if (!(await verifyEvent(ev))) return false
  const gid = firstTag(ev.tags, TAGS.group)
  if (!gid) return false
  const revTag = firstTag(ev.tags, TAGS.role)
  let body: GroupMetaBody
  try { body = JSON.parse(ev.content) as GroupMetaBody } catch { return false }
  if (!body || body.g !== gid || !Number.isInteger(body.rev) || body.rev <= 0) return false
  if (revTag !== undefined && Number(revTag) !== body.rev) return false
  if (!body.by || body.by !== ev.pub) return false
  if (typeof body.owner !== 'string') return false
  const admins = Array.isArray(body.admins) ? body.admins.filter((p): p is string => typeof p === 'string') : []
  const g = await getGroup(gid) as GroupWithRoles | undefined
  if (!g) return false
  if (!isMember(g, ev.pub)) return false
  const cur = derive(g)
  // 合法性：发布者必须是当前群主或管理员（03 §5.6）。
  if (body.by !== cur.owner && !cur.admins.includes(body.by)) return false
  if (!memberPubs(g).includes(body.owner)) return false
  // 冲突：rev 大者赢；rev 相同取 created_at 早者（同事件重复投递 created_at 相等 → 忽略）。
  if (body.rev < cur.rev) return false
  if (body.rev === cur.rev && !(typeof g.metaCreatedAtSec === 'number' && ev.created_at < g.metaCreatedAtSec)) return false
  const cleanAdmins = admins.filter(p => p !== body.owner && memberPubs(g).includes(p)).slice(0, MAX_ADMINS)
  const next: GroupWithRoles = {
    ...g,
    name: typeof body.name === 'string' ? body.name : (g.name || '群聊'),
    announcement: typeof body.announcement === 'string' ? body.announcement : (g.announcement || ''),
    joinPolicy: body.joinPolicy === 'open' ? 'open' : (body.joinPolicy === 'confirm' ? 'confirm' : (g.joinPolicy || 'confirm'))
  }
  await persistRoles(next, body.owner, cleanAdmins, body.rev, ev.created_at)
  return true
}

/** 主动补拉群角色元数据（在线才查；离线时只读本地 db，绝不假装同步成功）。 */
export async function fetchGroupMeta(groupId: string, ttlMs = 8000): Promise<GroupRoles | null> {
  if (!relay.hasConnection()) return null
  const events: WireEvent[] = []
  const subId = `group-meta-${groupId}-${Date.now()}`
  const close = relay.queryOnce(
    [{ kinds: [EVENT_KIND.GROUP_META], [`#${TAGS.group}`]: [groupId], since: 0 }],
    subId,
    ev => { if (ev.kind === EVENT_KIND.GROUP_META && firstTag(ev.tags, TAGS.group) === groupId) events.push(ev) },
    ttlMs
  )
  await new Promise(r => setTimeout(r, ttlMs))
  close()
  const revOf = (ev: WireEvent) => { try { return (JSON.parse(ev.content) as GroupMetaBody).rev || 0 } catch { return 0 } }
  events.sort((a, b) => revOf(a) - revOf(b) || a.created_at - b.created_at)
  for (const ev of events) await receiveGroupMeta(ev)
  return getGroupRoles(groupId)
}

const DISMISSED_GROUPS_KEY = 'nochat:dismissed-groups-v1'

/** 已解散的群写入本机黑名单，防止中继上的旧群钥匙/入群回执把群复活。 */
export async function isGroupDismissed(groupId: string): Promise<boolean> {
  const list = await getKV<string[]>(DISMISSED_GROUPS_KEY) || []
  return list.includes(groupId)
}

export async function markGroupDismissed(groupId: string): Promise<void> {
  const list = await getKV<string[]>(DISMISSED_GROUPS_KEY) || []
  if (list.includes(groupId)) return
  await setKV(DISMISSED_GROUPS_KEY, [groupId, ...list].slice(0, 200))
}
// ---------- GROUP_DISMISS(1042)：仅群主解散，成员收到后删本机群与消息 ----------

export async function dismissGroup(groupId: string): Promise<GroupDismissResult> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  const cur = derive(g)
  if (cur.owner !== id.edPubHex) throw new Error('只有群主能解散群聊')
  const body = { g: groupId, rev: cur.rev + 1, by: id.edPubHex, ts: Date.now() }
  const { published } = await publishToMembers(
    g, EVENT_KIND.GROUP_DISMISS, JSON.stringify(body), to => groupDismissTags(groupId, to)
  )
  await markGroupDismissed(groupId)
  await removeGroupLocal(groupId)
  return { groupId, published, dismissed: true }
}

async function removeGroupLocal(groupId: string): Promise<void> {
  await delGroup(groupId)
  await delMessagesByConv(groupId)
  syncGroupDel(groupId)
}

/** 收到解散：验签 + 只有当前群主发的才生效；删本机群与消息，重复投递幂等返回 false。 */
export async function receiveGroupDismiss(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.GROUP_DISMISS) return false
  if (!(await verifyEvent(ev))) return false
  const gid = firstTag(ev.tags, TAGS.group)
  if (!gid) return false
  let body: { g?: string; by?: string; ts?: number }
  try { body = JSON.parse(ev.content) } catch { return false }
  if (body?.g !== gid || body.by !== ev.pub) return false
  const g = await getGroup(gid) as GroupWithRoles | undefined
  if (!g) return false
  const cur = derive(g)
  if (!cur.owner || cur.owner !== ev.pub) return false
  await markGroupDismissed(gid)
  await removeGroupLocal(gid)
  return true
}

// ---------- GROUP_NICK(1044)：本人群昵称，群钥加密后广播 ----------

export async function getGroupNick(groupId: string, pub?: string): Promise<string> {
  const id = pub || (await getIdentity())?.edPubHex || ''
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g || !id) return ''
  return ((g.members || []) as RoleMember[]).find(m => m.pubkey === id)?.groupNick || ''
}

export async function setGroupNick(groupId: string, nick: string): Promise<GroupNickChange> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  if (!isMember(g, id.edPubHex)) throw new Error('你不在这个群里')
  const clean = nick.trim().slice(0, MAX_GROUP_NICK)
  if (!clean) throw new Error('群昵称不能为空')
  const body = { g: groupId, from: id.edPubHex, nick: clean, ts: Date.now() }
  const content = await encryptSym(g.key, JSON.stringify(body))
  const { published } = await publishToMembers(
    g, EVENT_KIND.GROUP_NICK, content, to => groupNickTags(groupId, to)
  )
  const member = ((g.members || []) as RoleMember[]).find(m => m.pubkey === id.edPubHex)
  if (member) {
    member.groupNick = clean
    member.groupNickAt = body.ts
    await putGroup(g)
    syncGroupPut(g)
  }
  return { groupId, nick: clean, published }
}

/** 收到群昵称：验签 + 发送者必须是本群成员 + 只能改自己的；同 ts 重放忽略。 */
export async function receiveGroupNick(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.GROUP_NICK) return false
  if (!(await verifyEvent(ev))) return false
  const gid = firstTag(ev.tags, TAGS.group)
  if (!gid) return false
  const g = await getGroup(gid) as GroupWithRoles | undefined
  if (!g) return false
  if (!isMember(g, ev.pub)) return false
  let body: { g?: string; from?: string; nick?: string; ts?: number }
  try { body = JSON.parse(await decryptSym(g.key, ev.content)) } catch { return false }
  if (body?.g !== gid || body.from !== ev.pub || typeof body.nick !== 'string') return false
  const nick = body.nick.trim().slice(0, MAX_GROUP_NICK)
  if (!nick) return false
  const ts = Number(body.ts) || ev.created_at * 1000
  const member = ((g.members || []) as RoleMember[]).find(m => m.pubkey === ev.pub)
  if (!member) return false
  if (typeof member.groupNickAt === 'number' && member.groupNickAt >= ts) return false
  member.groupNick = nick
  member.groupNickAt = ts
  await putGroup(g)
  syncGroupPut(g)
  return true
}

// ---------- 群二维码 + 扫码入群（1040/1041） ----------

function inviteKey(gid: string): string { return `group-join-out:${gid}` }
function pendingKey(gid: string): string { return `group-join-pending:${gid}` }

function randomGroupIdSafe(gid: string): boolean {
  return /^[A-Za-z0-9_-]{6,80}$/.test(gid)
}

async function inviteTokenFor(gid: string, key: string, expiresAtSec: number): Promise<string> {
  // 群钥只有群成员知道：token 是 (群钥, 群 id, 过期时间) 的确定性摘要，无需另存服务端/数据库。
  return (await sha256Hex(`${key}|${gid}|${expiresAtSec}`)).slice(0, 32)
}

/** 生成群二维码内容：只含群 id / 邀请 token / 过期时间 / 审批人公钥，不含部署域名与群钥。 */
export async function createGroupInvite(groupId: string, ttlMs = GROUP_INVITE_TTL_MS): Promise<GroupInvite> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  if (!isMember(g, id.edPubHex)) throw new Error('你不在这个群里')
  const cur = derive(g)
  const expiresAtSec = Math.floor((Date.now() + Math.max(0, ttlMs)) / 1000)
  const token = await inviteTokenFor(groupId, g.key, expiresAtSec)
  let ownerXpub = ''
  if (cur.owner === id.edPubHex) ownerXpub = id.xPubHex
  else {
    const c = await getContact(cur.owner)
    ownerXpub = c?.profile?.xpub || ''
  }
  const params = new URLSearchParams()
  params.set('g', groupId)
  params.set('t', token)
  params.set('x', String(expiresAtSec))
  if (cur.owner) params.set('o', cur.owner)
  if (ownerXpub) params.set('ox', ownerXpub)
  return {
    gid: groupId,
    token,
    expiresAtSec,
    owner: cur.owner,
    ownerXpub: ownerXpub || undefined,
    code: `nochat://group-join?${params.toString()}`
  }
}

/** 扫码端解析群码；格式不对或已过期一律返回 null（不静默猜）。 */
export function parseGroupInviteCode(raw: string): GroupInviteInfo | null {
  const text = String(raw || '').trim()
  if (!text.startsWith('nochat://group-join') && !text.startsWith('nochat:group-join')) return null
  if (!text.includes('?')) return null
  let params: URLSearchParams
  try { params = new URLSearchParams(text.slice(text.indexOf('?') + 1)) } catch { return null }
  const gid = (params.get('g') || '').trim()
  const token = (params.get('t') || params.get('token') || '').trim()
  const expiresAtSec = Number(params.get('x') || params.get('exp') || 0)
  if (!randomGroupIdSafe(gid) || !/^[0-9a-f]{32}$/i.test(token)) return null
  if (!Number.isFinite(expiresAtSec) || expiresAtSec <= 0) return null
  if (expiresAtSec * 1000 <= Date.now()) return null
  const owner = (params.get('o') || '').trim()
  const ownerXpub = (params.get('ox') || '').trim()
  return { gid, token: token.toLowerCase(), expiresAtSec, owner, ownerXpub: ownerXpub || undefined }
}

/** 判断文本是不是群邀请码（即使是过期/坏码也认这个前缀，UI 才能提示而不是静默）。 */
export function looksLikeGroupInviteCode(raw: string): boolean {
  const text = String(raw || '').trim()
  return text.startsWith('nochat://group-join') || text.startsWith('nochat:group-join')
}

export async function requestGroupJoin(input: GroupInviteInfo | string): Promise<GroupJoinRequestResult> {
  const info = typeof input === 'string' ? parseGroupInviteCode(input) : input
  if (!info) throw new Error('群二维码无效或已过期')
  if (!randomGroupIdSafe(info.gid) || !/^[0-9a-f]{32}$/i.test(info.token)) throw new Error('群二维码无效或已过期')
  if (!Number.isFinite(info.expiresAtSec) || info.expiresAtSec * 1000 <= Date.now()) throw new Error('群二维码已过期，请让群成员重新生成')
  if (!info.owner) throw new Error('群二维码缺少审批人')
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const existing = await getGroup(info.gid) as GroupWithRoles | undefined
  if (existing && isMember(existing, id.edPubHex)) {
    return { status: 'already-member', groupId: info.gid, owner: info.owner, published: false }
  }
  const profile = await getProfile(id.edPubHex)
  const body = {
    g: info.gid,
    from: id.edPubHex,
    xpub: id.xPubHex,
    token: info.token,
    exp: info.expiresAtSec,
    name: profile?.displayName || '',
    ts: Date.now()
  }
  const text = JSON.stringify(body)
  const content = info.ownerXpub ? await encryptFor(info.ownerXpub, text) : text
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.GROUP_JOIN_REQUEST,
    groupJoinRequestTags(info.gid, info.owner), content)
  let published = false
  try { published = relay.publish(ev) } catch { /* 离线也保留本地申请状态，由 UI 提示未送达 */ }
  await setKV(inviteKey(info.gid), {
    gid: info.gid,
    token: info.token,
    expiresAtSec: info.expiresAtSec,
    owner: info.owner,
    ownerXpub: info.ownerXpub,
    requestedAt: Date.now(),
    eventId: ev.id
  })
  return { status: 'sent', groupId: info.gid, owner: info.owner, published }
}

interface JoinRequestBody {
  g?: string
  from?: string
  to?: string
  xpub?: string
  token?: string
  exp?: number
  name?: string
  ts?: number
  ok?: boolean
  reason?: string
  key?: string
  keyVersion?: number
  members?: RoleMember[]
  owner?: string
  admins?: string[]
  joinPolicy?: 'confirm' | 'open'
  announcement?: string
  metaRev?: number
  proof?: GroupKeyProof
}

async function readJoinBody(ev: WireEvent, xSeedHex: string): Promise<JoinRequestBody | null> {
  try { return JSON.parse(ev.content) as JoinRequestBody } catch { /* 加密内容走下面 */ }
  try { return JSON.parse(await decryptFrom(xSeedHex, ev.content)) as JoinRequestBody } catch { return null }
}

/** 审批人收到 1040：验签 + p=我 + 我在群里是群主/管理员 + token 与有效期校验，入待审列表。 */
export async function receiveGroupJoinRequest(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.GROUP_JOIN_REQUEST) return false
  if (!(await verifyEvent(ev))) return false
  const id = await getIdentity()
  if (!id) return false
  const gid = firstTag(ev.tags, TAGS.group)
  const to = firstTag(ev.tags, TAGS.recipient)
  if (!gid || to !== id.edPubHex) return false
  const g = await getGroup(gid) as GroupWithRoles | undefined
  if (!g) return false
  const roles = await getGroupRoles(gid, id.edPubHex)
  if (!roles.isOwner && !roles.isAdmin) return false
  const body = await readJoinBody(ev, id.xSeedHex)
  if (!body || body.g !== gid || body.from !== ev.pub) return false
  if (!body.xpub || typeof body.xpub !== 'string' || typeof body.token !== 'string') return false
  if (!Number.isFinite(Number(body.exp)) || Number(body.exp) * 1000 <= Date.now()) return false
  if (isMember(g, body.from)) return false
  const expected = await inviteTokenFor(gid, g.key, Number(body.exp))
  if (body.token.toLowerCase() !== expected) return false
  const ts = Number(body.ts) || ev.created_at * 1000
  const list = (await getKV<PendingGroupJoin[]>(pendingKey(gid))) || []
  const existing = list.find(x => x.from === body.from)
  if (existing && existing.ts >= ts) return false
  const next = list.filter(x => x.from !== body.from)
  next.push({
    gid, from: body.from, xpub: body.xpub,
    name: typeof body.name === 'string' ? body.name : '',
    ts, token: body.token.toLowerCase(), expiresAtSec: Number(body.exp), eventId: ev.id
  })
  next.sort((a, b) => b.ts - a.ts)
  await setKV(pendingKey(gid), next)
  return true
}

/** 群主/管理员待审列表（已入群的旧申请自动过滤）。 */
export async function listPendingGroupJoins(groupId: string): Promise<PendingGroupJoin[]> {
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) return []
  const list = (await getKV<PendingGroupJoin[]>(pendingKey(groupId))) || []
  return list
    .filter(x => !isMember(g, x.from) && x.expiresAtSec * 1000 > Date.now())
    .sort((a, b) => b.ts - a.ts)
}

async function dropPending(groupId: string, from: string): Promise<void> {
  const list = (await getKV<PendingGroupJoin[]>(pendingKey(groupId))) || []
  const next = list.filter(x => x.from !== from)
  if (next.length) await setKV(pendingKey(groupId), next)
  else await delKV(pendingKey(groupId))
}

/** 批准/拒绝入群：仅群主/管理员；批准时把申请人加进成员表，并把群钥加密发给申请人。 */
export async function decideGroupJoin(groupId: string, applicant: string, approve: boolean): Promise<GroupJoinDecision> {
  const id = await getIdentity()
  if (!id) throw new Error('没有身份')
  const g = await getGroup(groupId) as GroupWithRoles | undefined
  if (!g) throw new Error('群不存在')
  const roles = await getGroupRoles(groupId, id.edPubHex)
  if (!roles.isOwner && !roles.isAdmin) throw new Error('只有群主或管理员能审批入群')
  const list = (await getKV<PendingGroupJoin[]>(pendingKey(groupId))) || []
  const pending = list.find(x => x.from === applicant)
  if (!pending) throw new Error('入群申请不存在或已处理')
  const body: Record<string, unknown> = {
    g: groupId, to: applicant, from: id.edPubHex, ok: approve, ts: Date.now()
  }
  if (approve) {
    if (!isMember(g, applicant)) {
      g.members.push({ pubkey: applicant, invitedBy: id.edPubHex, joinedAt: Date.now(), role: 'member' } as RoleMember)
    }
    await putGroup(g)
    syncGroupPut(g)
    const cur = derive(g)
    const keyVersion = Number(g.keyVersion) || 1
    const proof = await signGroupKeyProof({
      groupId, key: g.key, keyVersion, issuer: id.edPubHex, metaRev: cur.rev, ts: Date.now()
    }, id)
    Object.assign(body, {
      key: g.key,
      keyVersion,
      proof,
      members: g.members,
      name: typeof g.name === 'string' ? g.name : '群聊',
      announcement: typeof g.announcement === 'string' ? g.announcement : '',
      owner: cur.owner,
      admins: cur.admins,
      joinPolicy: g.joinPolicy || 'confirm',
      metaRev: cur.rev
    })
  } else {
    body.reason = '群主或管理员拒绝了你的入群申请'
  }
  const content = await encryptFor(pending.xpub, JSON.stringify(body))
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.GROUP_JOIN_DECIDE,
    groupJoinDecideTags(groupId, applicant), content)
  let published = false
  try { published = relay.publish(ev) } catch { /* 离线时本地仍完成审批 */ }
  await dropPending(groupId, applicant)
  return { groupId, applicant, approved: approve, published }
}

/** 申请人收到 1041：验签 + 群钥凭据 + 当前角色裁决；旧格式只读取，不提权。 */
export async function receiveGroupJoinDecide(ev: WireEvent): Promise<boolean> {
  if (ev.kind !== EVENT_KIND.GROUP_JOIN_DECIDE) return false
  if (!(await verifyEvent(ev))) return false
  const id = await getIdentity()
  if (!id) return false
  const gid = firstTag(ev.tags, TAGS.group)
  const to = firstTag(ev.tags, TAGS.recipient)
  if (!gid || to !== id.edPubHex) return false
  if (await isGroupDismissed(gid)) return false
  const raw = await readJoinBody(ev, id.xSeedHex)
  if (!raw || raw.g !== gid || raw.to !== id.edPubHex || raw.from !== ev.pub) return false
  const out = await getKV<GroupInviteInfo & { requestedAt?: number }>(inviteKey(gid))
  if (raw.ok !== true) {
    if (!out) return false
    if (out.owner && raw.from !== out.owner) {
      const local = await getGroup(gid) as GroupWithRoles | undefined
      if (!local) return false
      const cur = derive(local)
      if (raw.from !== cur.owner && !cur.admins.includes(raw.from)) return false
    }
    await delKV(inviteKey(gid))
    return true
  }

  // 旧的无凭据审批：同版本/旧版本只能按本机已有群钥读取，绝不换钥、加人、提权或凭空建群。
  if (!isGroupKeyProof(raw.proof)) return false
  const proof = raw.proof
  if (proof.groupId !== gid || proof.issuer !== ev.pub || proof.issuer !== raw.from) return false

  const existing = await getGroup(gid) as GroupWithRoles | undefined
  let authority: GroupKeyAuthority
  if (existing) {
    const cur = derive(existing)
    authority = { groupId: gid, owner: cur.owner, admins: cur.admins, metaRev: cur.rev }
    // 本地已有群状态时，凭据必须对应当前角色版本，避免用旧管理员身份提权。
    if (proof.metaRev !== authority.metaRev) return false
    if (!(await verifyGroupKeyProof(proof, authority))) return false
  } else {
    // 首次入群只信任二维码里的审批人公钥；管理员审批需申请人端已有同步到的群角色。
    if (!out?.owner || proof.issuer !== out.owner) return false
    if (typeof raw.owner === 'string' && raw.owner !== out.owner) return false
    const admins = Array.isArray(raw.admins)
      ? (raw.admins as string[]).filter(p => typeof p === 'string' && p).slice(0, MAX_ADMINS)
      : []
    authority = { groupId: gid, owner: out.owner, admins, metaRev: proof.metaRev }
    if (!(await verifyGroupKeyProof(proof, authority))) return false
  }

  const applied = await applyGroupKeyProof({
    currentKey: existing ? existing.key : '',
    currentVersion: Number(existing?.keyVersion) || 0,
    proof,
    authority,
    legacy: { key: typeof raw.key === 'string' ? raw.key : undefined, keyVersion: Number(raw.keyVersion) }
  })
  if (applied.status === 'rejected' || applied.status === 'legacy') return false

  const members = Array.isArray(raw.members) ? raw.members as RoleMember[] : []
  const cleanMembers: RoleMember[] = members
    .filter(m => m && typeof m.pubkey === 'string' && m.pubkey)
    .map(m => ({ ...m }))
  if (!cleanMembers.some(m => m.pubkey === id.edPubHex)) {
    cleanMembers.push({ pubkey: id.edPubHex, invitedBy: proof.issuer, role: 'member', joinedAt: Date.now() })
  }

  if (!existing) {
    let nextMembers: GroupMemberRecord[] = []
    let tombstones: GroupMemberRecord[] = []
    for (const m of cleanMembers) {
      const r = applyMemberChange(nextMembers, {
        groupId: gid, pubkey: m.pubkey, action: 'join', rev: proof.metaRev + 1,
        actor: proof.issuer, ts: Number(m.joinedAt) || proof.ts || Date.now(), member: m
      }, tombstones)
      nextMembers = r.members
      tombstones = r.tombstones
    }
    const next: GroupWithRoles = {
      id: gid,
      name: typeof raw.name === 'string' && raw.name ? raw.name : '群聊',
      announcement: typeof raw.announcement === 'string' ? raw.announcement : '',
      key: applied.key || proof.key,
      keyVersion: applied.keyVersion || proof.keyVersion,
      members: nextMembers as Member[],
      memberTombstones: tombstones,
      createdAt: Date.now(),
      owner: authority.owner,
      admins: authority.admins,
      joinPolicy: raw.joinPolicy === 'open' ? 'open' : 'confirm',
      metaRev: proof.metaRev
    }
    await putGroup(next)
    syncGroupPut(next)
    if (out) await delKV(inviteKey(gid))
    return true
  }

  let changed = false
  if (applied.status === 'applied' && applied.key && applied.keyVersion) {
    existing.key = applied.key
    existing.keyVersion = applied.keyVersion
    changed = true
  }
  let nextMembers = (existing.members || []) as GroupMemberRecord[]
  let tombstones = (existing.memberTombstones || []) as GroupMemberRecord[]
  for (const m of cleanMembers) {
    const r = applyMemberChange(nextMembers, {
      groupId: gid, pubkey: m.pubkey, action: 'join', rev: proof.metaRev + 1,
      actor: proof.issuer, ts: Number(m.joinedAt) || proof.ts || Date.now(), member: m
    }, tombstones)
    if (r.changed) changed = true
    nextMembers = r.members
    tombstones = r.tombstones
  }
  existing.members = nextMembers as Member[]
  existing.memberTombstones = tombstones
  if (typeof raw.name === 'string' && raw.name && raw.name !== existing.name) { existing.name = raw.name; changed = true }
  if (typeof raw.announcement === 'string' && raw.announcement !== (existing.announcement || '')) { existing.announcement = raw.announcement; changed = true }
  if (changed) { await putGroup(existing); syncGroupPut(existing) }
  if (out) await delKV(inviteKey(gid))
  return changed
}

