import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function source(rel: string): string {
  return readFileSync(resolve(process.cwd(), rel), 'utf8')
}

const views = [
  'src/views/SettingsView.vue',
  'src/views/PCSettingsView.vue',
  'src/views/MeView.vue',
]

describe('推送诊断与设置页接线', () => {
  it('store 暴露分布式推送节点诊断/测试/配置 API', () => {
    const s = source('src/stores/app.ts')
    expect(s).toMatch(/async function pushDiagnostics\(\): Promise<PushDiagnosticsView>/)
    expect(s).toMatch(/async function testPushDetailed\(\): Promise<PushResult>/)
    expect(s).toMatch(/async function getPushNodes\(\): Promise<string\[\]>/)
    expect(s).toMatch(/async function setPushNodes\(nodes: string\[\]\): Promise<void>/)
    expect(s).toMatch(/async function isPushEnabled\(\): Promise<boolean>/)
    expect(s).toMatch(/async function subscribePush\(options\?: \{ nodePubkeys\?: string\[\] \}\): Promise<PushResult>/)
    expect(s).toMatch(/async function unsubscribePush\(\): Promise<boolean>/)
    expect(s).toMatch(/pushDiagnostics, testPushDetailed, pushTest, pushReasonText, parsePushNodes/)
    expect(s).toMatch(/isPushEnabled, getPushNodes, setPushNodes, subscribePush, unsubscribePush/)
    // 旧的“官方网关”接线必须移除
    expect(s).not.toContain('pushSvc.getPushGateway')
    expect(s).not.toContain('pushSvc.setPushGateway')
    // 节点保存后必须重新订阅
    expect(s).toMatch(/async function setPushNodes[\s\S]*?await subscribePush\(\{ nodePubkeys: list \}\)/)
  })

  it('失败原因有明确中文映射', () => {
    const s = source('src/stores/app.ts')
    expect(s).toMatch(/'no-push-node':[^\n]*至少需要一位好友/)
    expect(s).toMatch(/'permission-denied':[^\n]*浏览器通知权限被拒绝/)
    expect(s).toMatch(/'relays-empty':[^\n]*没有可用的中继/)
    expect(s).toMatch(/'not-subscribed':[^\n]*请先开启离线提醒/)
    expect(s).toContain('export function pushReasonText(reason?: string): string')
  })

  for (const file of views) {
    it(`${file} 展示真实诊断入口与节点输入`, () => {
      const v = source(file)
      for (const label of [
        '开启离线提醒',
        '通知权限',
        'Service Worker',
        '浏览器订阅',
        '本地授权有效性',
        '中继数量',
        '服务节点数量',
        '首选节点',
        '最近测试推送结果',
        '平台能力说明',
        '推送节点公钥（逗号或换行分隔）',
        '保存并重新订阅',
        '测试推送',
      ]) {
        expect(v, `${file} 缺少诊断文案：${label}`).toContain(label)
      }
      expect(v, `${file} 必须说明需要好友/其他设备节点`).toContain('至少需要一位好友')
      expect(v, `${file} 必须说明其他设备节点`).toContain('其他设备')
      expect(v, `${file} 不应出现“官方网关已连接”`).not.toContain('官方网关已连接')
      expect(v).toContain('store.pushDiagnostics()')
      expect(v).toContain('store.getPushNodes()')
      expect(v).toContain('store.testPushDetailed()')
      expect(v).toMatch(/<textarea[\s\S]*?v-model="pushNodeDraft"/)
      expect(v).toContain('store.parsePushNodes(pushNodeDraft.value)')
      expect(v).toContain('store.setPushNodes(nodes)')
    })
  }
})
