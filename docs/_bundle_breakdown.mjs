// bootstrap 构成分析（DSH）：vite.build(write:false) → 读 Rollup output chunk.modules 的 renderedLength
// 用法：node docs/_bundle_breakdown.mjs
import { build } from 'vite'
import zlib from 'node:zlib'

const res = await build({ logLevel: 'warn', build: { write: false, minify: true } })
const out = Array.isArray(res) ? res.flatMap(r => r.output || []) : (res.output || [])
const chunks = out.filter(o => o.type === 'chunk')
const boot = chunks.filter(c => /bootstrap/.test(c.fileName)).sort((a, b) => b.code.length - a.code.length)[0]
if (!boot) { console.error('no bootstrap chunk; have:', chunks.map(c => c.fileName).join(',')); process.exit(1) }
console.log('chunk', boot.fileName, 'bytes', boot.code.length, 'modules', Object.keys(boot.modules).length)
const rows = Object.entries(boot.modules).map(([id, m]) => {
  const code = m.code || ''
  return { id, n: m.renderedLength || code.length, gz: code ? zlib.gzipSync(code, { level: 9 }).length : 0 }
}).sort((a, b) => b.n - a.n)
const rel = id => id.replace(/^.*?(src|node_modules)[\\/]/, '$1/').replace(/\\/g, '/')
console.log('--- top 25 by renderedLength（raw / gz 各自模块）---')
for (const r of rows.slice(0, 25)) console.log(String(r.n).padStart(8), (r.n / 1024).toFixed(1).padStart(7) + 'KB', (r.gz / 1024).toFixed(1).padStart(6) + 'KBgz', rel(r.id))
console.log('--- 聚合：按前缀分组（raw / gz）---')
const aggs = [
  ['i18n/locales', r => /\/i18n\/locales\//.test(r)],
  ['vue runtime/reactivity/router', r => /@vue\/|vue-router/.test(r)],
  ['nacl', r => /nacl/i.test(r)],
  ['src/core', r => /^src\/core\//.test(r)],
  ['src/views', r => /^src\/views\//.test(r)],
  ['src/layouts', r => /^src\/layouts\//.test(r)],
  ['other node_modules', r => !/^src\//.test(r)],
  ['other src', r => /^src\//.test(r)]
]
for (const [name, f] of aggs) {
  const sel = rows.filter(r => f(rel(r.id)))
  console.log(String(sel.reduce((a, r) => a + r.n, 0)).padStart(8), (sel.reduce((a, r) => a + r.gz, 0) / 1024).toFixed(1).padStart(6) + 'KBgz', String(sel.length).padStart(3) + 'mod', name)
}
// 语言包逐个
console.log('--- locales 逐个 ---')
for (const r of rows.filter(r => /\/i18n\/locales\//.test(rel(r.id)))) console.log(String(r.n).padStart(8), (r.gz / 1024).toFixed(1).padStart(6) + 'KBgz', rel(r.id))
console.log('--- 合计 ---')
console.log('modules raw sum', rows.reduce((a, r) => a + r.n, 0), 'module-gz sum', (rows.reduce((a, r) => a + r.gz, 0) / 1024).toFixed(1) + 'KB', 'chunk bytes', boot.code.length, 'chunk gz', (zlib.gzipSync(boot.code, { level: 9 }).length / 1024).toFixed(1) + 'KB')
