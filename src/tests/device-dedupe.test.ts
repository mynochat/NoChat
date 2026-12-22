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
    expect(v).toContain('dedupeDevices(store.deviceList || [], store.deviceMe)')
    expect(v).toContain('function deviceDetail')
    expect(v).toContain('p.os')
    expect(v).toContain('p.arch')
    expect(v).toContain('p.appVersion')
    expect(v).toContain('class="nc-device__detail"')
  })

  it('桌面壳提供真实主机名与平台信息（主进程取值，sandbox 预加载走 IPC）', () => {
    const main = readFileSync('desktop/main.cjs', 'utf8')
    const preload = readFileSync('desktop/preload.cjs', 'utf8')
    expect(main).toContain('os.hostname()')
    expect(main).toContain("nochat:device-info")
    expect(preload).toContain("deviceInfo: {")
    expect(preload).toContain("process.arch")
    expect(preload).toContain("sendSync('nochat:device-info')")
  })
})


describe('互助转话站节点默认生效', () => {
  it('定义统一名称与能力，登录默认开启且不可关闭', () => {
    const src = readFileSync('src/core/user-relay.ts', 'utf8')
    expect(src).toContain("export const USER_RELAY_NAME = '互助转话站节点'")
    expect(src).toContain("enabled: true")
    expect(src).toContain("'p2p-seed'")
    expect(src).toContain('export async function isUserRelayActive(): Promise<boolean> { return true }')
  })
  it('设备公告与设备清单携带节点能力', () => {
    const dev = readFileSync('src/core/device.ts', 'utf8')
    expect(dev).toContain('relay: userRelayDescriptor()')
    const store = readFileSync('src/stores/app.ts', 'utf8')
    expect(store).toContain('if (await isUserRelayActive()) userRelay.value = userRelayDescriptor()')
  })
})

