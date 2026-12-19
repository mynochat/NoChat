// 把当前版本的 Windows 安装包、blockmap 与 latest.yml 放到 dist/downloads/，
// 供 GitHub Pages 品牌页备用下载和 electron-updater 自动更新源使用；
// latest.yml 里的安装包地址改写为 Gitee 国内高速镜像（绝对 URL），自动更新也从高速镜像下载。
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
// latest.yml 本身留在 GitHub Pages（小文件、读取快），但安装包地址指向 Gitee Release 高速下载。
const mirrorBase = (process.env.NOCHAT_GITEE_MIRROR || 'https://gitee.com/dkj8/nochat-app/releases/download').replace(/\/+$/, '')
const fileName = `NoChat-${pkg.version}-Setup-x64.exe`
const fastUrl = `${mirrorBase}/v${pkg.version}/${fileName}`
const latestPath = path.join(outDir, 'latest.yml')
let latest = fs.readFileSync(latestPath, 'utf8')
latest = latest.replace(/^(\s*- url: ).*$/m, `$1${fastUrl}`).replace(/^path: .*$/m, `path: ${fastUrl}`)
if (!latest.includes(fastUrl)) {
  console.error('latest.yml 未找到安装包 url 行，无法改写高速镜像地址')
  process.exit(1)
}
fs.writeFileSync(latestPath, latest, 'utf8')
console.log('REWRITE latest.yml ->', fastUrl)
console.log('DONE ->', outDir)
