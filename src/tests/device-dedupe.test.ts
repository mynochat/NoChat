import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dedupeDevices } from '../core/device'
import type { DeviceInfo } from '../core/types'

const d = (over: Partial<DeviceInfo>): DeviceInfo => ({
  id: 'x', type: 'desktop', name: '我的电脑', ts: 1, status: 'active', rev: 1, ...over
})

describe('我的设备：同一台电脑去重并显示基本信息', () => {
  it('同一 machineKey 只保留一条，较新的信息胜出且保留原 id', () => {
    const list = [
      d({ id: 'old', name: '我的电脑', ts: 10, rev: 10, machineKey: 'desktop:PC-1|Windows|amd64', profile: { os: 'Windows', arch: 'amd64', appVersion: '0.8.14' } }),
      d({ id: 'new', name: '办公室电脑', ts: 20, rev: 20, machineKey: 'desktop:PC-1|Windows|amd64', profile: { os: 'Windows', arch: 'amd64', appVersion: '0.8.15' } }),
      d({ id: 'phone', type: 'phone', name: '我的手机', ts: 30, rev: 30, machineKey: '' })
    ]
    const out = dedupeDevices(list)
    expect(out).toHaveLength(2)
    expect(out[0].id).toBe('old')
    expect(out[0].name).toBe('办公室电脑')
    expect(out[0].profile?.appVersion).toBe('0.8.15')
    expect(out[1].id).toBe('phone')
  })

  it('设备页显示电脑名称/系统/架构/版本，且使用去重后的清单', () => {
    const v = readFileSync('src/views/DevicesView.vue', 'utf8')
    expect(v).toContain('dedupeDevices(store.deviceList || [])')
    expect(v).toContain('function deviceDetail')
    expect(v).toContain('p.os')
    expect(v).toContain('p.arch')
    expect(v).toContain('p.appVersion')
    expect(v).toContain('class="nc-device__detail"')
  })

  it('桌面壳提供真实主机名与平台信息', () => {
    const preload = readFileSync('desktop/preload.cjs', 'utf8')
    expect(preload).toContain("os.hostname()")
    expect(preload).toContain("deviceInfo: {")
    expect(preload).toContain("process.arch")
  })
})
