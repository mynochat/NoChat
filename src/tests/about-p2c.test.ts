import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('P2-C 关于页用户侧收敛', () => {
  const s = read('src/views/AboutView.vue')

  it('用户侧只保留版本、官网、分享给好友', () => {
    expect(s).toContain("t('about.version')")
    expect(s).toContain('<span class="nc-cell__label">官网</span>')
    expect(s).toContain("t('about.share')")
    expect(s).not.toContain('copyRepo')
    expect(s).not.toContain('REPO_URL')
  })

  it('技术说明隐藏在不可见区块', () => {
    expect(s.match(/v-if="false"/g)?.length).toBe(1)
    const hidden = s.slice(s.indexOf('v-if="false"'))
    expect(hidden).toContain("t('about.e2ee')")
    expect(hidden).toContain("t('about.license')")
  })
})
