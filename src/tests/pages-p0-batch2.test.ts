import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import * as db from '../core/db'
import { applyBackupPayload, startRecoveryFlow, cancelRecovery } from '../core/recovery'
import { applyLatest } from '../core/backup'
import { deriveIdentity, encryptFor } from '../core/crypto'
import { randomSeed, bytesToPhrase } from '../core/mnemonic'

const read = (p: string) => readFileSync(p, 'utf8')

describe('页面审查 P0 第二批（A1 恢复/找回不合并消息）', () => {
  beforeEach(async () => { await db.clearAll() })
  afterEach(() => { vi.restoreAllMocks() })

  it('找回只合并关系：payload.messages 一律忽略，不写入本机消息', async () => {
    await db.putMessage({ id: 'local-msg', convId: 'conv-local', kind: 'dm', from: 'a', type: 'text', plaintext: '本地', ciphertext: 'c', ts: 1, status: 'sent' })
    const res = await applyBackupPayload({
      v: 2,
      contacts: [{ pubkey: 'friend-a', remark: 'A', addedAt: 10 }],
      groups: [],
      messages: [{ id: 'backup-msg', convId: 'conv-backup', kind: 'dm', from: 'b', type: 'text', plaintext: '备份消息', ciphertext: 'c', ts: 2, status: 'sent' }],
      ts: 20
    })
    expect(res).toEqual({ contacts: 1, groups: 0, messages: 0 })
    expect(await db.getMessage('backup-msg')).toBeUndefined()
    expect(await db.listMessages('conv-backup')).toEqual([])
  })

  it('恢复备份 = 最新备份覆盖本机关系数据，旧会话消息清空且备份里的 messages 不恢复', async () => {
    await db.putContact({ pubkey: 'local-old', remark: '本机旧好友', addedAt: 1 })
    await db.putGroup({ id: 'local-group', name: '本机旧群', members: [], createdAt: 1 } as never)
    await db.putMessage({ id: 'local-old-msg', convId: 'conv-old', kind: 'dm', from: 'x', type: 'text', plaintext: '旧会话', ciphertext: 'c', ts: 1, status: 'sent' })
    const id = await deriveIdentity(randomSeed())
    const newer = { id: 'ev-new', content: await encryptFor(id.xPubHex, JSON.stringify({ v: 2, contacts: [{ pubkey: 'backup-friend', remark: '备份好友', addedAt: 10 }], groups: [{ id: 'backup-group', name: '备份群', members: [], createdAt: 10 }], messages: [{ id: 'backup-msg', convId: 'conv-backup', kind: 'dm', from: 'b', type: 'text', plaintext: '旧备份消息', ciphertext: 'c', ts: 2, status: 'sent' }], ts: 200 })) }
    const older = { id: 'ev-old', content: await encryptFor(id.xPubHex, JSON.stringify({ v: 1, contacts: [{ pubkey: 'older-friend', addedAt: 1 }], groups: [], ts: 100 })) }
    const res = await applyLatest([older as never, newer as never], id.xSeedHex)
    expect(res).toEqual({ contacts: 1, groups: 1, messages: 0 })
    const contacts = (await db.listContacts()).map(c => c.pubkey)
    expect(contacts).toContain('backup-friend')
    // 恢复备份只补关系、不删除本机已有联系人与消息（避免旧快照洪泛误删）
    expect(contacts).toContain('local-old')
    expect((await db.listGroups()).map(g => g.id)).toContain('backup-group')
    expect(await db.getMessage('backup-msg')).toBeUndefined()
  })

  it('恢复备份响应/找回请求都不包含 messages 字段', () => {
    const rec = read('src/core/recovery.ts')
    expect(rec).not.toMatch(/payload\.messages/)
    expect(rec).toContain("want: ['contacts', 'groups']")
    const bak = read('src/core/backup.ts')
    expect(bak).not.toMatch(/payload\.messages\s*=/)
    expect(bak).toContain('只合并、不清空')
    expect(bak).toContain('replaceWithBackupPayload')
  })
})

