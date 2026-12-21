import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('P2-C 设置与通知入口收敛', () => {
  it('我页首卡右侧直接放二维码小图标', () => {
    const me = read('src/views/MeView.vue')
    expect(me).toMatch(/nc-profile-hero__qr[\s\S]{0,260}name="qr-code"/)
    expect(me).toContain("@click.stop=\"router.push('/me/qr')\"")
  })

  it('语言/字体/外观收敛到通用/外观，历史入口仅隐藏保留', () => {
    const s = read('src/views/SettingsView.vue')
    expect(s).toContain('通用/外观')
    expect(s).toContain('showGeneral')
    expect(s).toContain('FONT_SCALE_ORDER')
    expect(s).toContain('chooseTheme')
    const hidden = s.slice(s.indexOf('style="display:none"'))
    for (const p of ['/settings/language', '/settings/font', '/settings/appearance']) {
      expect(hidden).toContain(`router.push('${p}')`)
    }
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
