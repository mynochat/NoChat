// 身份码本机密码锁（2026-12-18）
//
// 目标：12 词身份码是本机最高秘密，查看前必须验证本机密码。
// 安全口径：
//   · 只存 PBKDF2-SHA256 派生校验值 + 随机盐，绝不保存明文密码；
//   · 不触碰、不修改身份种子本身；
//   · 首次查看先设置密码；之后每次进入 /me/phrase 先验证；
//   · 忘记密码时凭已抄录的 12 词身份码重置（不形成死锁）。
import { getKV, setKV, delKV } from './db'
import { toHex } from './crypto'

const LOCK_KEY = 'phrase-lock-v1'
const ITERATIONS = 120_000
const SALT_BYTES = 16
export const MIN_PASSPHRASE_LENGTH = 6

interface PhraseLockRecord {
  v: 1
  salt: string
  hash: string
  iterations: number
}

const enc = new TextEncoder()

async function deriveHash(password: string, saltHex: string, iterations: number): Promise<string> {
  const salt = new Uint8Array((saltHex.match(/.{2}/g) || []).map(h => parseInt(h, 16)))
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(password) as BufferSource,
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    key,
    256,
  )
  return toHex(bits)
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function hasPhraseLock(): Promise<boolean> {
  const rec = await getKV<PhraseLockRecord>(LOCK_KEY)
  return !!(rec && rec.v === 1 && rec.salt && rec.hash)
}

/** 设置（或重置）本机密码。密码至少 6 位。 */
export async function setPhrasePassphrase(password: string): Promise<void> {
  if (password.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error('PASSPHRASE_TOO_SHORT')
  }
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const saltHex = toHex(salt)
  const hash = await deriveHash(password, saltHex, ITERATIONS)
  const rec: PhraseLockRecord = { v: 1, salt: saltHex, hash, iterations: ITERATIONS }
  await setKV(LOCK_KEY, rec)
}

/** 校验本机密码；未设置密码时一律返回 false（必须先走设置流程）。 */
export async function verifyPhrasePassphrase(password: string): Promise<boolean> {
  const rec = await getKV<PhraseLockRecord>(LOCK_KEY)
  if (!rec || rec.v !== 1) return false
  if (password.length < MIN_PASSPHRASE_LENGTH) return false
  const got = await deriveHash(password, rec.salt, rec.iterations || ITERATIONS)
  return timingSafeEqual(got, rec.hash)
}

export async function clearPhraseLock(): Promise<void> {
  await delKV(LOCK_KEY)
}

/** 忘记密码时，用抄录的 12 词身份码校验本人。 */
export function phraseWordsMatch(input: string, expected: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
  return norm(input) === norm(expected) && norm(expected).length > 0
}
