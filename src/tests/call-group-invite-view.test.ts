// @vitest-environment jsdom
// CALL-28：群来电入口消费 onGroupInvite / getPendingGroupInvite，点「加入群通话」才入会。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

const h = vi.hoisted(() => ({
  callback: null as ((invite: any) => void) | null,
  listener: null as (() => void) | null,
  pending: null as any,
  clear: vi.fn()
}))

vi.mock('../core/call-group', () => ({
  onGroupInvite: vi.fn((cb: (invite: any) => void) => {
    h.callback = cb
    return () => { if (h.callback === cb) h.callback = null }
  }),
  onGroupInvites: vi.fn((cb: () => void) => {
    h.listener = cb
    return () => { if (h.listener === cb) h.listener = null }
  }),
  getPendingGroupInvite: vi.fn(() => h.pending),
  getPendingGroupInvites: vi.fn(() => (h.pending ? [h.pending] : [])),
  findGroupInvite: vi.fn(() => h.pending),
  clearPendingGroupInvite: vi.fn((invite?: any) => { h.pending = null; h.clear(invite) }),
  declineGroupInvite: vi.fn(async (invite?: any) => { h.pending = null; h.clear(invite); return true })
}))
vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    groupList: [{ id: 'group-1', name: '周末小队' }],
    contactList: [{ pubkey: 'a'.repeat(64), remark: '张三', profile: {} }]
  })
}))

import CallGroupInvite from '../components/CallGroupInvite.vue'

const INVITE = {
  groupId: 'group-1',
  sid: 'g-group-1',
  fromPub: 'a'.repeat(64),
  fromXPub: 'x'.repeat(64),
  video: false,
  name: '张三'
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/messages', component: { template: '<div />' } },
      { path: '/call/:convId', component: { template: '<div />' } }
    ]
  })
}

describe('群来电入口', () => {
  beforeEach(() => {
    h.callback = null
    h.pending = null
    h.clear.mockClear()
  })

  it('启动时读取 pending invite，显示「加入群通话」并跳转', async () => {
    h.pending = { ...INVITE }
    const router = makeRouter()
    await router.push('/messages')
    await router.isReady()
    const wrapper = mount(CallGroupInvite, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('张三 邀请你加入群通话')
    expect(wrapper.text()).toContain('周末小队')
    const join = wrapper.findAll('button').find(b => b.text() === '加入群通话')
    expect(join).toBeTruthy()

    await join!.trigger('click')
    await flushPromises()
    expect(h.clear).toHaveBeenCalled()
    expect(router.currentRoute.value.path).toBe('/call/group-1')
  })

  it('运行中收到 onGroupInvite 事件也会显示入口；点「稍后」清除待处理', async () => {
    const router = makeRouter()
    await router.push('/messages')
    await router.isReady()
    const wrapper = mount(CallGroupInvite, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('加入群通话')

    h.callback!({ ...INVITE, video: true })
    await flushPromises()
    expect(wrapper.text()).toContain('加入群通话')
    expect(wrapper.text()).toContain('视频通话')

    const dismiss = wrapper.findAll('button').find(b => b.text() === '稍后')
    await dismiss!.trigger('click')
    expect(h.clear).toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('加入群通话')
  })
})
