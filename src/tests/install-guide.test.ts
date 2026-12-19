import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { detectInstallGuide, desktopInstallInstructions } from '../core/install-guide'

const ios12 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 12_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1'
const iosChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/87.0.4280.77 Mobile/15E148 Safari/604.1'
const androidChrome = 'Mozilla/5.0 (Linux; Android 9; SM-G960F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
const androidFF = 'Mozilla/5.0 (Android 9; Mobile; rv:120.0) Gecko/120.0 Firefox/120.0'
const androidWeChat = 'Mozilla/5.0 (Linux; Android 9; SM-G960F) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/86.0 Mobile Safari/537.36 MicroMessenger/8.0.40'
const winChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const winFF = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0'

describe('PWA 安装兼容指南', () => {
  it('iOS 12 Safari：可添加到主屏幕，给出分享步骤', () => {
    const g = detectInstallGuide({ ua: ios12 })
    expect(g.kind).toBe('ios-safari')
    expect(g.installable).toBe(true)
    expect(g.canOneTap).toBe(false)
    expect(g.steps.join('|')).toMatch(/分享/)
    expect(g.steps.join('|')).toMatch(/添加到主屏幕/)
  })
  it('iOS 12 Chrome：第三方浏览器不可安装，提示改用 Safari', () => {
    const g = detectInstallGuide({ ua: iosChrome })
    expect(g.kind).toBe('ios-other')
    expect(g.installable).toBe(false)
    expect(g.steps.join('|')).toMatch(/Safari/)
  })
  it('Android Chrome：有 prompt 可一键，无 prompt 给菜单步骤', () => {
    const a = detectInstallGuide({ ua: androidChrome, hasInstallPrompt: true })
    expect(a.kind).toBe('android-chromium')
    expect(a.canOneTap).toBe(true)
    const b = detectInstallGuide({ ua: androidChrome, hasInstallPrompt: false })
    expect(b.canOneTap).toBe(false)
    expect(b.steps.join('|')).toMatch(/菜单|安装应用|添加到主屏幕/)
  })
  it('Android Firefox：菜单安装，无 beforeinstallprompt', () => {
    const g = detectInstallGuide({ ua: androidFF, hasInstallPrompt: false })
    expect(g.kind).toBe('android-firefox')
    expect(g.installable).toBe(true)
    expect(g.canOneTap).toBe(false)
  })
  it('Android 微信内置浏览器：不可安装，提示改用 Chrome/Edge', () => {
    const g = detectInstallGuide({ ua: androidWeChat })
    expect(g.kind).toBe('android-unsupported')
    expect(g.installable).toBe(false)
    expect(g.steps.join('|')).toMatch(/Chrome|Edge/)
  })
  it('桌面 Chrome / Firefox', () => {
    expect(detectInstallGuide({ ua: winChrome, hasInstallPrompt: true }).canOneTap).toBe(true)
    const f = detectInstallGuide({ ua: winFF })
    expect(f.installable).toBe(false)
    expect(f.kind).toBe('desktop-firefox')
  })
  it('已安装（standalone / navigator.standalone）', () => {
    expect(detectInstallGuide({ ua: ios12, standalone: true }).kind).toBe('installed')
    expect(detectInstallGuide({ ua: androidChrome, displayModeStandalone: true }).kind).toBe('installed')
  })
})

