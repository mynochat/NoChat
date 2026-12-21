import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('Windows 桌面安装包与自动升级守卫', () => {
  it('品牌页提供 Windows 安装包下载入口', () => {
    const v = read('src/views/InstallView.vue')
    expect(v).toMatch(/gitee\.com\/dkj8\/nochat-app\/releases\/download/)
    expect(v).toMatch(/下载 Windows 安装包（高速镜像 \.exe）/)
    expect(v).not.toMatch(/GitHub 备用下载/)
    const stage = read('desktop/scripts/stage-dist.mjs')
    expect(stage).toMatch(/gitee\.com\/dkj8\/nochat-app\/releases\/download/)
    expect(stage).toMatch(/const latestPath = path\.join\(outDir, 'latest\.yml'\)/)
    expect(stage).not.toMatch(/fs\.copyFileSync\([^\n]*Setup-x64/)
    expect(stage).toMatch(/latest\.yml/)
  })

  it('桌面壳打包本地 dist、托盘常驻、通知桥与自动更新', () => {
    const main = read('desktop/main.cjs')
    expect(main).toContain("require('electron-updater')")
    expect(main).toMatch(/autoUpdater\.autoDownload = true/)
    expect(main).toMatch(/autoUpdater\.autoInstallOnAppQuit = true/)
    expect(main).toMatch(/quitAndInstall\(true, true\)/)
    expect(main).toMatch(/win\.hide\(\)/)
    expect(main).toMatch(/nochat:notify/)
    expect(main).toMatch(/backgroundThrottling: false/)
    const pkg = JSON.parse(read('desktop/package.json'))
    expect(pkg.build.extraResources[0]).toMatchObject({ from: '../dist', to: 'app-dist' })
    expect(pkg.build.publish[0].url).toBe('https://mynochat.github.io/NoChat/downloads/')
    expect(pkg.build.nsis.oneClick).toBe(false)
  })

  it('桌面版由原生自动更新器接管，不落入 PWA 页内升级流程', () => {
    expect(read('src/core/update.ts')).toMatch(/nochatDesktop\?\.isDesktop/)
  })

  it('桌面通知对齐应用身份、图标与任务角标', () => {
    const main = read('desktop/main.cjs')
    expect(main).toContain("const APP_ID = 'app.nochat.desktop'")
    expect(main).toMatch(/app\.setAppUserModelId\(APP_ID\)/)
    expect(main).toMatch(/appId: APP_ID/)
    expect(main).toMatch(/icon: NOTIFY_ICON\.isEmpty\(\) \? undefined : NOTIFY_ICON/)
    expect(main).toMatch(/ipcMain\.on\('nochat:badge'/)
    expect(main).toMatch(/app\.setBadgeCount\(count\)/)
    const preload = read('desktop/preload.cjs')
    expect(preload).toMatch(/setBadgeCount/)
    const store = read('src/stores/app.ts')
    expect(store).toMatch(/desktopBadgeCount/)
    expect(store).toMatch(/setAppBadge/)
    expect(store).toMatch(/setBadgeCount/)
  })
})
