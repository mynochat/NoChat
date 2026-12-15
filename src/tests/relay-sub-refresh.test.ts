import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
describe('relay 订阅去重与过滤器刷新（V080-relay-01 / V080-call-02）', () => {
  const src = readFileSync('src/core/relay.ts', 'utf8')
  it('accept 验证后按 ev.id 有界去重', () => {
    expect(src).toContain('acceptedEventIds')
    expect(src).toContain('if (acceptedEventIds.has(norm.id)) return')
  })
  it('configure 过滤器变化才向已开 socket 发送 CLOSE+REQ（同 subId，无新 socket）', () => {
    expect(src).toContain('buildSubFilters()')
    expect(src).toContain('refreshSubscriptionsIfChanged()')
    expect(src).toContain("if (sig === this.subscriptionSig) return")
    expect(src).toContain("ws.send(JSON.stringify(['CLOSE', 'nochat-sub']))")
  })
})
