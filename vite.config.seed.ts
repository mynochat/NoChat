import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'

// 离线种子构建：产出可被内联成单个 HTML 的资源。
// 与正常 PWA 构建相同的相对路径口径（base:'./'），但把所有 view 静态内联、
// 关掉代码分割，产出单一 JS + CSS，便于 scripts/build-seed.mjs 塞进一个 HTML 文件。
export default defineConfig({
  base: './',
  plugins: [
    vue(),
    VitePWA({
      registerType: 'prompt',
      manifestFilename: 'nc-seed-manifest-v6.webmanifest',
      includeAssets: ['nc-logo-vector.svg'],
      manifest: {
        name: 'NoChat 无聊',
        short_name: 'NoChat',
        description: '去中心化、无账号、端到端加密的熟人聊天工具',
        theme_color: '#087BFA',
        background_color: '#FFFFFF',
        display: 'standalone',
        start_url: './?pwa=1',
        scope: './',
        // 与主站一致：矢量 SVG（sizes: any）优先；种子页的 manifest 运行时由同一份 SVG 生成
        icons: [
          { src: 'nc-logo-vector.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }
        ]
      },
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png,woff2}'], globIgnores: ['**/nochat-seed.html'], navigateFallback: 'index.html', maximumFileSizeToCacheInBytes: 4 * 1024 * 1024 }
    })
  ],
  build: {
    outDir: 'dist-seed',
    // 与主构建一致：es2018 覆盖 iOS Safari 12+（老 iPhone 离线种子也要能跑）
    target: 'es2018',
    assetsInlineLimit: 100000000, // 图标等资源全部内联成 data URI
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        // 单文件：所有 view 的异步 chunk 合并进主 bundle
        inlineDynamicImports: true,
        entryFileNames: 'seed.js',
        assetFileNames: (info: any) => (info.name?.endsWith('.css') ? 'seed.css' : 'seed.[ext]')
      }
    }
  },
  test: { environment: 'node', setupFiles: ['./src/tests/setup.ts'] }
} as any)


