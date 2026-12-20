import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

const CHAT_FILES = [
  'src/views/ChatView.vue',
  'src/views/TabletChatView.vue',
  'src/views/GroupView.vue',
  'src/views/PCMainView.vue',
  'src/views/MeetChatView.vue',
]

describe('聊天输入手感（微信式）静态契约', () => {
  const pages = CHAT_FILES.map(path => ({ path, src: read(path) }))

  for (const { path, src } of pages) {
    it(`${path} 具备自动增高、IME 组合、发送锁与滚动跟随`, () => {
      expect(src, path).toContain('autoResize')
      expect(src, path).toContain('onCompositionStart')
      expect(src, path).toContain('onCompositionEnd')
      expect(src, path).toContain('onInputKeydown')
      expect(src, path).toContain('e.shiftKey')
      expect(src, path).toContain('sending')
      expect(src, path).toContain('restoreDraft')
      expect(src, path).toContain('if (draft.value) return')
      expect(src, path).toContain('followBottom')
      expect(src, path).toContain('onListScroll')
      expect(src, path).toContain('@scroll.passive="onListScroll"')
      expect(src, path).toContain('<textarea')
      expect(src, path).toContain('@input')
      expect(src, path).toContain('@keydown')
    })
  }

  it('手机聊天页输入栏按微信 1:1 结构：语音/键盘切换 + 圆形表情/加号 + 两页工具面板', () => {
    for (const path of ['src/views/ChatView.vue', 'src/views/GroupView.vue']) {
      const src = read(path)
      expect(src, path).toContain('nc-compose__circle')
      expect(src, path).toContain('nc-compose__field')
      expect(src, path).toContain('nc-compose__inline-mic')
      expect(src, path).toContain('nc-compose__voice-pad')
      expect(src, path).toContain("'voice-wave'")
      expect(src, path).toContain("'keyboard'")
      expect(src, path).toContain('name="plus"')
      expect(src, path).toContain('toolPage === 0')
      expect(src, path).toContain('toolPage === 1')
    }
  })

  it('手机聊天页语音按住说话 / 上滑取消契约', () => {
    for (const path of ['src/views/ChatView.vue', 'src/views/GroupView.vue']) {
      const src = read(path)
      expect(src, path).toContain('onRecordPointerDown')
      expect(src, path).toContain('onRecordPointerUp')
      expect(src, path).toContain('onRecordPointerCancel')
      expect(src, path).toContain('RECORD_CANCEL_DISTANCE = 56')
      expect(src, path).toContain('abortRecording')
      expect(src, path).toContain('getTracks().forEach')
      expect(src, path).toContain('chat.holdToTalk')
      expect(src, path).toContain('chat.holdHint')
      expect(src, path).not.toContain('chat.recording.hint')
    }
  })

  it('平板聊天页具备按住说话 / 上滑取消与轨道清理', () => {
    const src = read('src/views/TabletChatView.vue')
    expect(src).toContain('onRecordPointerDown')
    expect(src).toContain('RECORD_CANCEL_DISTANCE')
    expect(src).toContain('abortRecording')
    expect(src).toContain('stopMicTracks')
  })

  it('PC 主界面聊天区接真实附件、查看器、通话与自动增高输入', () => {
    const src = read('src/views/PCMainView.vue')
    expect(src).not.toContain("router.push('/chat/' + convId)")
    expect(src).toContain('accept="image/*"')
    expect(src).toContain('multiple')
    expect(src).toContain('compressImage')
    expect(src).toContain('AttachmentViewer')
    expect(src).toContain('__NC_LOGO__')
    expect(src).toContain('nc-logo-vector.svg')
    expect(src).toContain('@scroll.passive="onListScroll"')
    expect(src).toContain('@compositionstart="onCompositionStart"')
    expect(src).toContain('@compositionend="onCompositionEnd"')
    expect(src).toContain(':disabled="!draft.trim() || sending"')
    expect(src).toMatch(/router\.push\(kind === 'video' \? `\/call\/\$\{id\}\?video=1` : `\/call\/\$\{id\}`\)/)
  })

  it('遇见临时对话改为自适应 textarea，保留图片压缩、失败重试与发送锁', () => {
    const src = read('src/views/MeetChatView.vue')
    expect(src).toContain('<textarea')
    expect(src).toContain('maxlength="500"')
    expect(src).toContain('compressImageToBudget')
    expect(src).toContain('MEET_IMAGE_MAX_BYTES')
    expect(src).toContain('retry')
    expect(src).toContain('@scroll.passive="onListScroll"')
    expect(src).toContain('@compositionstart="onCompositionStart"')
    expect(src).toContain('@compositionend="onCompositionEnd"')
    expect(src).toContain(':disabled="busy || sending || !draft.trim()"')
    expect(src).not.toContain('@keyup.enter="send"')
  })
})
