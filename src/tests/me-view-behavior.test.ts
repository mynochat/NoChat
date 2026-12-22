// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { i18n, setLocale } from '../i18n'

const mocks = vi.hoisted(() => ({
  getProfile: vi.fn(async () => ({ displayName: '小王', avatar: '', bio: '' })),
  requestNotifyPermission: vi.fn(async () => true),
  checkUpdate: vi.fn(async () => null as any),
  getStatus: vi.fn(() => 'connected'),
  getStatusCounts: vi.fn(() => ({ online: 3, total: 3 })),
  setAutoTranslate: vi.fn(),
  setTargetLang: vi.fn(),
}))

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me',
    myNC: 'XIAOWANG7K3M',
    fontScale: 'normal',
    requestNotifyPermission: mocks.requestNotifyPermission,
  }),
}))
vi.mock('../core/db', () => ({ getProfile: mocks.getProfile }))
vi.mock('../core/device', () => ({ deviceType: () => 'phone' }))
vi.mock('../core/theme', () => ({ getThemePref: () => 'light' }))
vi.mock('../core/relay', () => ({
  relay: { getStatus: mocks.getStatus, getStatusCounts: mocks.getStatusCounts },
}))
vi.mock('../core/update', () => ({ checkUpdate: mocks.checkUpdate, VERSION: '0.8.21' }))
vi.mock('../core/translate', () => ({
  SUPPORTED_LANGUAGES: ['zh-CN', 'en'],
  CLOUD_CONSENT_KEY: 'nc-cloud-consent',
  cloudConsentPrompt: () => 'prompt',
}))
vi.mock('../composables/useTranslatePrefs', () => ({
  useTranslatePrefs: () => ({
    autoTranslate: { value: false },
    targetLang: { value: 'en' },
    setAutoTranslate: mocks.setAutoTranslate,
    setTargetLang: mocks.setTargetLang,
  }),
}))

import MeView from '../views/MeView.vue'

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/me', component: MeView },
      { path: '/:pathMatch(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/me')
  await router.isReady()
  const w = mount(MeView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLocale('zh-CN')
  mocks.getProfile.mockResolvedValue({ displayName: '小王', avatar: '', bio: '' })
  mocks.checkUpdate.mockResolvedValue(null)
})

describe('我页（FigCraft NC-029）行为', () => {
  it('资料卡显示昵称与 NC号 · XXXX；不带二维码按钮（移入身份资料行）', async () => {
    const { w } = await mountPage()
    expect(w.find('.nc-header__title').text()).toBe('我')
    expect(w.find('.nc-me__name').text()).toBe('小王')
    expect(w.find('.nc-me__id').text()).toBe('NC号 · XIAOWANG7K3M')
    expect(w.find('.nc-profile-hero__qr').exists()).toBe(false)
    expect(w.findAll('.nc-section-label').map(x => x.text())).toEqual(['身份资料', '设置工具', '更多设置', '关于'])
    w.unmount()
  })

  it('身份资料：编辑资料 / 我的NC号 / 我的二维码 三项可点，且不再重复暴露身份码', async () => {
    const { w, router } = await mountPage()
    const labels = w.findAll('.nc-cell__label').map(x => x.text())
    expect(labels).toContain('编辑资料')
    expect(labels).toContain('我的 NC号')
    expect(labels).toContain('我的二维码')
    expect(labels).not.toContain('我的身份码')

    const clickByLabel = async (text: string) => {
      const cell = w.findAll('.nc-cell').find(c => c.find('.nc-cell__label').exists() && c.find('.nc-cell__label').text() === text)
      expect(cell, text).toBeTruthy()
      await cell!.trigger('click')
      await flushPromises()
    }
    await clickByLabel('编辑资料')
    expect(router.currentRoute.value.path).toBe('/profile/edit')
    await router.push('/me'); await flushPromises()
    await clickByLabel('我的 NC号')
    expect(router.currentRoute.value.path).toBe('/settings/nc')
    await router.push('/me'); await flushPromises()
    await clickByLabel('我的二维码')
    expect(router.currentRoute.value.path).toBe('/me/qr')
    w.unmount()
  })

  it('设置工具 + 更多设置：外观/语言/转话站状态与各设置入口真实跳转', async () => {
    const { w, router } = await mountPage()
    const labels = w.findAll('.nc-cell__label').map(x => x.text())
    for (const l of ['开启消息提醒', '扫一扫', '外观', '语言', '转话站设置', '字体大小', '消息翻译', '翻译目标语言', '账号与安全', '隐私', '我的设备', '清除聊天记录']) {
      expect(labels, l).toContain(l)
    }
    const valueOf = (label: string) => {
      const cell = w.findAll('.nc-cell').find(c => c.find('.nc-cell__label').exists() && c.find('.nc-cell__label').text() === label)
      return cell?.find('.nc-cell__value').text() || ''
    }
    expect(valueOf('外观')).toBe('浅色')
    expect(valueOf('语言')).toBe('简体中文')
    expect(valueOf('转话站设置')).toContain('已连通')
    expect(valueOf('字体大小')).toBe('标准')

    const go = async (label: string) => {
      const cell = w.findAll('.nc-cell').find(c => c.find('.nc-cell__label').exists() && c.find('.nc-cell__label').text() === label)
      await cell!.trigger('click')
      await flushPromises()
      return router.currentRoute.value.path
    }
    expect(await go('扫一扫')).toBe('/add-friend/scan'); await router.push('/me'); await flushPromises()
    expect(await go('外观')).toBe('/settings/appearance'); await router.push('/me'); await flushPromises()
    expect(await go('语言')).toBe('/settings/language'); await router.push('/me'); await flushPromises()
    expect(await go('转话站设置')).toBe('/settings/network'); await router.push('/me'); await flushPromises()
    expect(await go('字体大小')).toBe('/settings/font'); await router.push('/me'); await flushPromises()
    expect(await go('账号与安全')).toBe('/account/security'); await router.push('/me'); await flushPromises()
    expect(await go('隐私')).toBe('/privacy'); await router.push('/me'); await flushPromises()
    expect(await go('我的设备')).toBe('/devices'); await router.push('/me'); await flushPromises()
    expect(await go('清除聊天记录')).toBe('/settings/clear-data')
    w.unmount()
  })

  it('关于：关于 NoChat 显示版本并跳 /about；检查更新调用真实 checkUpdate 并提示结果', async () => {
    mocks.checkUpdate.mockResolvedValue({ hasUpdate: true, latest: '0.9.0', current: '0.8.21', url: '', source: 'tk' })
    const { w, router } = await mountPage()
    const about = w.findAll('.nc-cell').find(c => c.find('.nc-cell__label').text() === '关于 NoChat')
    expect(about!.find('.nc-cell__value').text()).toBe('v0.8.21')
    await about!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/about')

    await router.push('/me'); await flushPromises()
    const check = w.findAll('.nc-cell').find(c => c.find('.nc-cell__label').text() === '检查更新')
    await check!.trigger('click')
    await flushPromises()
    expect(mocks.checkUpdate).toHaveBeenCalled()
    expect(w.find('.nc-toast').text()).toBe('有新版本 v0.9.0')
    w.unmount()
  })
})