describe('PWA 安装元数据与缓存修复静态守卫', () => {
  const read = (p: string) => readFileSync(p, 'utf8')
  it('index.html 带 iOS standalone/状态栏/标题/180 图标', () => {
    const html = read('index.html')
    expect(html).toMatch(/mobile-web-app-capable/)
    expect(html).toMatch(/apple-mobile-web-app-capable/)
    expect(html).toMatch(/apple-mobile-web-app-status-bar-style/)
    expect(html).toMatch(/apple-mobile-web-app-title/)
    expect(html).toMatch(/nc-touch-180\.png/)
  })
  it('PWA 启动标记与 v8 manifest：已安装应用不再进入安装页', () => {
    const router = read('src/router.ts')
    const view = read('src/views/InstallView.vue')
    const cfg = read('vite.config.ts')
    expect(router).toMatch(/search\)\.get\('pwa'\) === '1'/)
    expect(view).toMatch(/URLSearchParams\(window\.location\.search\)\.get\('pwa'\) === '1'/)
    expect(cfg).toMatch(/nc-manifest-v8\.webmanifest/)
    expect(cfg).toMatch(/start_url: '\.\/\?pwa=1'/)
  })

  it('manifest 带 192 + 512 PNG 图标与 id', () => {
    const c = read('vite.config.ts')
    expect(c).toMatch(/nc-round-192\.png/)
    expect(c).toMatch(/sizes: '192x192'/)
    expect(c).toMatch(/id: '\.\/'/)
  })
  it('SW 导航零等待返回缓存首屏；更新链接仍兼容旧入口', () => {
    const sw = read('src/sw.ts')
    expect(sw).toMatch(/self\.registration\.update\(\)/)
    expect(sw).toMatch(/return fallbackIndex\(\{ event \} as never\)/)
    expect(read('src/core/update.ts')).toMatch(/from=update/)
    expect(read('src/core/cache-guard.ts')).toMatch(/from=update/)
  })
  it('PC 两态：未装 PWA 先看安装引导页；已装/选择直接接入才看接入方式页', () => {
    const v = read('src/views/InstallView.vue')
    expect(v).toMatch(/desktopGuideMode/)
    expect(v).toMatch(/route\.query\.guide === '1'/)
    // 品牌首屏（NC-425/426 大厂风煽情版）
    expect(v).toMatch(/一种更安静的聊天方式/)
    expect(v).toMatch(/想聊就聊/)
    expect(v).toMatch(/去中心化 永不封号/)
    // #946 精简：已装/直接接入不再画「两张大卡片」选择页，自动进扫码登录页；仅保留极简兜底
    expect(v).not.toMatch(/这台电脑还没有身份/)
    expect(v).not.toMatch(/登录码接入/)
    expect(v).toMatch(/router\.replace\('\/add-device\?role=new'\)/)
    expect(v).toMatch(/扫码登录/)
    expect(v).toMatch(/显示登录二维码/)
    // Windows 桌面安装包下载入口（品牌首屏）
    expect(v).toMatch(/downloads\/NoChat-\$\{VERSION\}-Setup-x64\.exe/)
    expect(v).toMatch(/gitee\.com\/dkj8\/nochat-app\/releases\/download/)
    expect(v).toMatch(/下载 Windows 安装包（高速镜像 \.exe）/)
    expect(v).toMatch(/GitHub 备用下载/)
    expect(v).toMatch(/输入身份码登录/)
    // 批 1：平板 = 消费端（不画安装引导，直接接入选择）
    expect(v).toMatch(/tabletMode/)
    expect(v).toMatch(/!tabletMode/)
    // 批 1：安装引导三态（一键安装 / 无安装事件 / 已安装成功）+ 手机安装二维码
    expect(v).not.toMatch(/暂时不安装？直接接入已有身份/)
    expect(v).toMatch(/改用 Chrome \/ Edge 安装/)
    expect(v).toMatch(/已安装到这台电脑，请从桌面或开始菜单打开 NoChat/)
    expect(v).toMatch(/用手机相机扫一扫，安装到手机/)
    expect(v).toMatch(/安装 NoChat 到这台电脑/)
    expect(v).toMatch(/\/add-device\?role=new/)
    expect(v).toMatch(/\/identity\/input/)
    expect(v).toMatch(/document\.title = 'NoChat'/)
    // 正确的安装流程文案在 desktopInstallInstructions（Chrome / Edge 各自步骤）
    const g = read('src/core/install-guide.ts')
    expect(g).toMatch(/将页面安装为应用/)
    expect(g).toMatch(/将此站点作为应用安装/)
    expect(g).toMatch(/投放、保存和分享/)
  })
  it('桌面安装分步引导：Chrome / Edge 流程正确、Firefox 明确不可装', () => {
    const chrome = desktopInstallInstructions(winChrome)
    expect(chrome.browser).toBe('Chrome')
    expect(chrome.installable).toBe(true)
    expect(chrome.steps.join('|')).toMatch(/投放、保存和分享/)
    expect(chrome.steps.join('|')).toMatch(/将页面安装为应用/)
    const edge = desktopInstallInstructions('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0')
    expect(edge.browser).toBe('Edge')
    expect(edge.installable).toBe(true)
    expect(edge.steps.join('|')).toMatch(/应用.*将此站点作为应用安装/)
    const ff = desktopInstallInstructions(winFF)
    expect(ff.installable).toBe(false)
    expect(ff.steps.join('|')).toMatch(/Chrome 或 Edge/)
  })
  it('扫码入口强制新设备出码；输入身份码直达 /identity/input', () => {
    expect(read('src/views/AddDeviceView.vue')).toMatch(/route\.query\.role === 'new'/)
    expect(read('src/views/InstallView.vue')).toMatch(/identity\/input/)
  })
  it('应用启动时注册 beforeinstallprompt 监听', () => {
    expect(read('src/bootstrap.ts')).toMatch(/startInstallWatch\(\)/)
  })
})


