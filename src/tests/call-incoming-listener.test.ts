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
})

