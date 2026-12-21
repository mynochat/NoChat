import { describe, expect, it } from 'vitest'
import { makeShortQrUrl, extractNcFromScan } from '../core/spread'

describe('我的二维码 NC 号短码', () => {
  it('生成最短链接并可从 URL/裸号提取', () => {
    const url = makeShortQrUrl('https://mynochat.github.io/NoChat/', 'ab12-cd34')
    expect(url).toBe('https://mynochat.github.io/NoChat/?n=AB12CD34')
    expect(extractNcFromScan(url)).toBe('AB12CD34')
    expect(extractNcFromScan('ab12 cd34')).toBe('AB12CD34')
    expect(extractNcFromScan('https://mynochat.github.io/NoChat/?add=NCQ3:xx')).toBe('')
  })
  it('MyQrView 默认使用短码，旧 add 链接仍可兼容', () => {
    const v = require('node:fs').readFileSync('src/views/MyQrView.vue', 'utf8')
    expect(v).toContain('makeShortQrUrl')
    expect(v).toContain('makeShortQrUrl')
    const s = require('node:fs').readFileSync('src/core/spread.ts', 'utf8')
    expect(s).toContain('makeShortQrUrl')
    expect(s).toContain('/?n=')
    expect(s).toContain('decodeCardCompact3')
  })
})
