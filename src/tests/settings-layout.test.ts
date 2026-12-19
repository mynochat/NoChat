import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(p, 'utf8')

describe('设置入口拍平', () => {
  it('我页直接承载全部设置，不再有二级设置入口', () => {
    const s = read('src/views/MeView.vue')
    expect(s).toContain('<SettingsView :embedded="true"')
    expect(s).not.toContain("router.push('/settings')")
    expect(s).not.toContain('me.p2p.title')
    expect(s).not.toContain('toggleP2P')
  })

  it('设置组件支持嵌入我页，并保留全部设置项', () => {
    const s = read('src/views/SettingsView.vue')
    expect(s).toContain("defineProps<{ embedded?: boolean }>()")
    expect(s).toContain('v-if="!props.embedded"')
    expect(s).toContain(`:class=\"props.embedded ? 's-body s-body--embedded' : 'nc-page__body nc-page__scroll s-body'\"`)
    expect(s).toContain("router.push('/settings/language')")
    expect(s).toContain("router.push('/settings/font')")
    expect(s).toContain("router.push('/settings/appearance')")
    expect(s).toContain("router.push('/settings/network')")
    expect(s).toContain("router.push('/privacy')")
    expect(s).toContain("router.push('/account/security')")
  })

  it('PC/平板我侧栏直达各项设置，不再有设置折叠项', () => {
    const s = read('src/layouts/MeNavList.vue')
    expect(s).not.toContain("go('/settings')")
    for (const p of ['/settings/language', '/settings/font', '/settings/appearance', '/settings/network', '/privacy', '/account/security', '/settings/clear-data']) {
      expect(s).toContain(`go('${p}')`)
    }
  })

  it('外观页不再重复字体入口', () => {
    const s = read('src/views/AppearanceView.vue')
    expect(s).not.toContain("router.push('/settings/font')")
    expect(s).not.toContain('字体大小')
  })

  it('网络与转话站页不显示互助转话站开关', () => {
    const s = read('src/views/NetworkView.vue')
    expect(s).not.toContain('me.p2p.title')
    expect(s).not.toContain('toggleP2P')
    expect(s).not.toContain('p2p-relay-poc')
  })

  it('/settings 旧链接直接回我页', () => {
    const s = read('src/router.ts')
    expect(s).toContain("{ name: 'settings', path: '/settings', shell: 'M', redirectTo: '/me' }")
  })
})
