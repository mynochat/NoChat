import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(p, 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (p.endsWith('.vue')) out.push(p.replace(/\\/g, '/'))
  }
  return out
}

const iconSource = read('src/components/NcIcon.vue')
const iconKeys = [...iconSource.matchAll(/^\s{2}'?([a-z0-9-]+)'?:\s*\[/gm)].map(m => m[1])

describe('图标系统完整性', () => {
  it('70 枚图标全部有路径且名称不重复', () => {
    expect(iconKeys.length).toBe(70)
    expect(new Set(iconKeys).size).toBe(iconKeys.length)
    for (const key of iconKeys) {
      const block = iconSource.match(new RegExp(`'?${key}'?:\\s*\\[([^\\]]*)\\]`))
      expect(block, `${key} 缺少定义`).toBeTruthy()
      expect(block![1].trim().length, `${key} 路径为空`).toBeGreaterThan(0)
    }
  })

  it('所有静态 NcIcon 引用都指向已定义图标', () => {
    const files = [...walk('src/views'), ...walk('src/layouts'), ...walk('src/components')]
    const missing: string[] = []
    for (const f of files) {
      const src = read(f)
      for (const m of src.matchAll(/<NcIcon[^>]*?(?<!:)name="([a-z0-9-]+)"/g)) {
        if (!iconKeys.includes(m[1])) missing.push(`${f}: ${m[1]}`)
      }
    }
    expect(missing, `未定义图标：${missing.join(', ')}`).toEqual([])
  })

  it('统一 24 网格 / 1.5 描边 / 圆角端点 / 无填充', () => {
    expect(iconSource).toContain('viewBox="0 0 24 24"')
    expect(iconSource).toContain('stroke="currentColor"')
    expect(iconSource).toContain('stroke-width="1.5"')
    expect(iconSource).toContain('stroke-linecap="round"')
    expect(iconSource).toContain('stroke-linejoin="round"')
    expect(iconSource).toContain('fill="none"')
    expect(iconSource).not.toMatch(/fill="(?!none")/)
  })
})

describe('单一滚动所有者', () => {
  const theme = read('src/styles/theme.css')

  it('根节点锁死滚动，只允许页面内容区滚动', () => {
    expect(theme).toMatch(/html,\s*body,\s*#app\s*\{[^}]*overflow:\s*hidden/)
    expect(theme).toMatch(/\.nc-page__body\s*\{[^}]*overscroll-behavior-y:\s*contain/)
  })

  it('嵌入我页的设置区不得再产生独立滚动容器', () => {
    const settings = read('src/views/SettingsView.vue')
    const branches = [...settings.matchAll(/props\.embedded\s*\?\s*'([^']*)'/g)].map(m => m[1])
    const embeddedBranch = branches.find(b => b.includes('s-body'))
    expect(embeddedBranch).toBeTruthy()
    expect(embeddedBranch).toContain('s-body--embedded')
    expect(embeddedBranch).not.toContain('nc-page__body')
    expect(embeddedBranch).not.toContain('nc-page__scroll')
    const rule = settings.match(/\.s-body--embedded\s*\{([^}]*)\}/)
    expect(rule).toBeTruthy()
    expect(rule![1]).not.toMatch(/overflow-y:\s*(auto|scroll)/)
  })
})
