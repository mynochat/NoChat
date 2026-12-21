import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(p, 'utf8')

describe('PC 截图融合 DefuSnap 核心体验', () => {
  it('Electron 桥提供桌面截图与剪贴板复制', () => {
    const main = read('desktop/main.cjs')
    expect(main).toContain('desktopCapturer')
    expect(main).toContain('nochat:capture-screen')
    expect(main).toContain('nochat:copy-image')
    expect(main).toContain("globalShortcut.register('CommandOrControl+Alt+S'")
    const preload = read('desktop/preload.cjs')
    expect(preload).toContain('captureScreen')
    expect(preload).toContain('copyImage')
    expect(preload).toContain('onScreenshotShortcut')
  })
  it('截图编辑器有选区、标注、撤销、复制与发送', () => {
    const c = read('src/components/PcScreenshotOverlay.vue')
    for (const s of ['框选', '矩形', '箭头', '画笔', '文字', '马赛克', 'undo', 'copyImage', 'sendImage', 'pointerdown']) expect(c).toContain(s)
  })
  it('PC 主界面接快捷键、截图覆盖层和现有发送队列', () => {
    const p = read('src/views/PCMainView.vue')
    expect(p).toContain('PcScreenshotOverlay')
    expect(p).toContain('onScreenshotShortcut')
    expect(p).toContain('screenshotOpen')
    expect(p).toContain('queueFiles([file])')
  })
})
