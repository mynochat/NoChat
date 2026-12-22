// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('字体大小页 · 滑块置顶且样式生效', () => {
  const s = read('src/views/FontSizeView.vue')

  it('滑块工具条位于页眉下方、预览区上方', () => {
    const toolbar = s.indexOf('class="fs-toolbar"')
    const preview = s.indexOf('class="fs-preview"')
    expect(toolbar).toBeGreaterThan(-1)
    expect(preview).toBeGreaterThan(-1)
    expect(toolbar).toBeLessThan(preview)
  })

  it('模板与样式类名一致，不再残留旧 fs-footer', () => {
    expect(s).not.toContain('fs-footer')
    expect(s).toContain('.fs-toolbar {')
    expect(s).toContain('border-bottom: 1px solid var(--row-line)')
  })

  it('保留 7 档滑块、完成落盘与取消回滚', () => {
    expect(s).toContain('min="0"')
    expect(s).toContain('max="6"')
    expect(s).toContain('app.setFontScale(level.value)')
    expect(s).toContain('app.setFontScale(initial)')
  })
})

describe('「我」页 · 头像昵称 NC 号入口恢复', () => {
  const me = read('src/views/MeView.vue')
  const profile = read('src/views/MyProfileView.vue')
  const nav = read('src/layouts/MeNavList.vue')

  it('我页提供编辑资料与我的 NC 号入口，头像/昵称/NC 号不再丢失', () => {
    expect(me).toContain("router.push('/profile/edit')")
    expect(me).toContain("router.push('/settings/nc')")
    expect(me).toContain("t('me.editProfile')")
    expect(me).toContain("t('me.ncEntry')")
  })

  it('保留我的二维码入口、内嵌全部设置；身份码只在账号与安全（0.8.21）', () => {
    expect(me).toContain("router.push('/me/qr')")
    expect(me).not.toContain("router.push('/me/phrase')")
    expect(read('src/views/AccountSecurityView.vue')).toContain("router.push('/me/phrase')")
    expect(me).toContain('<SettingsView :embedded="true"')
  })

  it('资料页与导航列表同步提供编辑资料和 NC 号入口', () => {
    expect(profile).toContain("router.push('/profile/edit')")
    expect(profile).toContain("router.push('/settings/nc')")
    expect(nav).toContain('/profile/edit')
    expect(nav).toContain('/settings/nc')
  })
})
