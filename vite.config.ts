import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'

// iOS 12/13 CSS 降级插件（构建期，不改源文件）：
// inset 是 Safari 14.1+ 才支持的简写；旧 Safari 会整条忽略，导致全屏相机/弹层/通话页错位。
// 构建时把 inset 展开成 top/right/bottom/left，旧浏览器也能正确铺满。
// aspect-ratio（Safari 15+）在旧版会塌陷：补 padding-top 占位兜底。
function iosCssFallback() {
  return {
    name: 'nochat-ios-css-fallback',
    enforce: 'post' as const,
    generateBundle(_opts: unknown, bundle: Record<string, any>) {
      for (const file of Object.keys(bundle)) {
        if (!file.endsWith('.css')) continue
        const asset = bundle[file]
        if (!asset || typeof asset.source !== 'string') continue
        let css = asset.source
        css = css.replace(/inset:\s*0\b/g, 'top:0;right:0;bottom:0;left:0')
        css = css.replace(/aspect-ratio:\s*1\b/g, 'aspect-ratio:1;padding-top:100%')
        asset.source = css
      }
    }
  }
}


export default defineConfig({
  base: './', // 相对路径，适配 GitHub Pages 子路径部署
  plugins: [
    vue(),
    iosCssFallback(),
    VitePWA({
      // autoUpdate：新版本 SW 自动激活，老用户下次打开就是新版（不会被旧缓存卡住）。
      // 安装到桌面的提示仍由应用内 doInstall() 自行控制，不冲突。
      registerType: 'autoUpdate',
      // 2026-12-14：关掉插件注入的 registerSW.js，改由 src/bootstrap.ts 自己注册（带强制更新检查）。
      injectRegister: false,
      // 2026-12-14 Web Push：切换 injectManifest，自写 src/sw.ts 处理推送与通知点击。
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // manifest 换全新文件名（v8）：破 Chromium/iOS 对旧 manifest 与旧大图图标的缓存，
      // 让系统重新读取图标地址（否则桌面一直显示旧 logo）。
      manifestFilename: 'nc-manifest-v8.webmanifest',
      // 2026-12-15：只要矢量 logo 进 precache（13KB gzip）；安装用 PNG（512/180）与 maskable
      // 仍在 dist 里供 manifest / apple-touch-icon 使用，但不进预缓存（省 ~390KB 首次预缓存）。
      includeAssets: ['nc-logo-vector.svg'],
      manifest: {
        name: 'NoChat 无聊',
        short_name: 'NoChat',
        description: '去中心化、无账号、端到端加密的熟人聊天工具',
        theme_color: '#2E3A8C',
        background_color: '#2F6FED', // #936/#942：手机 PWA 启动闪屏用品牌蓝，避免长时间白屏
        display: 'standalone',
        id: './',
        lang: 'zh-CN',
        start_url: './?pwa=1',
        scope: './',
        // 矢量优先：nc-logo-vector.svg(gzip 12.8KB) 一份全尺寸复用，解决 logo 加载慢。
        // PNG 兜底：老安卓/部分启动器不认 SVG 安装图标；maskable 自适应图标必须位图裁安全区。
        // apple-touch-icon(iOS 加桌面)在 index.html 保留 PNG——iOS 强制要位图。
        icons: [
          { src: 'nc-logo-vector.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'nc-round-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'nc-round-v5.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'nc-maskable-v5.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      // injectManifest 模式：预缓存清单选项挂在 injectManifest 键（不是 workbox）。
      injectManifest: {
        // 只预缓存秒开必需资源：SW 安装快，首次联网后立刻具备离线冷启动能力。
        // 其余业务 chunk 由 SW 运行时按需缓存，不拖慢 SW 安装。
        globPatterns: [
          'index.html',
          'assets/index-*.js',
          'assets/vendor-vue-*.js',
          'assets/bootstrap-*.js',
          'assets/bootstrap-*.css',
          'assets/Identity*.js',
          'assets/Identity*.css',
          'assets/MessagesView-*.js',
          'assets/MessagesView-*.css',
          'assets/AppMainLayout-*.js',
          'assets/AppMainLayout-*.css',
          'assets/PCMainView-*.js',
          'assets/TabletChatView-*.js',
          'assets/update-*.js',
          'nc-logo-vector.svg',
          'nc-touch-180.png',
          'nc-manifest-v8.webmanifest'
        ],
        // nochat-seed.html 是离线种子分发文件，不是运行时资源，不进 precache。
        // （此前用 maximumFileSizeToCacheInBytes 提限放它进 precache，injectManifest 后改为直接排除。）
        // 安装用大 PNG（512/180）不进预缓存：只有装到桌面/加主屏时按需取，不拖慢首屏 logo。
        globIgnores: ['**/nochat-seed.html', '**/nc-round-v5.png', '**/nc-maskable-v5.png'] // nc-touch-180（压到 ~5KB）保留预缓存：iOS 分享加主屏秒出图标
      }
    })
  ],
  // 低版本 iOS 兼容（2026-12-12）：es2022 会保留类静态块/顶层 await 等语法，iOS 15 及
  // 以下的 Safari 直接白屏。es2018 覆盖 iOS Safari 12+（?. 与 ?? 由 esbuild 转译掉）。
  build: {
    target: 'es2018',
    rollupOptions: {
      output: {
        // Vue 运行时单独成块：版本升级只换业务包，老用户的 Vue 缓存可复用。
        manualChunks: { 'vendor-vue': ['vue', 'vue-router', 'pinia'] }
      }
    }
  },
  test: {
    environment: 'node',
    setupFiles: ['./src/tests/setup.ts'],
    // 只跑 src/tests 单元/集成测试；scripts/ 下的 A/B 真实公网联调脚本需要另一端配合，
    // 留在默认 npm test 里会等 8 分钟，导致发布门永远卡死。
    include: ['src/tests/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**', 'dist-seed/**', 'scripts/**', 'desktop/**', 'android/**'],
    // 测试文件串行执行（等价 fileParallelism:false）。
    // 原因：仓库在 F: 网络盘上，IndexedDB/WebCrypto 异步链路在并行跑时会被其它文件
    // 抢 CPU，导致 multi-device（以及个别 handoff-sas / routes）出现随机时序失败：
    // 同一套代码单跑必过、全量并行偶发 1~2 条。这是测试环境的时序问题，不是产品缺陷。
    // Vitest 2.1 的 fileParallelism 只有全局开关、没有单文件粒度，所以这里整体串行；
    // 全量耗时约 100s，换来结果确定性。测试文件内部仍各自独立。
    fileParallelism: false,
    // R1：F: 盘+并发负载下 5s 默认超时会产生假红；统一调宽到 30s（单跑最快 1-4s）。
    testTimeout: 30000
  }
} as any)



