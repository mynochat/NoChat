import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function source(rel: string): string {
  return readFileSync(resolve(process.cwd(), rel), 'utf8')
}

describe('离线提醒默认开启 · 用户不需要设置', () => {
  it('store 默认开启并暴露静默订阅 API', () => {
    const s = source('src/stores/app.ts')
    expect(s).toMatch(/const pushAuto = ref\(true\)/)
    expect(s).toMatch(/async function setPushAuto\(on: boolean\): Promise<void>/)
    expect(s).toMatch(/pushAuto, pushDiag/)
    expect(s).toMatch(/pushSubscribe, pushUnsubscribe, setPushAuto/)
    expect(s).toMatch(/ensureDefaultRelaysEnabled\(\)/)
  })

  for (const file of ['src/views/SettingsView.vue', 'src/views/PCSettingsView.vue', 'src/views/MeView.vue']) {
    it(`${file} 只保留开关，不显示公钥/诊断/说明`, () => {
      const v = source(file)
      expect(v).toContain('开启离线提醒')
      expect(v).toContain('store.pushAuto')
      for (const label of [
        '推送节点公钥', '保存并重新订阅', '测试推送', '平台能力说明', '首选节点',
        '至少需要一位好友', '其他设备', 'NoChat 没有中心网关'
      ]) {
        expect(v, `${file} 不应出现：${label}`).not.toContain(label)
      }
      expect(v).not.toContain('nc-push-diag')
      expect(v).not.toContain('nc-push-node')
    })
  }
})
