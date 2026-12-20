// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import {
  MIN_PASSPHRASE_LENGTH,
  hasPhraseLock,
  setPhrasePassphrase,
  verifyPhrasePassphrase,
  clearPhraseLock,
  phraseWordsMatch,
} from '../core/phrase-lock'
import { getKV, delKV } from '../core/db'

const LOCK_KEY = 'phrase-lock-v1'

beforeEach(async () => {
  await delKV(LOCK_KEY)
})

describe('身份码本机密码锁 · 核心安全口径', () => {
  it('首次查看没有密码锁：必须先设置，不能直接通过', async () => {
    expect(await hasPhraseLock()).toBe(false)
    expect(await verifyPhrasePassphrase('anything-123')).toBe(false)
  })

  it('密码过短拒绝设置', async () => {
    await expect(setPhrasePassphrase('12345')).rejects.toThrow('PASSPHRASE_TOO_SHORT')
    expect(MIN_PASSPHRASE_LENGTH).toBe(6)
    expect(await hasPhraseLock()).toBe(false)
  })

  it('只保存随机盐与 PBKDF2 校验值，存储中不出现明文密码', async () => {
    const password = 'MySecret-0813'
    await setPhrasePassphrase(password)
    expect(await hasPhraseLock()).toBe(true)
    const rec = await getKV<Record<string, unknown>>(LOCK_KEY)
    expect(rec).toBeTruthy()
    expect(rec!.salt).toMatch(/^[0-9a-f]{32}$/)
    expect(rec!.hash).toMatch(/^[0-9a-f]{64}$/)
    const raw = JSON.stringify(rec)
    expect(raw).not.toContain(password)
    expect(Object.keys(rec!).sort()).toEqual(['hash', 'iterations', 'salt', 'v'])
  })

  it('正确密码通过，错误密码与过短输入被拒绝', async () => {
    await setPhrasePassphrase('correct-horse')
    expect(await verifyPhrasePassphrase('correct-horse')).toBe(true)
    expect(await verifyPhrasePassphrase('correct-horsE')).toBe(false)
    expect(await verifyPhrasePassphrase('wrong-password')).toBe(false)
    expect(await verifyPhrasePassphrase('123')).toBe(false)
  })

  it('同一密码两次设置使用不同随机盐，重设后旧密码立刻失效', async () => {
    await setPhrasePassphrase('same-password')
    const first = await getKV<{ salt: string; hash: string }>(LOCK_KEY)
    await setPhrasePassphrase('same-password')
    const second = await getKV<{ salt: string; hash: string }>(LOCK_KEY)
    expect(second!.salt).not.toBe(first!.salt)
    expect(second!.hash).not.toBe(first!.hash)

    await setPhrasePassphrase('new-password')
    expect(await verifyPhrasePassphrase('same-password')).toBe(false)
    expect(await verifyPhrasePassphrase('new-password')).toBe(true)
  })

  it('忘记密码时可用 12 词身份码校验本人（忽略大小写与多余空格）', () => {
    const phrase = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima'
    expect(phraseWordsMatch('  ALPHA  bravo   charlie delta echo foxtrot golf hotel india juliet kilo lima ', phrase)).toBe(true)
    expect(phraseWordsMatch('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo', phrase)).toBe(false)
    expect(phraseWordsMatch('', '')).toBe(false)
  })

  it('清除密码锁后恢复首次设置状态', async () => {
    await setPhrasePassphrase('temporary-pass')
    await clearPhraseLock()
    expect(await hasPhraseLock()).toBe(false)
    expect(await verifyPhrasePassphrase('temporary-pass')).toBe(false)
  })
})

describe('身份码页门禁接线 · 静态契约', () => {
  const view = readFileSync('src/views/MyPhraseView.vue', 'utf8')
  const show = readFileSync('src/views/MyPhraseShowView.vue', 'utf8')

  it('进入页先判断有没有密码锁，首次设置、之后验证', () => {
    expect(view).toContain("mode.value = (await hasPhraseLock()) ? 'verify' : 'setup'")
    expect(view).toContain('setPhrasePassphrase(password.value)')
    expect(view).toContain('verifyPhrasePassphrase(password.value)')
  })

  it('只有验证通过或重置成功后才写入本次会话通行标记', () => {
    const pass = view.indexOf("sessionStorage.setItem('nochat_phrase_ok', '1')")
    expect(pass).toBeGreaterThan(-1)
    const verifyOk = view.indexOf('const ok = await verifyPhrasePassphrase')
    expect(view.indexOf('markUnlocked()', verifyOk)).toBeGreaterThan(verifyOk)
    const between = view.slice(verifyOk, view.indexOf('markUnlocked()', verifyOk))
    expect(between).toContain('clearSessionPass()')
    expect(between).toContain('return')
  })

  it('展示页必须有本会话通行标记，离开时清除', () => {
    expect(show).toContain("sessionStorage.getItem('nochat_phrase_ok') === '1'")
    expect(show).toContain("router.replace('/me/phrase')")
    expect(show).toContain("sessionStorage.removeItem('nochat_phrase_ok')")
  })
})
