// WebCrypto 密码学封装（Ed25519/X25519/HKDF 走 @noble 纯 JS 实现）。
// 身份种子(12B) --HKDF--> edSeed(32B) + xSeed(32B)
//   Ed25519: 签名 + 身份 ID（edPub）
//   X25519 : 密钥协商（xPub 随签名资料发布）
// 消息加密：临时 X25519 + 接收方长期 xPub --> AES-GCM（前向保密）
// 私钥/种子只在本模块与 IndexedDB 流转，绝不出设备。
//
// 2026-12-12 真机修复：iOS 15.7 Safari 的 WebCrypto 不支持 Ed25519/X25519，
// importKey 直接抛 NotSupportedError: The operation is not supported，
// 导致点「打开 NoChat」创建身份失败（老板 iPhone 15.7.3 真机反馈）。
// 改用 @noble/curves 纯 JS：与 WebCrypto 逐字节一致（见 crypto-noble.test.ts），
// 全平台可用。AES-GCM / SHA-256 仍用 WebCrypto（iOS 15.7 支持这两者）。

import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js'
import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'

const enc = new TextEncoder()
const dec = new TextDecoder()

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(buf instanceof Uint8Array ? buf : buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}
export function fromHex(hex: string): Uint8Array {
  const m = hex.match(/.{2}/g) || []
  return new Uint8Array(m.map(h => parseInt(h, 16)))
}

/** SHA-256 摘要（hex）。用于种子完整性校验，不用于口令派生。 */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const buf = typeof data === 'string' ? enc.encode(data) : data as BufferSource
  return toHex(await crypto.subtle.digest('SHA-256', buf))
}
export function toB64(buf: ArrayBuffer | Uint8Array): string {
  let s = ''
  new Uint8Array(buf instanceof Uint8Array ? buf : buf).forEach(b => s += String.fromCharCode(b))
  return btoa(s)
}
export function fromB64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0))
}

// HKDF-SHA256：与原来 WebCrypto deriveBits(hash:'SHA-256',salt:'nochat-identity-v1')
// 完全等价，noble 同步返回。len 单位是字节。
function hkdf(seed: Uint8Array, info: string, len = 32): Uint8Array {
  return nobleHkdf(nobleSha256, seed, enc.encode('nochat-identity-v1'), enc.encode(info), len)
}

export type { IdentityKeys } from './types'
import type { IdentityKeys } from './types'

export async function deriveIdentity(seed: Uint8Array): Promise<IdentityKeys> {
  if (seed.length !== 12) throw new Error('seed must be 12 bytes')
  const edSeed = hkdf(seed, 'ed25519', 32)
  const xSeed = hkdf(seed, 'x25519', 32)
  const edPub = ed25519.getPublicKey(edSeed)
  const xPub = x25519.getPublicKey(xSeed)
  return {
    seedHex: toHex(seed),
    edSeedHex: toHex(edSeed),
    xSeedHex: toHex(xSeed),
    edPubHex: toHex(edPub),
    xPubHex: toHex(xPub)
  }
}

// 从任意 32B Ed25519 私钥种子导出公钥（设备控制权这类独立密钥用）。
export async function pubFromEdSeed(edSeedHex: string): Promise<string> {
  return toHex(ed25519.getPublicKey(fromHex(edSeedHex)))
}

export async function sign(edSeedHex: string, data: string): Promise<string> {
  return toHex(ed25519.sign(enc.encode(data), fromHex(edSeedHex)))
}

function b64urlToHex(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/')
  return toHex(fromB64(b64))
}
function b64urlFromHex(hex: string): string {
  return toB64(fromHex(hex)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function verify(edPubHex: string, sigHex: string, data: string): Promise<boolean> {
  try {
    // zip215:false 与 WebCrypto Ed25519 的严格校验行为一致（拒绝非规范签名）。
    return ed25519.verify(fromHex(sigHex), enc.encode(data), fromHex(edPubHex), { zip215: false })
  } catch {
    return false
  }
}

// content = b64(临时xPub) : b64(iv) : b64(cipher)
export async function encryptFor(peerXPubHex: string, plaintext: string): Promise<string> {
  const ephPriv = crypto.getRandomValues(new Uint8Array(32))
  const ephPubRaw = x25519.getPublicKey(ephPriv)
  const shared = x25519.getSharedSecret(ephPriv, fromHex(peerXPubHex))
  const key = await crypto.subtle.importKey('raw', shared as BufferSource, { name: 'AES-GCM' }, false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext))
  return `${toB64(ephPubRaw)}:${toB64(iv)}:${toB64(cipher)}`
}

export async function decryptFrom(xSeedHex: string, content: string): Promise<string> {
  const [ephB64, ivB64, cipherB64] = content.split(':')
  if (!ephB64 || !ivB64 || !cipherB64) throw new Error('bad ciphertext envelope')
  const shared = x25519.getSharedSecret(fromHex(xSeedHex), fromB64(ephB64))
  const key = await crypto.subtle.importKey('raw', shared as BufferSource, { name: 'AES-GCM' }, false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) as BufferSource }, key, fromB64(cipherB64) as BufferSource)
  return dec.decode(plain)
}

// 群聊对称密钥
export function makeGroupKey(): string { return toB64(crypto.getRandomValues(new Uint8Array(32))) }
export async function encryptSym(keyB64: string, plaintext: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', fromB64(keyB64) as BufferSource, { name: 'AES-GCM' }, false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext))
  return `${toB64(iv)}:${toB64(cipher)}`
}
export async function decryptSym(keyB64: string, content: string): Promise<string> {
  const [ivB64, cipherB64] = content.split(':')
  const key = await crypto.subtle.importKey('raw', fromB64(keyB64) as BufferSource, { name: 'AES-GCM' }, false, ['decrypt'])
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) as BufferSource }, key, fromB64(cipherB64) as BufferSource)
  return dec.decode(plain)
}
