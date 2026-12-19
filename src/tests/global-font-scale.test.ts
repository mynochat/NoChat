import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')

describe('字体大小全局生效', () => {
  it('字号统一乘以 --font-scale，输入页/聊天页/设置页均生效', () => {
    const theme = read('src/styles/theme.css')
    expect(theme).toContain('--font-scale: 1')
    for (const p of ['src/styles/theme.css','src/views/ChatView.vue','src/views/FontSizeView.vue','src/views/SettingsView.vue','src/views/MeView.vue','src/views/NetworkView.vue']) {
      const s = read(p)
      expect(s, p).toMatch(/font-size:\s*calc\([^;]*var\(--font-scale\)[^;]*\)/)
      expect(s, p).not.toMatch(/font-size:\s*[0-9.]+px/)
    }
    // 启动错误兜底不依赖主题变量，允许保留固定字号
    expect(read('src/core/font-size.ts')).toContain('--font-scale')
  })
})
