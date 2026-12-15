// 启动审计 9 项对比（DSH）：node docs/_audit_compare_startup.mjs <newDir> [baseDir]
// 默认 baseDir = docs/pwa-audit-baseline-0.8.0
import fs from 'node:fs'
import path from 'node:path'

const newDir = process.argv[2]
const baseDir = process.argv[3] || 'docs/pwa-audit-baseline-0.8.0'
if (!newDir) { console.error('usage: node docs/_audit_compare_startup.mjs <newDir> [baseDir]'); process.exit(2) }
const files = fs.readdirSync(baseDir).filter(f => f.endsWith('.json')).sort()
const kb = n => (n / 1024).toFixed(1)
const jsOf = j => (j.requests || []).filter(r => /\.js(\?|$)/.test(r.url))
const jsSum = j => jsOf(j).reduce((a, r) => a + (r.size || 0), 0)
const names = j => jsOf(j).map(r => (r.url.replace(/.*\/assets\//, '').replace(/-[A-Za-z0-9_-]{8,}\.js$/, '.js'))).sort()

console.log('| 项 | reqs(base→new) | JS transfer KB | 首屏可见 ms | FCP ms | errors | JS chunk 变化 |')
console.log('|---|---|---|---|---|---|---|')
for (const f of files) {
  const nb = path.join(newDir, f)
  const bb = path.join(baseDir, f)
  if (!fs.existsSync(nb)) { console.log(`| ${f} | MISSING | | | | | |`); continue }
  const b = JSON.parse(fs.readFileSync(bb, 'utf8'))
  const n = JSON.parse(fs.readFileSync(nb, 'utf8'))
  const bn = names(b), nn = names(n)
  const dropped = bn.filter(x => !nn.includes(x))
  const added = nn.filter(x => !bn.includes(x))
  const diff = [dropped.length ? '去掉 ' + dropped.join(',') : '', added.length ? '新增 ' + added.join(',') : ''].filter(Boolean).join('; ') || '同'
  console.log(`| ${f} | ${(b.requests || []).length}→${(n.requests || []).length} | ${kb(jsSum(b))}→${kb(jsSum(n))} | ${b.firstVisibleAt}→${n.firstVisibleAt} | ${b.perf.fcp}→${n.perf.fcp} | ${b.errors}→${n.errors} | ${diff} |`)
}
