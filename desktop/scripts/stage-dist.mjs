// 把更新清单 latest.yml 放到 dist/downloads/，供 GitHub Pages 上的桌面端自动更新源读取。
// 安装包本身只放 Gitee Release 高速镜像，不进入 GitHub Pages：避免 84MB 大文件拖慢发布，也避免推送失败。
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

// 只保留当前版本的更新清单，并清掉旧的大安装包文件。
for (const name of fs.readdirSync(outDir)) {
  if (/^NoChat-.*-Setup-x64\.exe(\.blockmap)?$/i.test(name) || /^latest.*\.yml$/i.test(name)) {
    fs.rmSync(path.join(outDir, name), { force: true })
  }
}

const src = path.join(releaseDir, 'latest.yml')
if (!fs.existsSync(src)) {
  console.error('缺少构建产物：', src)
  process.exit(1)
}
const latestPath = path.join(outDir, 'latest.yml')
fs.copyFileSync(src, latestPath)
console.log('STAGED latest.yml', fs.statSync(latestPath).size)

// 安装包地址改写为 Gitee 国内高速镜像；GitHub Pages 只保留这份轻量清单。
const mirrorBase = (process.env.NOCHAT_GITEE_MIRROR || 'https://gitee.com/dkj8/nochat-app/releases/download').replace(/\/+$/, '')
const fileName = `NoChat-${pkg.version}-Setup-x64.exe`
const fastUrl = `${mirrorBase}/v${pkg.version}/${fileName}`
let latest = fs.readFileSync(latestPath, 'utf8')
latest = latest.replace(/^(\s*- url: ).*$/m, `$1${fastUrl}`).replace(/^path: .*$/m, `path: ${fastUrl}`)
if (!latest.includes(fastUrl)) {
  console.error('latest.yml 未找到安装包 url 行，无法改写高速镜像地址')
  process.exit(1)
}
fs.writeFileSync(latestPath, latest, 'utf8')
console.log('REWRITE latest.yml ->', fastUrl)
console.log('DONE ->', outDir)
