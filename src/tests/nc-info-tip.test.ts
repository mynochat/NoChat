// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import NcInfoTip from '../components/NcInfoTip.vue'

function factory() {
  return mount(NcInfoTip, {
    props: { title: '什么是 NC号', body: '对方在「我」页的号码，输入即可查找，类似手机号。' },
    global: { stubs: { teleport: true } },
    attachTo: document.body,
  })
}

describe('NcInfoTip 统一 ⓘ 详情组件（#950）', () => {
  it('默认只显示小 i 图标；点击打开 dialog，知道了关闭', async () => {
    const w = factory()
    expect(w.find('.nc-infotip__btn').exists()).toBe(true)
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    await w.find('.nc-infotip__btn').trigger('click')
    const dlg = w.find('[role="dialog"]')
    expect(dlg.exists()).toBe(true)
    expect(dlg.attributes('aria-modal')).toBe('true')
    expect(dlg.text()).toContain('什么是 NC号')
    expect(dlg.text()).toContain('对方在「我」页的号码')
    await w.find('.nc-infotip__ok').trigger('click')
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    w.unmount()
  })

  it('点遮罩或按 Esc 都能关闭', async () => {
    const w = factory()
    await w.find('.nc-infotip__btn').trigger('click')
    expect(w.find('[role="dialog"]').exists()).toBe(true)
    await w.find('[data-testid="nc-infotip-mask"]').trigger('click')
    expect(w.find('[role="dialog"]').exists()).toBe(false)

    await w.find('.nc-infotip__btn').trigger('click')
    expect(w.find('[role="dialog"]').exists()).toBe(true)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    w.unmount()
  })
})