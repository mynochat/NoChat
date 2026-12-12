// iOS 15.7 真机回归：Ed25519/X25519 改纯 JS（@noble）后，
// 必须与旧 WebCrypto 派生逐字节一致——否则老用户的 12 词身份码恢复出来会是另一个人。
// 下面的期望值是改造前用 WebCrypto + pkcs8 实测的产物（demo 身份同款 seed）。
import { describe, it, expect } from 'vitest'
import {
  deriveIdentity, sign, verify, pubFromEdSeed,
  encryptFor, decryptFrom, encryptSym, decryptSym, sha256Hex, makeGroupKey
} from '../core/crypto'
import { fromHex } from '../core/crypto'

const SEED = new Uint8Array(12).fill(7) // 0707...07
const ED_PUB = 'fce7c69af0baec6633c41e93c43eaec9bb8743816aae3606441c34ee46d7e385'
const X_PUB = '9f8b7b4fafe924d3013acf4472fcbde003dd8474d4561bb2cb606947773fc56d'
const ED_SEED = 'a2255a5b8e6eea030d45306ba2b5edd0bda1f87160ea5ed991c09b254e130e8e'
const X_SEED = '6252f2aab746c81dadb8bb09fe3f498c2a8bbe4a1519d7d74f1e467b53309ff3'

describe('crypto 纯JS 与 WebCrypto 派生一致（12词身份码跨设备兼容）', () => {
  it('deriveIdentity：edSeed/xSeed/edPub/xPub 逐字节等于旧 WebCrypto 产物', async () => {
    const k = await deriveIdentity(SEED)
    expect(k.seedHex).toBe('07'.repeat(12))
    expect(k.edSeedHex).toBe(ED_SEED)
    expect(k.xSeedHex).toBe(X_SEED)
    expect(k.edPubHex).toBe(ED_PUB)
    expect(k.xPubHex).toBe(X_PUB)
  })

  it('签名确定性与验签：noble 签名可被 verify 接受，篡改即失败', async () => {
    const sig = await sign(ED_SEED, 'hello nochat')
    expect(sig).toMatch(/^[0-9a-f]{128}$/)
    // 与旧 WebCrypto 对同一 msg 的签名逐字节一致（实测基线）
    expect(sig).toBe('ab064b62b42b7785c25aa84e6d62927899ff61550d7f54084aeb12085e7e168ccd6516218d84b57d852b2c32bd33def243792a7fc049b72bb500ac9430e97904')
    expect(await verify(ED_PUB, sig, 'hello nochat')).toBe(true)
    expect(await verify(ED_PUB, sig, 'hello nochat!')).toBe(false)
  })

  it('pubFromEdSeed 与 deriveIdentity 的 edPub 一致', async () => {
    expect(await pubFromEdSeed(ED_SEED)).toBe(ED_PUB)
  })

  it('X25519 ECDH 加密往返：encryptFor -> decryptFrom', async () => {
    const msg = '端到端加密测试 🔐'
    const env = await encryptFor(X_PUB, msg)
    expect(env.split(':')).toHaveLength(3)
    expect(await decryptFrom(X_SEED, env)).toBe(msg)
  })

  it('群聊对称密钥往返', async () => {
    const key = makeGroupKey()
    const env = await encryptSym(key, '群消息')
    expect(await decryptSym(key, env)).toBe('群消息')
  })

  it('sha256Hex 与已知摘要一致', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('fromHex 十六进制解析正确', () => {
    expect(Array.from(fromHex('0707'))).toEqual([7, 7])
  })
})
