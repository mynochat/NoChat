// 群钥匙凭据 + 成员墓碑裁决（0.8.0 群权限安全线）。
// 设计边界：凭据只证明「谁在哪个 metaRev 发过这把群钥」，签发者是否仍为群主/管理员
// 必须由调用方用当前群状态裁决。签名走 crypto.sign/verify 的规范化字符串，不进推送、不进日志。
import { sign as signData, verify as verifyData } from './crypto'
import type { Member } from './types'

export interface GroupKeySigner {
  edSeedHex: string
  edPubHex: string
}

export interface GroupKeyProofInput {
  groupId: string
  key: string
  keyVersion: number
  issuer: string
  metaRev: number
  ts: number
}

export interface GroupKeyProof extends GroupKeyProofInput {
  sig: string
}

export interface GroupKeyAuthority {
  groupId: string
  owner: string
  admins: string[]
  metaRev: number
}

export interface GroupKeyApplyInput {
  currentKey?: string
  currentVersion?: number
  proof: unknown
  authority: GroupKeyAuthority
  /** 老版本没有 proof 的审批载荷；只允许同版本/旧版本读取，不允许提权或换钥。 */
  legacy?: { key?: string; keyVersion?: number }
}

export interface GroupKeyApplyResult {
  status: 'applied' | 'current' | 'legacy' | 'rejected'
  key?: string
  keyVersion?: number
  reason?: string
}

export type GroupMemberRole = 'owner' | 'admin' | 'member'

export interface GroupMemberRecord extends Member {
  role?: GroupMemberRole
  rev?: number
  joinedAt?: number
  removed?: boolean
  removedAt?: number
  removedBy?: string
}

export interface MemberChange {
  groupId: string
  pubkey: string
  action: 'join' | 'leave'
  rev: number
  actor?: string
  ts?: number
  member?: Partial<GroupMemberRecord>
}

export interface MemberChangeResult {
  members: GroupMemberRecord[]
  tombstones: GroupMemberRecord[]
  changed: boolean
  applied: boolean
  reason?: string
}

const PUB_HEX = /^[0-9a-fA-F]{64}$/
const SIG_HEX = /^[0-9a-fA-F]{128}$/

/** 规范化载荷：字段顺序固定，sig 不参与签名；crypto.sign 会对非 32B-hex 串先 SHA-256。 */
export function groupKeyProofPayload(input: GroupKeyProofInput): string {
  return JSON.stringify([
    'nochat:group-key:v1',
    input.groupId,
    input.key,
    input.keyVersion,
    input.issuer,
    input.metaRev,
    input.ts
  ])
}

export function isGroupKeyProof(value: unknown): value is GroupKeyProof {
  if (!value || typeof value !== 'object') return false
  const p = value as Partial<GroupKeyProof>
  return typeof p.groupId === 'string' && p.groupId.length > 0
    && typeof p.key === 'string' && p.key.length > 0
    && Number.isInteger(p.keyVersion) && Number(p.keyVersion) > 0
    && typeof p.issuer === 'string' && PUB_HEX.test(p.issuer)
    && Number.isInteger(p.metaRev) && Number(p.metaRev) >= 0
    && Number.isInteger(p.ts) && Number(p.ts) > 0
    && typeof p.sig === 'string' && SIG_HEX.test(p.sig)
}

export async function signGroupKeyProof(
  input: GroupKeyProofInput,
  signer: GroupKeySigner
): Promise<GroupKeyProof> {
  if (!input.groupId || !input.key || !Number.isInteger(input.keyVersion) || input.keyVersion <= 0) {
    throw new Error('群钥匙凭据字段不完整')
  }
  if (signer.edPubHex.toLowerCase() !== input.issuer.toLowerCase()) {
    throw new Error('凭据签发者必须与签名身份一致')
  }
  const sig = await signData(signer.edSeedHex, groupKeyProofPayload(input))
  return { ...input, sig }
}

/** 只验签名，不做权限裁决。 */
export async function verifyGroupKeyProofSignature(proof: unknown): Promise<boolean> {
  if (!isGroupKeyProof(proof)) return false
  return verifyData(proof.issuer, proof.sig, groupKeyProofPayload(proof))
}

/**
 * 验签 + 权限裁决。提供 authority 时要求：
 * - 同一群、metaRev 相同（旧 metaRev 的凭据不能覆盖新角色状态）；
 * - issuer 必须是当前群主或管理员。
 */
export async function verifyGroupKeyProof(
  proof: unknown,
  authority?: GroupKeyAuthority
): Promise<boolean> {
  if (!(await verifyGroupKeyProofSignature(proof))) return false
  if (!authority) return true
  if (!isGroupKeyProof(proof)) return false
  if (authority.groupId !== proof.groupId) return false
  if (Number.isInteger(authority.metaRev) && authority.metaRev !== proof.metaRev) return false
  const issuer = proof.issuer.toLowerCase()
  return issuer === String(authority.owner || '').toLowerCase()
    || (Array.isArray(authority.admins) && authority.admins.some(p => String(p).toLowerCase() === issuer))
}