describe('页面审查 P0 第二批（A2 /recovery 真实阶段进度）', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('onProgress 只报告真实阶段与真实计数，不含假百分比/消息数', async () => {
    const { relay } = await import('../core/relay')
    vi.spyOn(relay, 'waitForConnection').mockResolvedValue(true)
    const events: Array<Record<string, unknown>> = []
    const s = await startRecoveryFlow({
      phrase: bytesToPhrase(randomSeed()),
      autoBroadcast: false,
      waitForRelayMs: 1,
      hooks: { onProgress: (p) => events.push(p as unknown as Record<string, unknown>) }
    })
    const stages = events.map(e => e.stage)
    expect(stages).toEqual(expect.arrayContaining(['awaiting_handoff', 'derived', 'announcing', 'collecting']))
    for (const e of events) {
      expect(e).not.toHaveProperty('percent')
      expect(e).not.toHaveProperty('messages')
      expect(e).toHaveProperty('roundsSent')
      expect(e).toHaveProperty('responsesReceived')
    }
    cancelRecovery(s.id)
  })

  it('/recovery 页面不再显示假百分比/合并消息，使用阶段步骤与失败重试', () => {
    const v = read('src/views/RecoveryView.vue')
    expect(v).not.toMatch(/percent/)
    expect(v).not.toMatch(/recovery\.progress/)
    expect(v).toContain('nc-recover-steps')
    expect(v).toContain('progressSummary')
    expect(v).toContain('retryRecovery')
    expect(v).toContain('进行中')
    expect(v).toContain('成功')
    expect(v).toContain('失败')
  })
})

describe('页面审查 P0 第二批（B 假开关清零）', () => {
  it('隐私页已删除四项未接线开关，仅保留 preview/readReceipt 真接线', async () => {
    const mod = await import('../core/privacy-prefs')
    for (const k of ['byNC', 'byQR', 'inPlaza', 'offlineMsg'] as const) {
      expect(mod.PRIVACY_UNSUPPORTED_KEYS).toContain(k)
      expect(mod.isPrivacyToggleWired(k)).toBe(false)
    }
    expect(mod.isPrivacyToggleWired('preview')).toBe(true)
    expect(mod.isPrivacyToggleWired('readReceipt')).toBe(true)
    const v = read('src/views/PrivacyView.vue')
    for (const key of ['byNC', 'byQR', 'inPlaza', 'offlineMsg']) {
      expect(v).not.toContain(`privacy.${key}`)
    }
    expect(v).not.toContain('暂未开放')
    expect(v).not.toContain(':disabled="true"')
    expect(v).toContain("toggle('preview', $event)")
    expect(v).toContain("toggle('readReceipt', $event)")
  })

  it('账号安全页已删除新设备验证假开关，保留身份码与登录设备真实入口', () => {
    const v = read('src/views/AccountSecurityView.vue')
    expect(v).not.toMatch(/localStorage\.setItem\(\s*VERIFY_KEY/)
    expect(v).not.toMatch(/toggleVerify/)
    expect(v).not.toContain('security.device.verifyRequired')
    expect(v).not.toContain('暂未开放')
    expect(v).not.toContain(':disabled="true"')
    expect(v).toContain("router.push('/me/phrase')")
    expect(v).toContain("router.push('/devices')")
  })

  it('本批处理的五个页面均不再出现「暂未开放」', () => {
    for (const path of [
      'src/views/ChatDetailView.vue',
      'src/views/PrivacyView.vue',
      'src/views/AccountSecurityView.vue',
      'src/views/FriendProfileView.vue',
      'src/views/PCCircleView.vue'
    ]) {
      expect(read(path)).not.toContain('暂未开放')
    }
  })
})

describe('页面审查 P0 第二批（C 消费端越权拦截）', () => {
  it('PC/平板：/me、/me/qr 隐藏扫一扫入口，扫一扫页与找回页降级为「请在手机上操作」', () => {
    const set = read('src/views/SettingsView.vue')
    expect(set).toContain("deviceType() === 'phone'")
    expect(set).toMatch(/v-if="isPhone"[^>]*@click="router\.push\('\/add-friend\/scan'\)"/)
    // 0.8.21：我把扫一扫收进内嵌设置区，我页根级不再重复放
    expect(read('src/views/MeView.vue')).not.toContain("router.push('/add-friend/scan')")
    const qr = read('src/views/MyQrView.vue')
    expect(qr).toContain("deviceType() === 'phone'")
    // #1093：页眉图标已去，扫一扫只保留页内入口（仍仅手机显示）
    expect(qr).toMatch(/v-if="isPhone"[^>]*@click="router\.push\('\/add-friend\/scan'\)"/)
    const scan = read('src/views/FriendScanView.vue')
    expect(scan).toContain("deviceType() !== 'phone'")
    expect(scan).toContain('请在手机上操作')
    expect(scan).toContain('if (blocked) return')
    const rec = read('src/views/RecoveryView.vue')
    expect(rec).toContain("deviceType() !== 'phone'")
    expect(rec).toContain('请在手机上操作')
    expect(rec).toContain('blocked.value = true; return')
  })
})

