import { describe, it, expect, vi } from 'vitest'
import { inviteUrl, currentOrigin, installUrl, DEFAULT_ORIGIN, scannableBase, isInstallScan } from '../core/config'
import { createClaim } from '../core/handoff'
import { checkUpdate, VERSION } from '../core/update'

// 抗封核心：链接跟随当前站点，而不是写死某个中心。
// 主路径已从「配对链接（明文身份码进 URL）」改为「添加设备二维码（一次性 session，不含身份）」，
// 但「跟随当前镜像」的铁律不变：add-device 码也要指向正在用的那个地址。
describe('抗封分发 · 链接跟随当前镜像', () => {
  it('inviteUrl 指向传入的镜像 base，而不是硬编码 GitHub', () => {
    const u = inviteUrl('CARD', 'https://mirror.example/nc/')
    expect(u.startsWith('https://mirror.example/nc/#/invite?c=CARD')).toBe(true)
    expect(u).not.toContain('github')
  })

  it('添加设备码（createClaim）指向传入的镜像 base，含一次性 session 与临时 xPub', async () => {
    const claim = await createClaim('https://mirror.example/nc/')
    expect(claim.url).toContain('https://mirror.example/nc/#/add-device?s=')
    expect(claim.url).toContain('&x=')
    expect(claim.url).not.toContain('github')
  })

  it('currentOrigin 去掉 query/hash，保留到目录斜杠', () => {
    // Node 无 window → 回落到默认入口，保证不抛错
    expect(currentOrigin()).toBe(DEFAULT_ORIGIN)
  })

  it('fork 者域名下：邀请/添加设备/安装链接全部用 fork 自己的地址，不回退主站', async () => {
    // 模拟某用户打开 fork 的在线版：Alice.github.io/NoChat/
    vi.stubGlobal('window', {
      location: { href: 'https://alice.github.io/NoChat/#/messages' }
    })
    expect(currentOrigin()).toBe('https://alice.github.io/NoChat/')
    expect(inviteUrl('CARD').startsWith('https://alice.github.io/NoChat/#/invite')).toBe(true)
    const claim = await createClaim()
    expect(claim.url.startsWith('https://alice.github.io/NoChat/#/add-device')).toBe(true)
    expect(installUrl()).toBe('https://alice.github.io/NoChat/')
    // 铁证：任何链接都不含主站域名（跟随当前 alice 站点，不写死 mynochat 真源）
    expect(inviteUrl('CARD') + claim.url + installUrl()).not.toContain('mynochat')
    vi.unstubAllGlobals()
  })

  it('本地/局域网/IP 地址：二维码基址回退到公网可信入口（手机才扫得开）', async () => {
    for (const href of [
      'https://127.0.0.1:5173/#/welcome',
      'https://localhost:5173/#/welcome',
      'https://192.168.2.2:5173/#/welcome',
      'https://10.0.0.7:5173/#/welcome',
      'https://172.16.3.4:5173/#/welcome'
    ]) {
      vi.stubGlobal('window', { location: { href } })
      expect(scannableBase(), href).toBe(DEFAULT_ORIGIN)
      expect(installUrl(), href).toBe(DEFAULT_ORIGIN)
      const claim = await createClaim()
      expect(claim.url.startsWith(DEFAULT_ORIGIN.replace(/\/$/, '') + '/#/add-device?s='), href).toBe(true)
    }
    vi.unstubAllGlobals()
  })

  it('离线种子 file:// 下：安装链接回退到种子清单入口，邀请/添加设备仍用可点地址', async () => {
    vi.stubGlobal('window', {
      location: { href: 'file:///C:/NoChat/nochat-seed.html' }
    })
    expect(installUrl()).toBe(DEFAULT_ORIGIN) // file:// 不能扫码装，回退种子入口
    const claim = await createClaim()
    expect(claim.url.startsWith('file:///C:/NoChat/nochat-seed.html/#/add-device?s=')).toBe(true)
    vi.unstubAllGlobals()
  })
})

describe('抗封分发 · 升级自查多源且静默', () => {
  it('所有源都失败时返回 null，绝不影响使用', async () => {
    const fakeFetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fakeFetch)
    const info = await checkUpdate()
    expect(info).toBeNull()
    vi.unstubAllGlobals()
  })

  it('version.json 源可用时返回更新信息，标注来源', async () => {
    // 注入一个 https 的 window，让 version.json 源能走到（file:// 会跳过）
    vi.stubGlobal('window', {
      location: { protocol: 'https:', href: 'https://mirror.example/nc/' }
    })
    const fakeFetch = vi.fn()
      .mockResolvedValueOnce({ ok: false }) // 主真源 github-release 失败
      .mockResolvedValueOnce({ ok: false }) // 辅助源 github-release-legacy 失败
      .mockResolvedValueOnce({               // version.json 源成功
        ok: true,
        json: async () => ({ version: '9.9.9', url: 'https://mirror.example/nc' })
      })
    vi.stubGlobal('fetch', fakeFetch)
    const info = await checkUpdate()
    expect(info).not.toBeNull()
    expect(info!.latest).toBe('9.9.9')
    expect(info!.source).toBe('self-version-json')
    expect(info!.hasUpdate).toBe(true)
    expect(info!.current).toBe(VERSION)
    vi.unstubAllGlobals()
  })
})

// 老板 2026-12-10 判例：手机扫安装码必须先看「安装引导」，不能被残留旧身份带进刷脸/消息页。
// 安装二维码 = installUrl() + '?install=1'；只有显式 install=1 才强制，正常打开不受影响。
describe('扫码安装引导 · isInstallScan', () => {
  it('安装二维码地址命中强制引导', () => {
    expect(isInstallScan(installUrl() + '?install=1')).toBe(true)
  })
  it('hash 路由下的 install=1 也命中（?install=1 位于 # 之后）', () => {
    expect(isInstallScan('https://mynochat.github.io/NoChat/#/?install=1')).toBe(true)
    expect(isInstallScan('https://x.io/NoChat/#/welcome?install=1&x=2')).toBe(true)
  })
  it('正常打开应用（无 install=1）不命中', () => {
    expect(isInstallScan('https://mynochat.github.io/NoChat/')).toBe(false)
    expect(isInstallScan('https://mynochat.github.io/NoChat/#/messages')).toBe(false)
    expect(isInstallScan('https://x.io/NoChat/#/welcome?install=2')).toBe(false)
  })
})
