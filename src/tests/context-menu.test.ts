// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { placeContextMenu } from '../core/context-menu'

const read = (p: string) => readFileSync(p, 'utf8')

describe('聊天消息菜单 · 定位与不越界', () => {
  const base = { width: 120, height: 220, viewportWidth: 1024, viewportHeight: 768, margin: 8 }

  it('点击点右下方空间充足时贴合点击点', () => {
    expect(placeContextMenu({ ...base, x: 300, y: 200 })).toEqual({ x: 300, y: 200 })
  })

  it('靠右边缘时翻到点击点左侧，右边缘对齐点击点', () => {
    const r = placeContextMenu({ ...base, x: 980, y: 200 })
    expect(r.x).toBe(980 - 120)
    expect(r.x + 120).toBeLessThanOrEqual(1024 - 8)
  })

  it('靠底部时翻到点击点上方，底边对齐点击点', () => {
    const r = placeContextMenu({ ...base, x: 300, y: 720 })
    expect(r.y).toBe(720 - 220)
    expect(r.y + 220).toBeLessThanOrEqual(768 - 8)
  })

  it('右下角同时翻转到左上', () => {
    expect(placeContextMenu({ ...base, x: 1000, y: 750 })).toEqual({ x: 880, y: 530 })
  })

  it('点击点贴近左上角时仍保留安全边距', () => {
    expect(placeContextMenu({ ...base, x: 0, y: 0 })).toEqual({ x: 8, y: 8 })
    expect(placeContextMenu({ ...base, x: -20, y: -30 })).toEqual({ x: 8, y: 8 })
  })

  it('菜单比视口还大时固定在安全边距处，不产生负坐标', () => {
    const r = placeContextMenu({ x: 300, y: 300, width: 900, height: 900, viewportWidth: 360, viewportHeight: 640, margin: 8 })
    expect(r).toEqual({ x: 8, y: 8 })
  })

  it('手机竖屏长按屏幕右下方不越界', () => {
    const r = placeContextMenu({ x: 350, y: 780, width: 110, height: 240, viewportWidth: 390, viewportHeight: 844, margin: 8 })
    expect(r.x).toBeGreaterThanOrEqual(8)
    expect(r.y).toBeGreaterThanOrEqual(8)
    expect(r.x + 110).toBeLessThanOrEqual(390 - 8)
    expect(r.y + 240).toBeLessThanOrEqual(844 - 8)
  })
})

describe('聊天消息菜单 · 接线契约', () => {
  const chat = read('src/views/ChatView.vue')
  it('菜单传送到 body 并按视口定位，不再用 transform 偏移', () => {
    expect(chat).toContain('<Teleport to="body">')
    expect(chat).toContain('placeContextMenu({')
    expect(chat).toContain('transMenuEl')
    expect(chat).toContain('@contextmenu="onContextMenu(m, $event)"')
    const theme = read('src/styles/theme.css')
    expect(theme).not.toContain('translate(-50%, -100%)')
    expect(theme).toContain('.nc-trans-menu {')
    expect(theme).toContain('max-height: calc(100vh - 16px)')
    expect(theme).toContain('overflow-y: auto; z-index: 81;')
  })

  it('菜单文案全部走三语言 i18n，不留硬编码中文', () => {
    for (const key of ['chat.menu.quote', 'chat.menu.forward', 'chat.menu.select', 'chat.menu.recall', 'chat.menu.delete', 'common.cancel']) {
      expect(chat).toContain(`t('${key}')`)
    }
    for (const hard of ['>引用<', '>转发<', '>多选<', '>撤回<', '>删除<', '>取消<']) {
      expect(chat).not.toContain(hard)
    }
  })

  it('定位使用真实可视视口，并在尺寸变化/滚动时关闭菜单', () => {
    expect(chat).toContain('function menuViewport()')
    expect(chat).toContain('window.visualViewport')
    expect(chat).toContain("window.addEventListener('resize', onMenuViewportChange)")
    expect(chat).toContain("window.addEventListener('scroll', onMenuViewportChange, true)")
    expect(chat).toContain("window.removeEventListener('resize', onMenuViewportChange)")
  })

  it('快速连续右键时旧定位任务不能回写覆盖新菜单', () => {
    expect(chat).toContain('let menuSeq = 0')
    expect(chat).toContain('const seq = ++menuSeq')
    expect(chat).toContain('if (seq !== menuSeq) return')
    expect(chat).toContain('function closeTransMenu() { menuSeq++; transMenu.value = null }')
  })
})

describe('会话长按菜单 · 接线契约', () => {
  const messages = read('src/views/MessagesView.vue')

  it('会话行同时支持右键与长按，菜单定位仍走 placeContextMenu', () => {
    for (const s of [
      '@contextmenu.prevent="onConvContextMenu(c.pubkey, $event)"',
      '@touchstart.passive="onConvTouchStart(c.pubkey, $event)"',
      '@touchmove.passive="onConvTouchMove"',
      '@touchend.passive="onConvTouchEnd"',
      'placeContextMenu({',
      'convMenuEl',
    ]) expect(messages, s).toContain(s)
  })

  it('菜单真实落本机：标为未读 / 置顶 / 删除会话', () => {
    for (const s of [
      'function markUnread(', 'store.unread[id] = Math.max(1',
      'function togglePin(', 'setConversationPref(id, { pinned: next })',
      'function confirmDeleteConv(', 'delMessagesByConv(id)', 'clearChatDraft(id)',
      'setConversationPref(id, { hidden: true }',
    ]) expect(messages, s).toContain(s)
  })

  it('删除有二次确认，避免误删本机聊天记录', () => {
    expect(messages).toContain('confirmDeleteId')
    expect(messages).toContain('role="dialog" aria-modal="true"')
    expect(messages).toContain('t(\'chatDetail.deleteTitle\')')
  })
})