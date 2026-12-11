// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

// 四个新视图的挂载测试（02 篇 §3.2 / 04 篇 §7.2–§7.5 / A-3）。
// 重点不是像素，而是**文案与出口**：说错话比画错更危险。
//   · 锁屏页必须说清"记录还在、没加密"，不能暗示"已加密"（S-7.2-2）；
//   · 退出确认必须写明"不删记录"，且取消能回去；
//   · 身份码显示页必须 60s 自动隐藏、离开即清；
//   · 清数据页必须卡住"抄码 + 打清除"两个条件，少一个都不许点。

const logout = vi.fn(async () => {})
const markUnlocked = vi.fn(async () => {})
const unlockByPhrase = vi.fn(async () => true)
const unlockFace = vi.fn(async () => true)
const revealPhrase = vi.fn(async () => 'apple banana cherry date elder fig grape honey iris jade kiwi lemon')
const clearData = vi.fn(async () => {})

const baseStore = {
  faceEnabled: false,
  faceAvailable: false,
  locked: true,
  cleared: false,
  logout, markUnlocked, unlockByPhrase, unlockFace, revealPhrase, clearData
}

vi.mock('../stores/app', () => ({ useAppStore: () => baseStore }))
vi.mock('../core/qr', () => ({ makeQr: async () => 'data:image/png;base64,AAA' }))

import LockView from '../views/LockView.vue'
import MyPhraseView from '../views/MyPhraseView.vue'
import MyPhraseShowView from '../views/MyPhraseShowView.vue'
import ClearDataView from '../views/ClearDataView.vue'

const stub = { template: '<div/>' }

// 视图文案已走 t()：测试固定中文，避免 jsdom 的 en-US 默认语言影响断言
beforeEach(() => { setLocale('zh-CN') })

function makeRouter(routes: any[]) {
  const router = createRouter({ history: createMemoryHistory(), routes })
  return router
}

/** 按真实路由的 name / meta 挂载（LockView 靠 meta.action 和 name 分辨三种形态）。 */
async function mountRoute(component: any, path: string, name: string, meta: Record<string, unknown> = {}) {
  const router = makeRouter([
    { path: '/', component: stub },
    { path: '/messages', component: stub },
    { path: '/me', component: stub },
    { path: '/me/phrase', component: stub },
    { path, name, component, meta }
  ])
  // 记录本身带 name/meta，按 path 推入即可，route.name 会取到记录里的 name
  router.push(path)
  await router.isReady()
  return mount(component, { global: { plugins: [router, i18n] } })
}
describe('锁屏页 · 说人话，不吓人，不撒谎', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('明说记录还在、锁屏不是加密（S-7.2-2）', async () => {
    const w = await mountRoute(LockView, '/lock', 'lock')
    const text = w.text()
    expect(text).toContain('记录保留在本机')
    expect(text).toContain('数据未加密')
    // 绝不能出现"已加密"这种误导
    expect(text).not.toContain('已加密')
    expect(text).not.toContain('聊天记录已删除')
  })

  it('身份码与扫码唤醒路都摆出来了（S-7.2-3）', async () => {
    const w = await mountRoute(LockView, '/lock', 'lock')
    const text = w.text()
    expect(text).toContain('身份码')
    expect(text).toContain('手机扫码唤醒')
    // 刷脸已下线：文案要明确说明本设备未启用人脸验证
    expect(text).toContain('未启用人脸验证')
  })

  it('词数不对时直接拦下，不调解锁接口', async () => {
    const w = await mountRoute(LockView, '/lock', 'lock')
    await w.find('textarea').setValue('只有 三个 词')
    await w.find('.nc-btn--secondary').trigger('click')
    await flushPromises()
    expect(unlockByPhrase).not.toHaveBeenCalled()
    expect(w.text()).toContain('请输入 12 个词')
  })

  it('输错码后输入框立刻清空（S-7.5-2）', async () => {
    unlockByPhrase.mockResolvedValueOnce(false)
    const w = await mountRoute(LockView, '/lock', 'lock')
    await w.find('textarea').setValue('apple banana cherry date elder fig grape honey iris jade kiwi lemon')
    await w.find('.nc-btn--secondary').trigger('click')
    await flushPromises()
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('')
  })

  it('退出确认页写明"保留不删除"，确认才真退出', async () => {
    const w = await mountRoute(LockView, '/logout', 'logout', { action: 'logout' })
    const text = w.text()
    expect(text).toContain('退出后本机聊天记录保留')
    expect(text).toContain('保留，不删除')
    expect(text).toContain('清除本机数据')
    await w.find('.nc-btn--primary').trigger('click')
    await flushPromises()
    expect(logout).toHaveBeenCalledWith('self')
  })

  it('扫码唤醒页展示一次性码与有效期说明', async () => {
    const w = await mountRoute(LockView, '/unlock', 'unlock')
    await flushPromises()
    expect(w.text()).toContain('唤醒')
    expect(w.find('.nc-qr--lock').exists()).toBe(true)
    expect(w.text()).toContain('有效')
    // 明确告诉用户码里没有身份码
    expect(w.text()).toContain('不含身份码')
  })
})

