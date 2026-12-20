import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('身份码图标', () => {
  it('使用证件卡 SVG，不再使用抽象钥匙图标', () => {
    const icons = read('src/components/NcIcon.vue')
    expect(icons).toContain("'id-card':")
    expect(icons).toMatch(/'id-card':\s*\[[^\]]*M6 4h12a2 2 0 0 1 2 2v12/)

    const me = read('src/views/MeView.vue')
    const nav = read('src/layouts/MeNavList.vue')
    const meIdx = me.indexOf("t('me.identityCode')")
    const meBlock = me.slice(Math.max(0, meIdx - 320), meIdx + 220)
    const navLine = nav.split('\n').find(line => line.includes('我的身份码')) || ''

    expect(meBlock).toContain('name="id-card"')
    expect(meBlock).not.toContain('key-round')
    expect(navLine).toContain('name="id-card"')
    expect(navLine).not.toContain('key-round')
  })
})
