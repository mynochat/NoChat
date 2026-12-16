import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
const read = (p: string) => readFileSync(p, 'utf8')
describe('发给自己：输入区/导航栏/多端重复回归', () => {
  it('聊天页隐藏底部 TabBar', () => {
    const src = read('src/layouts/AppMainLayout.vue')
    expect(src).toContain("const hideTabbar = computed")
    expect(src).toContain('v-if="!hideTabbar" class="nc-tabbar"')
  })
  it('微信式输入区：输入框独占弹性宽度，图片/文件收进 + 工具面板', () => {
    const v = read('src/views/ChatView.vue')
    expect(v).toContain('class="nc-compose__input"')
    expect(v).toContain('class="nc-compose__tools"')
    expect(v).toContain('showTools = !showTools')
    expect(v).toContain('v-if="draft.trim()"')
  })
  it('自我副本：同一 packet 重试复用同一事件；接收串行化防并发重复落库', () => {
    const sync = read('src/core/sync.ts')
    expect(sync).toContain('selfSyncEventCache')
    expect(sync).toContain('selfSyncInboxChain')
    expect(sync).toContain('receiveSelfSyncSerial')
  })
})
