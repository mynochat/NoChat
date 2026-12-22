// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

const mocks = vi.hoisted(() => ({
  getGroupRoles: vi.fn(async () => ({ owner: 'me', admins: [], isOwner: true, isAdmin: false, rev: 1, myRoleLabel: '群主' })),
  getConversationPref: vi.fn(async () => ({ muted: false, pinned: false })),
  setConversationPref: vi.fn(async () => {}),
  send: vi.fn(async () => ({})),
  invite: vi.fn(async () => {}),
  leaveGroup: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
  loadMessages: vi.fn(async () => {}),
}))

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me',
    groupList: [{ id: 'g1', name: '周末徒步群', members: [{ pubkey: 'me' }, { pubkey: 'b' }, { pubkey: 'u' }], key: 'k', keyVersion: 1, createdAt: 1 }],
    contactList: [{ pubkey: 'c1', remark: '', profile: { displayName: '新朋友' } }],
    messages: [],
    refresh: mocks.refresh,
    loadMessages: mocks.loadMessages,
    send: mocks.send,
    invite: mocks.invite,
    leaveGroup: mocks.leaveGroup,
    kick: vi.fn(async () => true),
    rotateGroupKey: vi.fn(async () => true),
    setGroupAnnouncement: vi.fn(async () => {}),
    renameGroup: vi.fn(async () => {}),
  })
}))
vi.mock('../core/group', () => ({
  getGroupRoles: mocks.getGroupRoles,
  requestGroupJoin: vi.fn(async () => ({ status: 'sent', published: true }))
}))
vi.mock('../core/conversation-prefs', () => ({
  getConversationPref: mocks.getConversationPref,
  setConversationPref: mocks.setConversationPref
}))

import GroupView from '../views/GroupView.vue'

async function mountGroup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/group/:gid', component: GroupView },
      { path: '/group/:gid/members', component: { template: '<div/>' } },
      { path: '/group/:gid/notice', component: { template: '<div/>' } },
      { path: '/group/:gid/nickname', component: { template: '<div/>' } },
      { path: '/group/:gid/qr', component: { template: '<div/>' } },
      { path: '/messages', component: { template: '<div/>' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } }
    ]
  })
  await router.push('/group/g1')
  await router.isReady()
  const w = mount(GroupView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  mocks.getConversationPref.mockResolvedValue({ muted: false, pinned: false })
})

describe('群聊主态功能行为', () => {
  it('显示群名、人数与端到端加密副标题', async () => {
    const { w } = await mountGroup()
    expect(w.find('.g-head__name').text()).toBe('周末徒步群')
    expect(w.find('.g-head__sub').text()).toBe('3 位成员 · 端到端加密')
    expect(w.find('textarea').attributes('placeholder')).toBe('输入消息…')
    w.unmount()
  })

  it('三点打开八宫格群聊设置，并真实切换免打扰/置顶持久化', async () => {
    const { w } = await mountGroup()
    await w.find('.nc-header__actions button').trigger('click')
    expect(w.find('.g-sheet').exists()).toBe(true)
    expect(w.findAll('.g-sheet__item')).toHaveLength(8)

    const items = w.findAll('.g-sheet__item')
    const mute = items.find(x => x.text().includes('消息免打扰'))
    const pin = items.find(x => x.text().includes('置顶聊天'))
    expect(mute).toBeTruthy()
    expect(pin).toBeTruthy()
    await mute!.trigger('click')
    await flushPromises()
    expect(mocks.setConversationPref).toHaveBeenCalledWith('g1', { muted: true })
    await pin!.trigger('click')
    await flushPromises()
    expect(mocks.setConversationPref).toHaveBeenCalledWith('g1', { pinned: true })
    w.unmount()
  })

  it('群成员入口真实跳转；邀请入口确认真实调用 invite', async () => {
    const { w, router } = await mountGroup()
    await w.find('.nc-header__actions button').trigger('click')
    const members = w.findAll('.g-sheet__item').find(x => x.text().includes('群成员'))
    await members!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/group/g1/members')

    const second = await mountGroup()
    await second.w.find('.nc-header__actions button').trigger('click')
    const inviteBtn = second.w.findAll('.g-sheet__item').find(x => x.text().includes('邀请'))
    await inviteBtn!.trigger('click')
    await flushPromises()
    expect(second.w.find('.nc-sheet').exists()).toBe(true)
    const contact = second.w.findAll('button').find(b => b.text().includes('新朋友'))
    expect(contact).toBeTruthy()
    await contact!.trigger('click')
    await flushPromises()
    expect(mocks.invite).toHaveBeenCalledWith('g1', 'c1')
    second.w.unmount()
    w.unmount()
  })

  it('退群先二次确认，确认后调用 leaveGroup 并返回消息页', async () => {
    const { w, router } = await mountGroup()
    await w.find('.nc-header__actions button').trigger('click')
    const leaveBtn = w.findAll('.g-sheet__item').find(x => x.text().includes('退群') || x.text().includes('退出'))
    await leaveBtn!.trigger('click')
    await flushPromises()
    expect(w.find('.nc-modal').exists()).toBe(true)
    const confirm = w.findAll('.nc-modal button').find(b => b.text() === '确认')
    expect(confirm).toBeTruthy()
    await confirm!.trigger('click')
    await flushPromises()
    expect(mocks.leaveGroup).toHaveBeenCalledWith('g1')
    expect(router.currentRoute.value.path).toBe('/messages')
    w.unmount()
  })

  it('输入文字点发送真实调用 store.send', async () => {
    const { w } = await mountGroup()
    const ta = w.find('textarea')
    await ta.setValue('你好')
    const send = w.find('.nc-compose__send')
    expect(send.exists()).toBe(true)
    await send.trigger('click')
    await flushPromises()
    expect(mocks.send).toHaveBeenCalledWith('g1', { type: 'text', text: '你好' })
    expect((ta.element as HTMLTextAreaElement).value).toBe('')
    w.unmount()
  })
})


