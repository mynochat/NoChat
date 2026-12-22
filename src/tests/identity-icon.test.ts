import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('身份码图标', () => {
  it('身份码唯一入口在「账号与安全」，使用证件卡 SVG（0.8.21 我页不再重复出现）', () => {
    const icons = read('src/components/NcIcon.vue')
    expect(icons).toContain("'id-card':")
    expect(icons).toMatch(/'id-card':\s*\[[^\]]*M6 4h12a2 2 0 0 1 2 2v12/)

    const acct = read('src/views/AccountSecurityView.vue')
    const idx = acct.indexOf("t('me.identityCode')")
    expect(idx).toBeGreaterThan(-1)
    const block = acct.slice(Math.max(0, idx - 320), idx + 220)
    expect(block).toContain('name="id-card"')
    expect(block).not.toContain('key-round')

    // 我页根级不再重复暴露身份码入口；PC/平板导航行保留证件卡图标
    const me = read('src/views/MeView.vue')
    expect(me).not.toContain("router.push('/me/phrase')")
    const nav = read('src/layouts/MeNavList.vue')
    const navLine = nav.split('\n').find(line => line.includes('我的身份码')) || ''
    expect(navLine).toContain('name="id-card"')
    expect(navLine).not.toContain('key-round')
  })
})
