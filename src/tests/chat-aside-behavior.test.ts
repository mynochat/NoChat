// @vitest-environment jsdom
// PC/平板右侧会话资料栏（290）行为验证：资料、通话入口、共同好友、免打扰/置顶真实落本机、i18n。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

const state = vi.hoisted(() => ({
  contacts: [{ pubkey: 'c1', remark: '', profile: { displayName: '李舟', avatar: '' } }] as any[],
  groups: [{ id: 'g1', name: '周末徒步群', members: [{ pubkey: 'me' }, { pubkey: 'c1' }, { pubkey: 'c2' }] }] as any[],
  mutuals: [{ pubkey: 'm1', remark: '', profile: { displayName: '王悦' } }] as any[],
}))

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me',
    SELF_CONV: 'self',
    contactList: state.contacts,
    groupList: state.groups,
    mutualOf: vi.fn(async () => state.mutuals),
  }),
}))

import ChatAside from '../components/ChatAside.vue'

async function mountAt(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/chat/:convId', component: ChatAside },
      { path: '/group/:gid', component: ChatAside },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const w = mount(ChatAside, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  localStorage.clear()
  setLocale('zh-CN')
  state.contacts = [{ pubkey: 'c1', remark: '', profile: { displayName: '李舟', avatar: '' } }]
  state.groups = [{ id: 'g1', name: '周末徒步群', members: [{ pubkey: 'me' }, { pubkey: 'c1' }, { pubkey: 'c2' }] }]
  state.mutuals = [{ pubkey: 'm1', remark: '', profile: { displayName: '王悦' } }]
})

describe('会话资料栏（PC/平板）行为', () => {
  it('单聊：显示对方资料、语音/视频入口、共同好友，免打扰与置顶真实写入本机偏好', async () => {
    const { w, router } = await mountAt('/chat/c1')
    expect(w.find('.nc-aside__head').text()).toBe('聊天信息')
    expect(w.find('.nc-aside__name').text()).toBe('李舟')
    expect(w.find('.nc-aside__sub').text()).toBe('端到端加密 · 仅本机保存')
    const acts = w.findAll('.nc-aside__act')
    expect(acts.map(a => a.text())).toEqual(['语音', '视频'])
    expect(acts[0].attributes('disabled')).toBeUndefined()
    expect(w.text()).toContain('共同好友')
    expect(w.text()).toContain('王悦')

    // 免打扰 / 置顶：点一次翻转并写入 localStorage
    const rows = w.findAll('.nc-aside__row')
    const mute = rows.find(r => r.text().includes('消息免打扰'))!
    const pin = rows.find(r => r.text().includes('置顶聊天'))!
    expect(mute.find('.nc-aside__state').text()).toBe('已关闭')
    await mute.trigger('click')
    await pin.trigger('click')
    expect(mute.find('.nc-aside__state').text()).toBe('已开启')
    expect(pin.find('.nc-aside__state').text()).toBe('已开启')
    const saved = JSON.parse(localStorage.getItem('nochat-chat-prefs') || '{}')
    expect(saved.c1).toEqual({ mute: true, pinned: true })

    // 语音按钮跳通话路由
    await w.findAll('.nc-aside__act')[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/call/c1')
    w.unmount()
  })

  it('多端传输助手：不显示通话按钮且禁用；复制/多端资料文案正确', async () => {
    const { w } = await mountAt('/chat/self')
    expect(w.find('.nc-aside__name').text()).toBe('多端传输助手')
    expect(w.find('.nc-aside__sub').text()).toBe('仅本机可见')
    expect(w.findAll('.nc-aside__act').every(a => a.attributes('disabled') !== undefined)).toBe(true)
    await w.findAll('.nc-aside__act')[0].trigger('click')
    await flushPromises()
    expect(w.find('.nc-aside__name').text()).toBe('多端传输助手')
    w.unmount()
  })

  it('群聊：显示群名与成员数 · 端到端加密，并给出群资料/群公告/群成员入口', async () => {
    const { w, router } = await mountAt('/group/g1')
    expect(w.find('.nc-aside__name').text()).toBe('周末徒步群')
    expect(w.find('.nc-aside__sub').text()).toBe('3 位成员 · 端到端加密')
    const text = w.text()
    for (const l of ['群聊信息', '群公告', '群成员']) expect(text).toContain(l)
    const ginfo = w.findAll('.nc-aside__row').find(r => r.text().includes('群聊信息'))!
    await ginfo.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/group/g1/info')
    w.unmount()
  })

  it('英文环境全部词条走 i18n', async () => {
    setLocale('en')
    const { w } = await mountAt('/chat/c1')
    expect(w.find('.nc-aside__head').text()).toBe('Chat info')
    expect(w.findAll('.nc-aside__act').map(a => a.text())).toEqual(['Voice', 'Video'])
    expect(w.text()).toContain('Conversation')
    w.unmount()
  })
})