describe('身份码查看页 · 本机可直接看，不再死循环门禁', () => {
  beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear() })

  it('本机直接可查看，不再要求先输入身份码（老板反馈问题6/9）', async () => {
    const w = await mountRoute(MyPhraseView, '/me/phrase', 'me-phrase')
    expect(w.text()).toContain('身份码')
    // 旧版死循环门禁（看身份码却要先输身份码）已废除：不再有验证输入框
    expect(w.find('textarea').exists()).toBe(false)
    expect(w.text()).not.toContain('请输入 12 个词')
    // 进页面即给本次会话通行证，直达显示页
    await flushPromises()
    expect(sessionStorage.getItem('nochat_phrase_ok')).toBe('1')
  })

  it('点「查看」再次触发通行证，无需任何解锁接口', async () => {
    const w = await mountRoute(MyPhraseView, '/me/phrase', 'me-phrase')
    await w.find('.nc-btn--primary').trigger('click')
    await flushPromises()
    expect(unlockByPhrase).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('nochat_phrase_ok')).toBe('1')
  })
})

describe('身份码显示页 · 离开即清、60s 自隐', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
  })

  it('没有门禁标记就直接退回门禁页（URL 不是后门）', async () => {
    const router = makeRouter([
      { path: '/me/phrase/reveal', component: MyPhraseShowView },
      { path: '/me/phrase', component: stub }
    ])
    router.push('/me/phrase/reveal')
    await router.isReady()
    mount(MyPhraseShowView, { global: { plugins: [router, i18n] } })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/me/phrase')
    expect(revealPhrase).not.toHaveBeenCalled()
  })

  it('过了门禁才显示 12 个词，并提示 60s 后自动隐藏', async () => {
    sessionStorage.setItem('nochat_phrase_ok', '1')
    const router = makeRouter([
      { path: '/me/phrase/reveal', component: MyPhraseShowView },
      { path: '/me', component: stub }
    ])
    router.push('/me/phrase/reveal')
    await router.isReady()
    const w = mount(MyPhraseShowView, { global: { plugins: [router, i18n] } })
    await flushPromises()
    expect(w.findAll('.nc-phrase__word')).toHaveLength(12)
    expect(w.text()).toContain('apple')
    expect(w.text()).toContain('自动')
    // 离开页面后门禁标记要撤掉
    w.unmount()
    expect(sessionStorage.getItem('nochat_phrase_ok')).toBeNull()
  })
})

describe('清数据页 · 抄码 + 二次确认，缺一不可', () => {
  beforeEach(() => { vi.clearAllMocks() })

  async function toStep2() {
    const w = await mountRoute(ClearDataView, '/settings/clear-data', 'clear-data')
    await w.find('.nc-btn--primary').trigger('click')
    await flushPromises()
    return w
  }

  it('第一步不给删：先要用户看身份码', async () => {
    const w = await mountRoute(ClearDataView, '/settings/clear-data', 'clear-data')
    expect(w.text()).toContain('清除')
    expect(w.find('.nc-warning-box').exists()).toBe(true)
    // 第一步没有"确认清除"这类按钮
    expect(w.text()).not.toContain('清除本机全部数据')
    expect(clearData).not.toHaveBeenCalled()
  })

  it('抄到码以后，不勾选 + 不打"清除"仍然不许删', async () => {
    const w = await toStep2()
    expect(revealPhrase).toHaveBeenCalled()
    expect(w.findAll('.nc-phrase__word')).toHaveLength(12)
    const danger = w.find('.nc-btn--danger-solid')
    expect(danger.attributes('disabled')).toBeDefined()
    await danger.trigger('click')
    await flushPromises()
    expect(clearData).not.toHaveBeenCalled()
  })

  it('勾了但字打错，还是不许删', async () => {
    const w = await toStep2()
    await w.find('.nc-check--strong input').setValue(true)
    await w.find('.nc-input').setValue('清')
    await flushPromises()
    expect(w.find('.nc-btn--danger-solid').attributes('disabled')).toBeDefined()
  })

  it('勾了 + 打对字，才真清；并引导"只想退出"的人走另一条路', async () => {
    const w = await toStep2()
    await w.find('.nc-check--strong input').setValue(true)
    await w.find('.nc-input').setValue('清除')
    await flushPromises()
    const danger = w.find('.nc-btn--danger-solid')
    expect(danger.attributes('disabled')).toBeUndefined()
    await danger.trigger('click')
    await flushPromises()
    expect(clearData).toHaveBeenCalledOnce()
    // 页面上要明确指出「退出」不删数据
    expect(w.text()).toContain('可使用「退出」')
    expect(w.text()).toContain('不删除任何记录')
  })
})
