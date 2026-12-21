import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('任务线 D · PC 文件拖拽、进度、重试与截图边界', () => {
  const s = read('src/views/PCMainView.vue')

  it('聊天区接真实拖放事件，不依赖假按钮', () => {
    expect(s).toContain('@dragenter="onDragEnter"')
    expect(s).toContain('@dragover="onDragOver"')
    expect(s).toContain('@dragleave="onDragLeave"')
    expect(s).toContain('@drop="onDrop"')
    expect(s).toContain('function queueFiles(')
    expect(s).toContain("Array.from(e.dataTransfer?.types || []).includes('Files')")
  })

  it('上传队列有真实字节进度、失败态与重试按钮', () => {
    expect(s).toContain('r.onprogress = ev =>')
    expect(s).toContain('ev.lengthComputable')
    expect(s).toContain("Math.round((ev.loaded / ev.total) * 100)")
    expect(s).toContain("u.phase = 'failed'")
    expect(s).toContain('@click="sendUpload(u)"')
    expect(s).toContain('class="pc-upload__bar"')
    expect(s).toContain(":style=\"{ width: `${u.progress}%` }\"")
  })

  it('截图只在浏览器真有屏幕共享能力时出现，否则如实标注平台限制', () => {
    expect(s).toContain("!!navigator.mediaDevices?.getDisplayMedia")
    expect(s).toContain('v-if="screenshotSupported"')
    expect(s).toContain('aria-label="屏幕截图"')
    expect(s).toContain('v-else class="pc-chat__limit"')
    expect(s).toContain('截图需桌面浏览器授权')
    expect(s).toContain('getDisplayMedia!({ video: true, audio: false })')
    expect(s).toContain('canvas.toBlob(resolve, \'image/jpeg\', 0.86)')
  })

  it('发送仍走 store.send，压缩图片与 25MB 上限没有被绕过', () => {
    expect(s).toContain('await store.send(id, {')
    expect(s).toContain('await compressImage(u.file)')
    expect(s).toContain('u.file.size > MAX_CHAT_FILE_BYTES')
  })
})
