import { describe, it, expect } from 'vitest'
import { readFileSync, statSync, existsSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('Logo 全站矢量守卫（2026-12-15 老板反馈「logo 加载极慢」）', () => {
  it('设计稿矢量 nc-logo-vector.svg 存在且为真正的 SVG（不是内嵌位图）', () => {
    expect(existsSync('public/nc-logo-vector.svg')).toBe(true)
    const svg = read('public/nc-logo-vector.svg')
    expect(svg).toMatch(/^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    expect(svg).not.toMatch(/data:image\/png|<image\b|base64/)
    expect(statSync('public/nc-logo-vector.svg').size).toBeLessThan(64 * 1024)
  })

  it('主站 index.html：favicon 与 preload 都是 SVG，不用位图当页面 logo', () => {
    const html = read('index.html')
    expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\.\/nc-logo-vector\.svg"/)
    expect(html).toMatch(/<link rel="preload" as="image" type="image\/svg\+xml" href="\.\/nc-logo-vector\.svg"/)
    // apple-touch-icon 仍保留 PNG（iOS 加主屏强制要求位图），但不得用作 <link rel="icon">
    expect(html).not.toMatch(/rel="icon"[^>]*\.png/)
    // 首屏 logo 已内联，启动壳不再额外请求 SVG
    expect(html).not.toMatch(/<img src="\.\/nc-logo-vector\.svg"/)
  })

  it('所有页面 logo 组件都走 SVG（__NC_LOGO__ 兜底 nc-logo-vector.svg，没有 PNG logo）', () => {
    const files = [
      'src/App.vue',
      'src/layouts/PcShell.vue',
      'src/layouts/TabletShell.vue',
      'src/views/IdentityView.vue',
      'src/views/InstallView.vue',
      'src/views/CircleView.vue',
      'src/views/PCCircleView.vue',
      'src/views/PCContactsView.vue',
      'src/views/PCMainView.vue',
      'src/views/PCSettingsView.vue',
    ]
    for (const f of files) {
      const src = read(f)
      expect(src, f).toMatch(/__NC_LOGO__/)
      expect(src, f).toMatch(/nc-logo-vector\.svg/)
      expect(src, f).not.toMatch(/logoSrc[^\n]*\.png/)
    }
    expect(read('src/core/update.ts')).not.toMatch(/__NC_LOGO__[^\n]*\.png/)
  })

  it('离线种子构建脚本：内联设计稿 SVG（一份），不再内联 nc-round-v5.png', () => {
    const b = read('scripts/build-seed.mjs')
    expect(b).toMatch(/nc-logo-vector\.svg/)
    expect(b).toMatch(/data:image\/svg\+xml;base64/)
    // 注释里会提到旧的 PNG 文件名；这里只断言代码不再读取/内联它
    expect(b).not.toMatch(/join\(seedDir, 'nc-round-v5\.png'\)/)
    expect(b).not.toMatch(/window\.__NC_LOGO__="data:image\/png/)
    expect(read('vite.config.seed.ts')).toMatch(/nc-logo-vector\.svg/)
    expect(read('vite.config.seed.ts')).not.toMatch(/nc-round-v5\.png/)
  })

  it('已生成的 public/nochat-seed.html：logo 为 SVG data URI、无 PNG base64 残留、体积已瘦身', () => {
    const seed = read('public/nochat-seed.html')
    expect(seed).toMatch(/window\.__NC_LOGO__="data:image\/svg\+xml;base64,/)
    // 只内联 1 份矢量 logo（favicon / manifest 运行时复用同一份）
    expect((seed.match(/window\.__NC_LOGO__="data:image\/svg\+xml;base64,/g) || []).length).toBe(1)
    expect(seed).not.toMatch(/data:image\/png;base64/)
    expect(seed).not.toMatch(/window\.__NC_LOGO__="data:image\/png/)
    // 旧种子 2.76MB（含约 690KB 的 PNG logo 数据）；0.8.0 补齐 10 语言 key 后种子约 2.8MB，仍无 PNG logo 且矢量只留 1 份
    expect(statSync('public/nochat-seed.html').size).toBeLessThan(3 * 1024 * 1024)
  })

  it('通知图标/角标改用 192 PNG（47KB），不再拉 512 大图', () => {
    for (const f of ['src/stores/app.ts', 'src/sw.ts']) {
      const src = read(f)
      expect(src, f).not.toMatch(/icon: '\.\/nc-round-v5\.png'/)
      expect(src, f).not.toMatch(/badge: '\.\/nc-(?:round-v5|maskable-v5)\.png'/)
      expect(src, f).toMatch(/icon: '\.\/nc-round-192\.png'/)
      expect(src, f).toMatch(/badge: '\.\/nc-round-192\.png'/)
    }
  })


  it('iOS 加主屏只声明一张极小 180 PNG 并预缓存；512/maskable 也压缩到 32KB 内且不预缓存', () => {
    const c = read('vite.config.ts')
    const html = read('index.html')
    expect(c).toContain("includeAssets: ['nc-logo-vector.svg']")
    expect(c).toContain("globIgnores: ['**/nochat-seed.html', '**/nc-round-v5.png', '**/nc-maskable-v5.png']")
    // 5KB 级 180 图标：即使 20KB/s 的慢网也在 1 秒内可加载
    expect(statSync('public/nc-touch-180.png').size).toBeLessThan(8 * 1024)
    expect(html).toContain('rel="preload" as="image" type="image/png" href="./nc-touch-180.png"')
    // 只保留一个 180×180 apple-touch-icon，禁止再声明 192/512 让 Safari 抓大图
    expect((html.match(/rel="apple-touch-icon"/g) || []).length).toBe(1)
    expect(html).toMatch(/<link rel="apple-touch-icon" sizes="180x180" href="\.\/nc-touch-180\.png"/)
    expect(html).not.toMatch(/rel="apple-touch-icon"[^>]*sizes="(?:192x192|512x512)"/)
    expect(html).not.toMatch(/apple-touch-icon-precomposed/)
    // manifest 的 512 图标也已压小，避免 iOS/安卓安装时拉旧的大图
    expect(statSync('public/nc-round-v5.png').size).toBeLessThan(32 * 1024)
    expect(statSync('public/nc-maskable-v5.png').size).toBeLessThan(32 * 1024)
  })
})

