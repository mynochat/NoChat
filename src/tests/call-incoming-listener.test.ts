import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
describe('空闲端 1:1 来电监听（V080-call-01）', () => {
  it('prewarmIce 启动即注册 1:1 来电信令监听（不能只在拨出/接听时注册）', () => {
    const src = readFileSync('src/core/call.ts', 'utf8')
    const start = src.indexOf('export function prewarmIce')
    const fn = src.slice(start, src.indexOf('function installIncoming', start) + 'function installIncoming'.length)
    expect(fn).toContain('installIncoming()')
    expect(src).toContain('installGroupCallListener()')
  })
  it('V080-call-02：handleCallSignal 入口按 ev.id 去重，避免重复 offer/answer', () => {
    const src = readFileSync('src/core/call.ts', 'utf8')
    expect(src).toContain('seenCallSignalIds')
    expect(src).toContain('if (seenCallSignalIds.has(ev.id)) return false')
  })
  it('V080-call-04：publishSignal 在首个 await 前捕获 peer，endCall 同步 reset 后 bye 仍可发', () => {
    const src = readFileSync('src/core/call.ts', 'utf8')
    const start = src.indexOf('async function publishSignal')
    const fn = src.slice(start, src.indexOf('function waitIce', start))
    expect(fn.indexOf('const target = peer')).toBeGreaterThan(-1)
    expect(fn.indexOf('const target = peer')).toBeLessThan(fn.indexOf('await getIdentity()'))
    expect(fn).not.toContain('!peer')
  })
})

