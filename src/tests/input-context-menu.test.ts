import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('PC 输入框右键与粘贴', () => {
  it('四个聊天输入框都有右键菜单与图片粘贴', () => {
    for (const p of ['src/views/PCMainView.vue','src/views/ChatView.vue','src/views/TabletChatView.vue','src/views/GroupView.vue']) {
      const s = readFileSync(p, 'utf8')
      expect(s, p).toContain('@contextmenu="openInputMenu"')
      expect(s, p).toContain('@paste="onPaste"')
      expect(s, p).toContain('<InputContextMenu')
    }
    expect(readFileSync('src/core/clipboard.ts', 'utf8')).toContain('filesFromPasteEvent')
    expect(readFileSync('desktop/preload.cjs', 'utf8')).toContain('readClipboard')
  })
})
