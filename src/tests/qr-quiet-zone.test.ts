import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { QR_QUIET_ZONE } from '../core/qr'

const read = (p: string) => readFileSync(p, 'utf8')

describe('二维码静区 · 规范要求 ≥4 模块（2026-12-15 全局审查整改）', () => {
  it('QR_QUIET_ZONE 常量 ≥ 4', () => {
    expect(QR_QUIET_ZONE).toBeGreaterThanOrEqual(4)
  })

  it('makeQr 默认静区与下限都用 QR_QUIET_ZONE（传 2 会被抬到 4）', () => {
    const src = read('src/core/qr.ts')
    expect(src).toMatch(/margin:\s*Math\.max\(QR_QUIET_ZONE,\s*opts\.margin \?\? QR_QUIET_ZONE\)/)
  })

  it('我的二维码用紧凑码 + 220px 显示，降低扫码密度', () => {
    const src = read('src/views/MyQrView.vue')
    expect(src).toContain('makeCompactCardUrl')
    expect(src).toContain('width: 440')
    expect(src).toContain('errorCorrectionLevel: \'M\'')
    expect(src).toContain('width: 220px')
  })

  it('全站 4 处二维码调用都传 margin: 4，不再有 margin: 2', () => {
    for (const f of ['src/components/ShareSheet.vue', 'src/views/AddDeviceView.vue', 'src/views/GroupQrView.vue', 'src/views/MyQrView.vue']) {
      const src = read(f)
      expect(src, f).not.toMatch(/margin:\s*2\b/)
      expect(src, f).toMatch(/margin:\s*4\b/)
    }
  })
})
