import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// V080-pc-01 根因回归：冷启动深链被 App.onMounted 的 route.path='/' 竞态覆盖，且 {path:'/install?mode=desktop'} 会吞 query。
describe('冷启动入口确定性（V080-pc-01）', () => {
  const app = readFileSync('src/App.vue', 'utf8')
  it('等待 router.isReady() 后再判定冷启动入口', () => {
    expect(app).toContain('await router.isReady()')
    expect(app.indexOf('await router.isReady()')).toBeLessThan(app.indexOf("} else if (!['/identity'"))
  })
  it('入口跳转用 router.resolve 拆分 path/query，保留 ?mode=desktop', () => {
    expect(app).toContain('function replaceEntry(target: string')
    expect(app).toContain('const r = router.resolve(target)')
    expect(app).toContain('query: { ...r.query, ...extraQuery }')
    expect(app).toContain('replaceEntry(resolveEntry(false')
  })
})
