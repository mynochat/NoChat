import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { mapTilePrimary, mapTileFallback, openMapUrl, formatCoord } from '../core/location-map'

const read = (p: string) => readFileSync(p, 'utf8')

describe('聊天加号菜单收敛与真实地图定位（2026-12-21）', () => {
  it('聊天 + 保留相册/拍摄/音视频/位置/文件/扫一扫，移除六项无意义入口', () => {
    const s = read('src/views/ChatView.vue')
    const start = s.indexOf('<div v-show="toolPage === 0"')
    const end = s.indexOf('<div class="nc-compose__pager">', start)
    const tools = s.slice(start, end)
    expect(tools).toContain("t('chat.tools.location')")
    expect(tools).toContain("t('aria.scan')")
    expect(tools).toContain("t('aria.image')")
    for (const bad of ["t('me.myQr')", "t('video.feed.title')", "t('home.self')", "t('friend.add.title')", "t('common.search')", "t('home.tab.circle')"]) {
      expect(tools, bad).not.toContain(bad)
    }
  })

  it('群聊 + 也移除添加好友与搜索', () => {
    const s = read('src/views/GroupView.vue')
    const start = s.indexOf('<div v-show="toolPage === 0"')
    const end = s.indexOf('<div class="nc-compose__pager">', start)
    const tools = s.slice(start, end)
    expect(tools).not.toContain("t('friend.add.title')")
    expect(tools).not.toContain("t('common.search')")
    expect(tools).toContain("t('chat.tools.location')")
  })

  it('位置消息携带真实经纬度：地图瓦片/打开链接/坐标格式都可用', () => {
    const loc = { lat: 31.2304, lng: 121.4737, name: '中国 上海市 黄浦区' }
    expect(mapTilePrimary(loc)).toContain('z=15')
    expect(mapTilePrimary(loc)).toContain('x=')
    expect(mapTileFallback(loc)).toContain('tile.openstreetmap.org/15/')
    expect(openMapUrl(loc)).toContain('121.473700')
    expect(openMapUrl(loc)).toContain('31.230400')
    expect(formatCoord(loc)).toBe('31.23040, 121.47370')
  })

  it('聊天/群聊/平板/PC 都渲染位置卡片，发送定位不再是纯文本', () => {
    for (const f of ['src/views/ChatView.vue', 'src/views/GroupView.vue', 'src/views/TabletChatView.vue', 'src/views/PCMainView.vue']) {
      const s = read(f)
      expect(s, f).toContain('m.location')
      expect(s, f).toContain('mapTilePrimary')
    }
    for (const f of ['src/views/ChatView.vue', 'src/views/GroupView.vue']) {
      const s = read(f)
      expect(s, f).toContain('locateCurrentPlace()')
      expect(s, f).toContain('lat: place.lat')
      expect(s, f).toContain('lng: place.lng')
    }
  })
})
