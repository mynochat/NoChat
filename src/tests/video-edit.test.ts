import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { clampVideoEditRange, planVideoEdit } from '../core/video-edit'

const read = (p: string) => readFileSync(p, 'utf8')

describe('视频裁剪压缩工具 · 真机限速/进度/回滚', () => {
  it('裁剪范围被夹到视频时长内，且至少保留 0.1 秒', () => {
    expect(clampVideoEditRange(90, 120, 30)).toEqual({ startSec: 29.9, endSec: 30 })
    expect(clampVideoEditRange(-5, 0, 10)).toEqual({ startSec: 0, endSec: 0.1 })
    expect(clampVideoEditRange(0, 0, 10)).toEqual({ startSec: 0, endSec: 0.1 })
  })
  it('码率同时受目标体积和限速上限约束，二次降档可复现', () => {
    const plan = planVideoEdit({
      startSec: 0, endSec: 60, durationSec: 60,
      targetBytes: 14 * 1024 * 1024, maxEdge: 720, fps: 24, maxBitsPerSecond: 1500_000
    })
    expect(plan.durationSec).toBe(60)
    expect(plan.bitrate).toBeLessThanOrEqual(1500_000)
    expect(plan.fps).toBe(24)
    expect(plan.passes).toHaveLength(2)
    expect(plan.passes[1]).toEqual({ edge: 480, bitrate: Math.floor(plan.bitrate * 0.62) })
  })
  it('低端机降帧降码率后计划随之变化', () => {
    const a = planVideoEdit({ startSec: 0, endSec: 30, maxEdge: 720, fps: 24, maxBitsPerSecond: 1500_000 })
    const b = planVideoEdit({ startSec: 0, endSec: 30, maxEdge: 480, fps: 15, maxBitsPerSecond: 800_000 })
    expect(b.bitrate).toBeLessThan(a.bitrate)
    expect(b.passes).toHaveLength(1)
    expect(b.fps).toBe(15)
  })
  it('工具有取消信号、阶段进度和失败保留原视频文案', () => {
    const src = read('src/core/video-edit.ts')
    expect(src).toContain('signal?: AbortSignal')
    expect(src).toContain("new DOMException('已取消', 'AbortError')")
    expect(src).toContain('phase?: VideoEditPhase')
    expect(src).toContain('captureStream(plan.fps)')
    expect(src).toContain('fallback?:')
    const sheet = read('src/components/VideoTrimSheet.vue')
    expect(sheet).toContain('AbortController')
    expect(sheet).toContain('失败会保留原视频')
    expect(sheet).toContain('限速上限')
    expect(sheet).toContain('role="progressbar"')
  })
})