import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('P2-C 设置与通知入口收敛', () => {
  it('我页身份资料里保留我的二维码入口（FigCraft NC-029）', () => {
    const me = read('src/views/MeView.vue')
    expect(me).toContain("router.push('/me/qr')")
    expect(me).toMatch(/name="qr-code"[\s\S]{0,200}t\('me\.myQr'\)/)
    expect(me).toContain("router.push('/profile/edit')")
    expect(me).toContain("router.push('/settings/nc')")
    expect(me).toContain("t('me.sec.identity')")
  })

  it('通用/外观恢复三项平铺：语言 / 字体大小 / 外观，不再折叠', () => {
    const s = read('src/views/SettingsView.vue')
    expect(s).toContain("t('me.sec.tools')")
    expect(s).toContain("t('me.sec.more')")
    expect(s).not.toContain('showGeneral')
    for (const p of ['/settings/language', '/settings/font', '/settings/appearance']) {
      expect(s).toContain(`router.push('${p}')`)
    }
  })

  it('设置页不再出现通用/外观折叠开关，三项直接平铺', () => {
    const s = read('src/views/SettingsView.vue')
    expect(s).not.toContain('showGeneral')
    expect(s).not.toContain('s-general__opt')
    expect(s).not.toContain('通用/外观')
    for (const p of ["/settings/language", '/settings/font', '/settings/appearance']) expect(s).toContain(p)
  })

  it('PC 设置不再重复外观分区', () => {
    const pc = read('src/views/PCSettingsView.vue')
    expect(pc).toContain("label: '通用/外观'")
    expect(pc).not.toContain("key: 'appearance'")
    expect(pc).toContain('FONT_SCALE_ORDER')
    expect(pc).toContain('chooseFontScale')
    expect(pc).toContain('chooseTheme')
  })

  it('推送诊断、公钥、测试入口不展示', () => {
    for (const f of ['src/views/SettingsView.vue', 'src/views/PCSettingsView.vue', 'src/views/MeView.vue']) {
      const v = read(f)
      for (const token of ['pushDiag', 'pushAuto', 'testPushDetailed', '公钥', '测试推送', 'nc-push-diag', 'nc-push-node']) {
        expect(v, `${f} 不应出现：${token}`).not.toContain(token)
      }
    }
  })

  it('离线提醒保持默认开启且不在界面暴露', () => {
    const store = read('src/stores/app.ts')
    expect(store).toContain('const pushAuto = ref(true)')
    expect(store).toContain('async function setPushAuto(on: boolean): Promise<void>')
  })
})
