// @vitest-environment jsdom
// ChatView 对标 FigCraft NC-163（聊天-文字消息）：顶栏 / 气泡 / 输入栏行为验证。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { ref } from 'vue'
import { i18n, setLocale } from '../i18n'

const mocks = vi.hoisted(() => ({
  send: vi.fn(async () => {}),
  loadMessages: vi.fn(async () => {}),
}))

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me-pub',
    SELF_CONV: 'self',
    messages: [
      { id: 'm1', convId: 'peer-1', from: 'peer-1', ts: Date.now() - 60000, type: 'text', plaintext: '早，昨晚那份日志我看了' },
      { id: 'm2', convId: 'peer-1', from: 'me-pub', ts: Date.now() - 30000, type: 'text', plaintext: '我也对上了' },
    ],
    contactList: [{ pubkey: 'peer-1', remark: '', profile: { displayName: '陈屿', avatar: '' } }],
    groupList: [],
    deviceList: [],
    directAvailable: false,
    directSendFile: vi.fn(),
    mutualOf: () => [],
    myAvatar: '',
    unread: {},
    loadMessages: mocks.loadMessages,
    onDirectState: vi.fn(() => () => {}),
    resetDirect: vi.fn(),
    send: mocks.send,
    refresh: vi.fn(async () => {}),
    onUnread: vi.fn(() => () => {}),
  }),
}))
vi.mock('../core/db', () => ({ getProfile: async () => ({ displayName: '我', avatar: '' }) }))
vi.mock('../composables/useTranslatePrefs', () => ({
  useTranslatePrefs: () => ({
    autoTranslate: ref(false),
    targetLang: ref('en'),
    setAutoTranslate: vi.fn(),
  }),
}))

import ChatView from '../views/ChatView.vue'

async function mountChat() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/chat/:convId', component: ChatView },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/chat/peer-1')
  await router.isReady()
  const w = mount(ChatView, { global: { plugins: [router, i18n] }, attachTo: document.body })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
})

describe('聊天页（FigCraft NC-163）行为', () => {
  it('顶栏：返回箭头 + 左对齐标题（对方昵称）+ 端到端加密副标题 + 更多按钮', async () => {
    const { w } = await mountChat()
    const head = w.find('.nc-header--chat')
    expect(head.exists()).toBe(true)
    expect(head.find('.nc-header__title').text()).toBe('陈屿')
    expect(head.find('.nc-chat__sub').text()).toBe('端到端加密')
    expect(w.find('.nc-back').text()).toBe('')
    await head.find('.nc-header__actions button').trigger('click')
    await flushPromises()
    w.unmount()
  })

  it('消息气泡：对方白底气泡、自己蓝底气泡，文本完整显示', async () => {
    const { w } = await mountChat()
    const others = w.findAll('.nc-msg:not(.nc-msg--self)')
    const selfs = w.findAll('.nc-msg--self')
    expect(others.length).toBe(1)
    expect(selfs.length).toBe(1)
    expect(others[0].find('.nc-bubble').text()).toContain('早，昨晚那份日志我看了')
    expect(selfs[0].find('.nc-bubble').text()).toContain('我也对上了')
    expect(others[0].find('.nc-msg__sender').text()).toBe('陈屿')
    w.unmount()
  })

  it('输入栏：默认显示加号/表情；输入文字后出现发送并真实调用 store.send', async () => {
    const { w } = await mountChat()
    const ta = w.find('textarea.nc-compose__input')
    expect(ta.exists()).toBe(true)
    expect(ta.attributes('placeholder')).toBe('输入消息…')
    expect(w.find('.nc-compose__send').exists()).toBe(false)

    await ta.setValue('你好')
    await flushPromises()
    const send = w.find('.nc-compose__send')
    expect(send.exists()).toBe(true)
    expect(send.text()).toBe('发送')
    await send.trigger('click')
    await flushPromises()
    expect(mocks.send).toHaveBeenCalledWith('peer-1', { type: 'text', text: '你好' })
    expect((w.find('textarea.nc-compose__input').element as HTMLTextAreaElement).value).toBe('')
    w.unmount()
  })

  it('加号面板保留真实工具：图片 / 相机 / 视频通话 / 定位 / 文件 / 扫一扫 / 语音通话', async () => {
    const { w } = await mountChat()
    const plus = w.findAll('.nc-compose__circle').find(b => b.attributes('aria-expanded') !== undefined)
    expect(plus).toBeTruthy()
    await plus!.trigger('click')
    await flushPromises()
    const tools = w.findAll('.nc-compose__tool')
    expect(tools.length).toBeGreaterThanOrEqual(6)
    const text = w.find('.nc-compose__tools').text()
    for (const label of ['图片', '拍摄', '视频通话', '位置', '文件', '扫一扫']) {
      expect(text, label).toContain(label)
    }
    w.unmount()
  })
})
