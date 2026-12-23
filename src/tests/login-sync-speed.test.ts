// 登录后首同步速度回归（0.8.23）：
//   · 新 PC 扫码登录后必须立刻 announceDevice，手机才会马上回 snapshot（通讯录/头像昵称/设备清单）
//   · restoreBackupFromRelay：中继没连上立即返回 null；连上后事件驱动等待（收到即合并，不再死等 2s）
//   · PC 打开即查更新（300ms）+ 下载完自动静默安装；PWA 启动 300ms 检查 + focus 也查
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { EVENT_KIND } from '../core/types'

const read = (p: string) => readFileSync(p, 'utf8')

describe('登录后首同步提速（静态契约）', () => {
  it('登录/恢复入口统一走 afterLoginSync（等中继→广播→拉备份→刷新 全链路）', () => {
    for (const f of ['src/views/AddDeviceView.vue', 'src/views/IdentityInputView.vue', 'src/views/RecoveryView.vue']) {
      expect(read(f), f).toContain('store.afterLoginSync()')
    }
    const app = read('src/stores/app.ts')
    expect(app).toContain('async function afterLoginSync()')
    expect(app).toContain('device.announceDevice()')
    expect(app).toContain('restoreBackup()')
    expect(app).toContain('SYNC_BACKUP_TIMEOUT')
    expect(app).toContain('async function waitRelayUp')
    expect(app).toContain('void afterLoginSync()')
  })
  it('startListening 幂等，且 pump 在没连上中继时 800ms 重试（不再等 60 秒轮询）', () => {
    const s = read('src/stores/app.ts')
    expect(s).toContain('if (listeningStarted) return')
    expect(s).toContain('pumpRetry')
    expect(s).toContain('setTimeout(() => { pumpRetry = null; void pump() }, 800)')
  })
  it('登录后首同步会重复广播直到拿到资料，且空通讯录时 pump 会重播', () => {
    const s = read('src/stores/app.ts')
    expect(s).toContain('SYNC_REANNOUNCE_SENT')
    expect(s).toContain('Date.now() - lastReAnnounceAt > 20000')
    expect(s).toContain('SYNC_BACKUP')
    expect(s).toContain('SYNC_STATE')
  })
  it('afterSyncApplied 重配中继（新联系人加入 authors，后续头像昵称更新才收得到）', () => {
    const s = read('src/stores/app.ts')
    const i = s.indexOf('async function afterSyncApplied')
    const block = s.slice(i, i + 500)
    expect(block).toContain('configureRelay()')
  })
})

describe('自动升级时机（静态契约）', () => {
  it('PC 端打开即查更新（300ms），下载完自动静默安装（通话中豁免）', () => {
    const m = read('desktop/main.cjs')
    expect(m).toContain('setTimeout(check, 300)')
    expect(m).toContain('autoUpdater.autoDownload = true')
    expect(m).toContain('autoUpdater.autoInstallOnAppQuit = true')
    expect(m).toContain('if (!quitting && !callActive) installUpdateNow()')
    expect(m).toContain('}, 5 * 1000)')
    expect(m).not.toContain('if (!win.isVisible()) installUpdateNow()')
  })
  it('PWA 启动 300ms 查 SW 更新 + 回前台/联网/聚焦都检查', () => {
    const p = read('src/core/pwa-update.ts')
    expect(p).toContain('const bootCheck = setTimeout(() => { void checkNow() }, 300)')
    expect(p).toContain("addListener(window, 'focus'")
    expect(p).toContain("addListener(window, 'online'")
    expect(p).toContain("addListener(document, 'visibilitychange'")
  })
})

// ---- restoreBackupFromRelay 行为（mock 中继/存储）----
const mocks = vi.hoisted(() => ({
  hasConnection: vi.fn(() => true),
  requestBackfill: vi.fn(),
  handlers: [] as Array<(ev: any) => void>,
  decryptFrom: vi.fn(async () => JSON.stringify({ v: 1, contacts: [{ pubkey: 'c1', addedAt: 1 }], groups: [], ts: 5 })),
  applyBackupPayload: vi.fn(async () => ({ contacts: 1, groups: 0, messages: 0 })),
  putContact: vi.fn(async () => {}),
  clearMessages: vi.fn(async () => {}),
  clearContacts: vi.fn(async () => {}),
  clearGroups: vi.fn(async () => {}),
  putGroup: vi.fn(async () => {}),
  setSyncRev: vi.fn(async () => {}),
}))

vi.mock('../core/relay', () => ({
  relay: {
    hasConnection: mocks.hasConnection,
    onEvent: (h: (ev: any) => void) => { mocks.handlers.push(h); return () => {} },
    requestBackfill: mocks.requestBackfill,
  },
}))
vi.mock('../core/db', () => ({
  getIdentity: async () => ({ edPubHex: 'me', xSeedHex: 'ab' }),
  putContact: mocks.putContact, putGroup: mocks.putGroup,
  listContacts: async () => [], listGroups: async () => [],
  setSyncRev: mocks.setSyncRev,
  clearContacts: mocks.clearContacts, clearGroups: mocks.clearGroups, clearMessages: mocks.clearMessages,
}))
vi.mock('../core/crypto', () => ({ encryptFor: vi.fn(), decryptFrom: mocks.decryptFrom }))
vi.mock('../core/recovery', () => ({ applyBackupPayload: mocks.applyBackupPayload, cloudConsentPrompt: vi.fn() }))

describe('restoreBackupFromRelay 行为', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.length = 0
    mocks.hasConnection.mockReturnValue(true)
    mocks.decryptFrom.mockImplementation(async () => JSON.stringify({ v: 1, contacts: [{ pubkey: 'c1', addedAt: 1 }], groups: [], ts: 5 }))
  })

  it('收到 BACKUP 事件即合并（事件驱动，不等满超时）', async () => {
    const { restoreBackupFromRelay } = await import('../core/backup')
    const p = restoreBackupFromRelay()
    // 等 requestBackfill 发出后，模拟中继推送 BACKUP 事件
    await new Promise(r => setTimeout(r, 80))
    expect(mocks.requestBackfill).toHaveBeenCalledWith(0, { kinds: [EVENT_KIND.BACKUP], limit: 20 })
    expect(mocks.handlers.length).toBeGreaterThan(0)
    mocks.handlers[0]({ kind: EVENT_KIND.BACKUP, pub: 'me', content: 'cipher' })
    const res = await p
    expect(res).toEqual({ contacts: 1, groups: 0, messages: 0 })
    expect(mocks.applyBackupPayload).toHaveBeenCalled()
  })

  it('中继未连接：不发空请求，直接返回 null（用假时钟跳过 4s 等待）', async () => {
    vi.useFakeTimers()
    try {
      mocks.hasConnection.mockReturnValue(false)
      const { restoreBackupFromRelay } = await import('../core/backup')
      const p = restoreBackupFromRelay()
      await vi.advanceTimersByTimeAsync(4500)
      await expect(p).resolves.toBeNull()
      expect(mocks.requestBackfill).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
