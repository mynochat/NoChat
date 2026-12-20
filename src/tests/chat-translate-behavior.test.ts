// @vitest-environment jsdom
// 聊天翻译 UI 链路行为验证（微信式 · 译文只增不改）：
// 右键消息 →「翻译」→ core 返回译文 → DOM 同气泡内新增译文，原文不改写。
// 覆盖"core 有 translateText 但 UI 没接"这类运行时盲区。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { ref } from 'vue'
import { i18n, setLocale } from '../i18n'

const msg = {
  id: 'm1', convId: 'peer-pub', kind: 'dm', from: 'peer-pub',
  type: 'text', plaintext: '你好世界', ciphertext: 'x', ts: 1, status: 'sent'
}
const loadMessages = vi.fn(async () => {})
const onDirectState = vi.fn(() => () => {})

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me-pub', SELF_CONV: 'self', messages: [msg], contactList: [],
    directAvailable: false, myAvatar: '',
    loadMessages, onDirectState, resetDirect: vi.fn(),
    send: vi.fn(async () => {}), refresh: vi.fn(async () => {})
  })
}))
vi.mock('../core/db', () => ({ getProfile: async () => null }))
vi.mock('../composables/useTranslatePrefs', () => ({
  useTranslatePrefs: () => ({ autoTranslate: ref(false), targetLang: ref('en'), setAutoTranslate: vi.fn() })
}))
const translateText = vi.fn(async (_text: string, _targetLang: string, _opts?: any) => ({ text: 'Hello world', translated: true, engine: 'local' as const, detectedFrom: 'zh-CN' }))
vi.mock('../core/translate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../core/translate')>()
  return { ...real, translateText: (text: string, targetLang: string, opts?: any) => translateText(text, targetLang, opts) }
})

import ChatView from '../views/ChatView.vue'

beforeEach(() => { setLocale('zh-CN'); translateText.mockClear(); localStorage.clear() })

describe('ChatView · 翻译UI链路', () => {
  it('右键文本消息→翻译→同气泡新增译文，原文保持不变（译文只增不改）', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/chat/:convId', component: ChatView }]
    })
    router.push('/chat/peer-pub')
    await router.isReady()
    const w = mount(ChatView, { global: { plugins: [router, i18n] } })
    await flushPromises()

    // 原文在 DOM 中
    expect(w.text()).toContain('你好世界')

    // 右键消息气泡 → 出现翻译菜单（菜单已 Teleport 到 body，按真实 DOM 查询）
    const bubble = w.find('.nc-msg')
    await bubble.trigger('contextmenu', { clientX: 10, clientY: 10 })
    await flushPromises()
    const translateBtn = Array.from(document.body.querySelectorAll('button'))
      .find(b => b.textContent?.trim() === '翻译') as HTMLButtonElement | undefined
    expect(translateBtn, '翻译菜单应出现').toBeTruthy()

    // 点翻译 → core 被调用 → 译文出现
    translateBtn!.click()
    await flushPromises()
    expect(translateText).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('Hello world')
    // 原文仍在，未被译文替换（只增不改）
    expect(w.text()).toContain('你好世界')
    w.unmount()
  })
})
