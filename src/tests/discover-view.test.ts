import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// #1044 微信式发现页：/circle 是干净的「发现」入口列表（圈子/视频号/遇见），不再把图标群+视频号 banner 堆进 feed。
describe('发现页（#1044）', () => {
  const d = readFileSync('src/views/DiscoverView.vue', 'utf8')
  it('发现页按 FigCraft NC-V2-001 五入口：圈子/视频号/扫一扫/搜一搜/遇见（词条化）', () => {
    for (const p of ["path: '/circle/feed'", "path: '/v'", "path: '/add-friend/scan'", "path: '/search'", "path: '/meet'"]) {
      expect(d).toContain(p)
    }
    expect(d).toContain("t('discover.friends')")
    expect(d).toContain("t('discover.scan')")
    expect(d).toContain("t('discover.search')")
    expect(d).toContain("t('discover.meet')")
    expect(d).toContain("t('nav.discover')")
    expect(d).toContain('discover__head')
  })
  it('圈子 feed 页去掉顶部图标群与视频号 banner，只留返回+标题+发布', () => {
    const c = readFileSync('src/views/CircleView.vue', 'utf8')
    expect(c).not.toContain('VEntryCard')
    expect(c).not.toContain('c-ventry')
    expect(c).toMatch(/c-feedtop__back[\s\S]{0,120}router\.push\('\/circle'\)/)
    const head = c.slice(c.indexOf('<header class="c-feedtop">'), c.indexOf('</header>', c.indexOf('<header class="c-feedtop">')))
    expect((head.match(/<button/g) || []).length).toBe(1) // #1093 页眉只留返回，功能移到页面内
  })
  it('#1045 封面头像边显示用户昵称（资料昵称，缺省为「我」）', () => {
    const c = readFileSync('src/views/CircleView.vue', 'utf8')
    expect(c).toContain('class="c-cover__name">{{ myName }}')
    expect(c).toContain('prof?.displayName || snap?.displayName')
    expect(c).toContain('.c-cover__name')
  })
  it('#1050 封面可更换：换封面按钮+文件选择+压缩存 IndexedDB+启动读回', () => {
    const c = readFileSync('src/views/CircleView.vue', 'utf8')
    expect(c).toContain('class="c-cover__change"')
    expect(c).toContain('function pickCover()')
    expect(c).toContain('function shrinkCover(file: File)')
    expect(c).toContain('await setKV(COVER_KEY, dataUrl)')
    expect(c).toContain('await getKV<string>(COVER_KEY)')
    expect(c).toContain('class="c-cover__img"')
  })
  it('#1055 扫一扫进发现、我里的遇见移除、通知/互助默认开', () => {
    expect(d).toContain("path: '/add-friend/scan'")
    const me = readFileSync('src/views/MeView.vue', 'utf8')
    expect(me).not.toContain('@click="openMeet"')
    const app = readFileSync('src/App.vue', 'utf8')
    expect(app).toContain('enableNotifyDefaults')
    expect(app).toContain('store.pushSubscribe()')
  })
  it('圈子发布/详情返回落在 /circle/feed（回圈子动态），视频号返回发现页', () => {
    expect(readFileSync('src/views/CirclePostView.vue', 'utf8')).toContain("router.push('/circle/feed')")
    expect(readFileSync('src/views/CircleDetailView.vue', 'utf8')).toContain("router.push('/circle/feed')")
    expect(readFileSync('src/views/VideoFeedView.vue', 'utf8')).toContain("router.push('/discover')")
  })
})
describe('PC 圈子真实数据（假动态清零）', () => {
  it('PCCircleView 不再混入 DEMO_POSTS / 示例点赞数，只展示真实本机与好友动态', () => {
    const c = readFileSync('src/views/PCCircleView.vue', 'utf8')
    expect(c).not.toContain('DEMO_POSTS')
    expect(c).not.toContain('demo:lizhou')
    expect(c).not.toContain('likeCount?: number')
    expect(c).toContain("from '../core/circle'")
    expect(c).toContain('loadCirclePosts()')
    expect(c).toContain('fetchCircleInteractions(core)')
    expect(c).toContain('return p.likes?.length || 0')
    expect(c).toContain('<NcEmptyState')
  })
})
describe('平板/PC 列表列发现页（#1073）', () => {
  it('AppListPane 的 circles 分支用 DiscoverView（headless，不重复标题）；旧 CircleView 不再进列表列', () => {
    const pane = readFileSync('src/layouts/AppListPane.vue', 'utf8')
    expect(pane).toContain("import DiscoverView from '../views/DiscoverView.vue'")
    expect(pane).toMatch(/<DiscoverView v-else-if="list === 'circles'" headless \/>/)
    expect(pane).not.toContain('CircleView')
    const d = readFileSync('src/views/DiscoverView.vue', 'utf8')
    expect(d).toContain('headless?: boolean')
    expect(d).toContain('v-if="!headless"')
  })
})
