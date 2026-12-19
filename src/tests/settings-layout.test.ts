import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read=(p:string)=>readFileSync(p,'utf8')

describe('设置入口唯一化', () => {
  it('我页不再重复语言/外观/互助转话站', () => {
    const s=read('src/views/MeView.vue')
    expect(s).not.toContain("router.push('/settings/appearance')")
    expect(s).not.toContain("router.push('/settings/language')")
    expect(s).not.toContain('me.p2p.title')
    expect(s).not.toContain('toggleP2P')
  })
  it('设置页保留语言/字体/外观唯一入口', () => {
    const s=read('src/views/SettingsView.vue')
    expect(s).toContain("router.push('/settings/language')")
    expect(s).toContain("router.push('/settings/font')")
    expect(s).toContain("router.push('/settings/appearance')")
  })
  it('外观页不再重复字体入口', () => {
    const s=read('src/views/AppearanceView.vue')
    expect(s).not.toContain("router.push('/settings/font')")
    expect(s).not.toContain('字体大小')
  })
  it('网络与转话站页不显示互助转话站开关', () => {
    const s=read('src/views/NetworkView.vue')
    expect(s).not.toContain('me.p2p.title')
    expect(s).not.toContain('toggleP2P')
    expect(s).not.toContain('p2p-relay-poc')
  })
})
