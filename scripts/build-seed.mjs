// 离线种子打包：把 dist-seed 里的 JS/CSS/icon 全内联进一个自包含 HTML。
// 产物 nochat-seed.html 可以用微信/AirDrop/蓝牙/NFC/USB 人传人，对方双击即开。
// 关键：file:// 下 SW 无法注册，所以移除 SW 脚本；manifest 用 data URI 内联。
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const seedDir = resolve('dist-seed')
const outFile = resolve('nochat-seed.html')

let html = readFileSync(join(seedDir, 'index.html'), 'utf8')

// 精确找 seed.js / seed.css（不要用 find('.js')——会误命中 sw.js/workbox）
const jsPath = join(seedDir, 'seed.js')
const cssPath = join(seedDir, 'seed.css')
if (!existsSync(jsPath)) throw new Error('dist-seed 里没有 seed.js，先运行 vite build -c vite.config.seed.ts')

let js = readFileSync(jsPath, 'utf8')
const css = existsSync(cssPath) ? readFileSync(cssPath, 'utf8') : ''

// 种子是单个经典脚本（file:// 下 module 会被 CORS 拦截），
// 把 Vite 产物里的 ESM 专属语法降级为可在普通脚本运行的形式。
// import.meta.url 出现在 vite 的 modulepreload polyfill 与资源定位里，
// 种子不加载任何外部 chunk，直接换成当前文档地址即可。
js = js.replace(/import\.meta\.url/g, 'document.baseURI')
js = js.replace(/import\.meta\.env\.BASE_URL/g, "'./'")
js = js.replace(/import\.meta\.env\.[A-Z_]+/g, 'undefined')

// 移除所有外部和内联 script（SW 注册脚本在 file:// 下无效，主 JS 稍后内联注入）
html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
// 移除外部 CSS / manifest 引用
html = html.replace(/<link[^>]*rel=["']stylesheet["'][^>]*>/g, '')
html = html.replace(/<link[^>]*rel=["']manifest["'][^>]*>/g, '')
// 单文件种子不能引用相对路径的 icon / apple-touch-icon / preload（分享出去后都指不到）：
// 全部去掉，logo 改由下面内联的 SVG data URI 在运行时挂 favicon 与 manifest。
html = html.replace(/<link[^>]*rel=["'](?:icon|apple-touch-icon|preload)["'][^>]*>/gi, '')

/**
 * 2026-12-15 老板反馈「logo 加载极慢」：
 * 种子页此前把 175KB 的 nc-round-v5.png 以 base64 内联 3 份（favicon / __NC_LOGO__ / manifest，共 ~700KB），
 * 而且 window.__NC_LOGO__ 的 PNG data URI 会覆盖全站设计好的矢量 logo —— 每个 logo <img> 都在解码大 PNG。
 * 现在改为内联设计稿矢量 public/nc-logo-vector.svg（base64 后 ~43KB，且只内联这 1 份）；
 * favicon 与 manifest 在运行时从同一个 window.__NC_LOGO__ 生成，不再重复占体积。
 */
const svgPath = join(seedDir, 'nc-logo-vector.svg')
let logoAssign = ''
let logoRuntime = ''
if (existsSync(svgPath)) {
  const svgB64 = readFileSync(svgPath).toString('base64')
  const logoData = `data:image/svg+xml;base64,${svgB64}`
  // App.vue / 各视图的 logoSrc 优先读这个全局，种子模式下也是同一份矢量
  logoAssign = `window.__NC_LOGO__="${logoData}";`
  logoRuntime = `(function(){try{var L=window.__NC_LOGO__;if(!L)return;var l=document.createElement('link');l.rel='icon';l.type='image/svg+xml';l.href=L;document.head.appendChild(l);var m={name:'NoChat \u65e0\u804a',short_name:'NoChat',start_url:'./',scope:'./',display:'standalone',background_color:'#FFFFFF',theme_color:'#087BFA',icons:[{src:L,sizes:'any',type:'image/svg+xml',purpose:'any'}]};var ml=document.createElement('link');ml.rel='manifest';ml.href='data:application/manifest+json,'+encodeURIComponent(JSON.stringify(m));document.head.appendChild(ml);}catch(e){}})();`
}

// 安全内联：把 JS 里可能出现的 </script> 拆开，避免提前闭合标签
const safeJs = js.replace(/<\/script>/gi, '<\\/script>')

const themePreset = `<script>(function(){try{var p=localStorage.getItem('nochat-theme');var dark=p==='dark'||(p!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=dark?'dark':'light';}catch(e){document.documentElement.dataset.theme='light';}})();<\/script>`
const headInject = `${themePreset}<style>${css}</style><script>window.__NC_SEED__=true;${logoAssign}${logoRuntime}<\/script>`
html = html.replace('</head>', `${headInject}</head>`)
// 关键：JS 字符串里可能含 "</body>"（Vue 编译产物里有 I===</body> 的比较），
// 必须替换最后一个 </body>，否则脚本被腰斩。
const bodyIdx = html.lastIndexOf('</body>')
html = html.slice(0, bodyIdx) + `<script>${safeJs}<\/script>` + html.slice(bodyIdx)

writeFileSync(outFile, html, 'utf8')
console.log(`离线种子已生成: ${outFile} (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB)`)

// 同时拷一份到 public/：让主站 build 时把种子作为静态资源发布，
// 已装用户就能在欢迎页「分享 NoChat」把整个 App 传给身边的人（Web Share / 直连）。
try {
  const publicDir = resolve(process.cwd(), 'public')
  mkdirSync(publicDir, { recursive: true })
  const pubFile = resolve(publicDir, 'nochat-seed.html')
  writeFileSync(pubFile, html, 'utf8')
  console.log(`种子已复制到 public/: ${pubFile}`)
} catch (e) {
  console.warn('复制种子到 public 失败（不影响种子本身）:', e.message)
}

