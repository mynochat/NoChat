// @vitest-environment node
// 0.8.24 根因回归：桌面端旧版随机回环端口 → 每次重启都是新 origin（空库）。
// 测试固定端口列表 + 老数据迁移（只迁含身份的最新库、幂等、不覆盖新数据）。
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { LOOPBACK_PORTS, FIXED_LOOPBACK_PORT, originDirName, findLegacyOrigins } = require('../../desktop/origin-migrate.cjs')
import { readFileSync as readSrc } from 'node:fs'

let dir = ''
const idb = (name: string) => join(dir, 'IndexedDB', name)
function putOrigin(port: number, content: string, mtime?: number) {
  const d = idb(originDirName(port))
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, '000001.log'), content)
  if (mtime) { try { const { utimesSync } = require('node:fs'); utimesSync(join(d, '000001.log'), mtime, mtime) } catch { /* ignore */ } }
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nc-origin-')) })
afterEach(() => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } })

describe('桌面端固定回环端口（0.8.24 根因）', () => {
  it('固定端口列表存在且 main.cjs 不再 listen(0)', () => {
    expect(Array.isArray(LOOPBACK_PORTS)).toBe(true)
    expect(LOOPBACK_PORTS.length).toBeGreaterThanOrEqual(2)
    expect(FIXED_LOOPBACK_PORT).toBe(LOOPBACK_PORTS[0])
    const main = readSrc('desktop/main.cjs', 'utf8')
    expect(main).not.toContain('localServer.listen(0')
    expect(main).toContain('localServer.listen(port')
    expect(main).toContain('migrateLegacyOriginData')
    expect(main).toContain('distRoot()')
    expect(main).toContain('origin-migrate.cjs')
  })

  it('已登录的老用户升级后自动找回身份数据（把最近含 seedHex 的随机端口库迁到固定端口）', () => {
    putOrigin(50761, 'old seedHex identity', Date.now() / 1000 - 3600)
    putOrigin(57460, 'latest seedHex identity', Date.now() / 1000)
    putOrigin(55541, 'empty login page no marker', Date.now() / 1000 + 60)
    const found = findLegacyOrigins(dir)
    expect(found.length).toBe(2)
    expect(found[0].name).toBe(originDirName(57460))
    expect(found[0].port).toBe(57460)
    expect(found[1].name).toBe(originDirName(50761))
  })

  it('没有身份数据的老库不迁移；已存在固定端口库时不覆盖（幂等）', () => {
    putOrigin(55541, 'no identity here')
    expect(findLegacyOrigins(dir)).toEqual([])
    putOrigin(57460, 'seedHex a')
    const target = idb(originDirName(FIXED_LOOPBACK_PORT))
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, '000001.log'), 'existing')
    // findLegacyOrigins 排除固定端口本身，不会覆盖新库
    expect(findLegacyOrigins(dir).map((x: any) => x.port)).toEqual([57460])
    expect(readFileSync(join(target, '000001.log'), 'utf8')).toBe('existing')
  })

  it('桌面壳打包配置包含 origin-migrate.cjs', () => {
    const pkg = JSON.parse(readSrc('desktop/package.json', 'utf8'))
    expect(pkg.build.files).toContain('origin-migrate.cjs')
    expect(readSrc('src/bootstrap.ts', 'utf8')).toContain('applyPendingOriginMigration')
    expect(readSrc('src/core/origin-migration.ts', 'utf8')).toContain('migrate=export')
  })
})
