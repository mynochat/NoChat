import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

// 0.6.10 线上跨端 E2E 抓到的 P0：PC/平板 出登录码时本机还没有身份，
// store.init() 只在「有身份」时才 configureRelay()、startListening() 也没跑过，
// 于是 relay 从未连接 → 手机批准发出的交接载荷没人订阅，PC 永远停在「等批准」。
// 这里读源码钉住两件事：① 出码前必须先 store.configureRelay()；② 版本号不许写死。
const src = readFileSync(new URL('../views/AddDeviceView.vue', import.meta.url), 'utf8')

describe('登录码（新设备出码）必须先连上中继', () => {
  it('beginClaim 在 waitForHandoffOffer 之前调用 store.configureRelay()', () => {
    const start = src.indexOf('async function beginClaim')
    const end = src.indexOf('function onOffer', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = src.slice(start, end)
    const cfg = body.indexOf('store.configureRelay()')
    const wait = body.indexOf('waitForHandoffOffer(')
    expect(cfg).toBeGreaterThan(-1)
    expect(wait).toBeGreaterThan(-1)
    expect(cfg).toBeLessThan(wait)
  })

  it('登录确认页精简（#946/#947）：不挂版本页脚/不写死 v0.4.0；版本号仍在关于页动态显示', () => {
    expect(src).not.toMatch(/v0\.4\.0/)
    expect(src).not.toMatch(/nc-dev-foot/)
    expect(src).not.toMatch(/import \{ VERSION \}/)
    const about = readFileSync(new URL('../views/AboutView.vue', import.meta.url), 'utf8')
    expect(about).toMatch(/\{\{\s*VERSION\s*\}\}/)
  })
})
