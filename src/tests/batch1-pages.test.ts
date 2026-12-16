import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('画布整改批 1 接线守卫（2026-12-15）', () => {
  it('InstallView：安装引导三态 + 接入方式选择（NC-329/413/415/417）+ 平板消费端', () => {
    const v = read('src/views/InstallView.vue')
    for (const s of ['一种更安静的聊天方式', '想聊就聊', '去中心化 永不封号', '我们受够了！NoChat！', '我们的聊天自己做主！', '密文传输，不设服务器', '好友聊天，不受监管', '惟一账号，永不被封', '畅快聊天，自由一点', '安装 NoChat 到这台电脑', '用手机相机扫一扫，安装到手机', '如果浏览器没有弹出安装按钮', '改用 Chrome / Edge 安装', '已安装到这台电脑，请从桌面或开始菜单打开 NoChat', '扫码登录', '显示登录二维码', '输入身份码登录']) {
      expect(v, s).toContain(s)
    }
    for (const s of ['暂时不安装？直接接入已有身份 →', '扫一扫打开分布式中继页，安装到手机', '12 词身份码只在本机校验', '开源客户端 · 无账号体系', '从桌面或开始菜单打开，独立窗口运行']) expect(v, s).not.toContain(s)
    expect(v).toMatch(/isTabletUA/)
    expect(v).toMatch(/desktopGuideMode.*!tabletMode/)
  })

  it('AddDeviceView：登录码等待扫描 / 已过期 / 三步 / 重新生成（旧码作废）', () => {
    const v = read('src/views/AddDeviceView.vue')
    for (const s of ['扫码登录', '请用手机上的 NoChat 扫一扫下方二维码', '二维码 3 分钟内有效 · 仅限单次使用', '输入身份码登录', '刷新二维码', '二维码已过期', '出于安全，过期码不可再用，请刷新后重新扫码。', '登录确认', '是否登录这台电脑？', '取消', '确认登录', '手机已确认，正在完成登录…']) {
      expect(v, s).toContain(s)
    }
    expect(v).toMatch(/route\.query\.role === 'new'/)
  })

  it('方向铁律：PC / 平板不进扫码角色；错误态兜底直达 /identity/input', () => {
    const v = read('src/views/AddDeviceView.vue')
    expect(v).toMatch(/deviceType\(\) !== 'phone'/)
    expect(v).toMatch(/router\.replace\('\/devices'\)/)
    expect(v).toMatch(/function goInput\(\) \{ router\.push\('\/identity\/input'\) \}/)
    // 关键兜底按钮用 goInput，不再把错误态送去 /recovery
    expect(v).toMatch(/@click="goInput">\{\{ t\('identity\.import\.manual'\) \}\}/)
    expect(v).not.toMatch(/@click="goRecovery"/)
  })
})