/** 应用新群钥的统一入口：无凭据的新版本一律拒绝；老格式只允许读取旧钥匙。 */
export async function applyGroupKeyProof(input: GroupKeyApplyInput): Promise<GroupKeyApplyResult> {
  const currentVersion = Number.isInteger(input.currentVersion) ? Number(input.currentVersion) : 0
  if (!isGroupKeyProof(input.proof)) {
    const legacyVersion = Number(input.legacy?.keyVersion)
    if (Number.isInteger(legacyVersion) && legacyVersion <= currentVersion) {
      return { status: 'legacy', reason: '旧格式凭据只兼容读取' }
    }
    return { status: 'rejected', reason: '缺少有效的群钥匙凭据' }
  }
  if (!(await verifyGroupKeyProof(input.proof, input.authority))) {
    return { status: 'rejected', reason: '凭据签名或签发者权限无效' }
  }
  const proof = input.proof
  if (proof.keyVersion < currentVersion) return { status: 'current', reason: '凭据版本过期' }
  if (proof.keyVersion === currentVersion) {
    if (proof.key === input.currentKey) return { status: 'current' }
    return { status: 'rejected', reason: '同版本群钥匙冲突' }
  }
  return { status: 'applied', key: proof.key, keyVersion: proof.keyVersion }
}

export function isMemberTombstone(m: GroupMemberRecord): boolean {
  return m?.removed === true
}

/**
 * 可复用的成员加入/移出裁决：rev 大者赢；同 rev 时「移出」优先于「加入」，
 * 因此被踢成员的旧同步消息不能把他复活。返回值不修改入参，供 sync.ts 接入。
 */
export function applyMemberChange(
  members: GroupMemberRecord[],
  change: MemberChange,
  tombstones: GroupMemberRecord[] = []
): MemberChangeResult {
  const unchanged = (reason: string): MemberChangeResult => ({
    members: members.slice(), tombstones: tombstones.slice(), changed: false, applied: false, reason
  })
  if (!change || typeof change.pubkey !== 'string' || !change.pubkey) return unchanged('缺少成员公钥')
  if (!Number.isInteger(change.rev) || change.rev < 0) return unchanged('缺少有效版本号')
  if (change.groupId && typeof change.groupId !== 'string') return unchanged('群 id 无效')

  const idx = members.findIndex(m => m?.pubkey === change.pubkey)
  const tIdx = tombstones.findIndex(m => m?.pubkey === change.pubkey)
  const activeRev = idx >= 0 && Number.isInteger(members[idx].rev) ? Number(members[idx].rev) : 0
  const tombRev = tIdx >= 0 && Number.isInteger(tombstones[tIdx].rev) ? Number(tombstones[tIdx].rev) : 0
  const existingRev = Math.max(activeRev, tombRev)
  const ts = Number.isInteger(change.ts) ? Number(change.ts) : Date.now()

  if (change.action === 'leave') {
    if (change.rev < existingRev) return unchanged('旧移出事件被忽略')
    if (change.rev === existingRev && tIdx >= 0) return unchanged('重复移出事件')
    const nextMembers = members.filter(m => m?.pubkey !== change.pubkey)
    const tombstone: GroupMemberRecord = {
      ...(idx >= 0 ? members[idx] : { pubkey: change.pubkey, invitedBy: change.actor || '' }),
      ...(change.member || {}),
      pubkey: change.pubkey,
      removed: true,
      removedAt: ts,
      removedBy: change.actor || '',
      rev: change.rev
    }
    delete tombstone.role
    const nextTombstones = tombstones.slice()
    if (tIdx >= 0) nextTombstones[tIdx] = tombstone
    else nextTombstones.push(tombstone)
    return {
      members: nextMembers,
      tombstones: nextTombstones,
      changed: true,
      applied: true
    }
  }

  if (change.action !== 'join') return unchanged('未知成员变更类型')
  if (change.rev <= existingRev) return unchanged('旧加入事件不能覆盖墓碑或新成员状态')
  const nextTombstones = tombstones.filter(m => m?.pubkey !== change.pubkey)
  const base = idx >= 0 ? members[idx] : undefined
  const record: GroupMemberRecord = {
    ...(base || { pubkey: change.pubkey, invitedBy: change.actor || '' }),
    ...(change.member || {}),
    pubkey: change.pubkey,
    rev: change.rev,
    removed: false,
    joinedAt: Number(change.member?.joinedAt) || base?.joinedAt || ts
  }
  const nextMembers = members.slice()
  if (idx >= 0) nextMembers[idx] = record
  else nextMembers.push(record)
  return { members: nextMembers, tombstones: nextTombstones, changed: true, applied: true }
}