// 把当前版本的 Windows 安装包、blockmap 与 latest.yml 放到 dist/downloads/，
// 供 GitHub Pages 上的品牌页下载按钮和 electron-updater 自动更新源共同使用。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(here, '..')
const rootDir = path.resolve(desktopDir, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'))
const releaseDir = path.join(desktopDir, 'release')
const distDir = path.join(rootDir, 'dist')
const outDir = path.join(distDir, 'downloads')

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('缺少 dist/index.html：请先在仓库根目录执行 pnpm build')
  process.exit(1)
}
fs.mkdirSync(outDir, { recursive: true })

// 只保留当前版本的下载与更新清单，避免 gh-dist 工作树无限堆积旧安装包。
for (const name of fs.readdirSync(outDir)) {
  if (/^NoChat-.*-Setup-x64\.exe(\.blockmap)?$/i.test(name) || /^latest.*\.yml$/i.test(name)) {
    fs.rmSync(path.join(outDir, name), { force: true })
  }
}

const wanted = [
  `NoChat-${pkg.version}-Setup-x64.exe`,
  `NoChat-${pkg.version}-Setup-x64.exe.blockmap`,
  'latest.yml'
]
for (const name of wanted) {
  const src = path.join(releaseDir, name)
  if (!fs.existsSync(src)) {
    console.error('缺少构建产物：', src)
    process.exit(1)
  }
  const dest = path.join(outDir, name)
  fs.copyFileSync(src, dest)
  console.log('STAGED', name, fs.statSync(dest).size)
}
console.log('DONE ->', outDir)
