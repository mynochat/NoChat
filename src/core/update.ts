// 升级自查 · 抗封设计
// 铁律：绝不自动安装，只提示、用户自决；没有官方版本，统一的是协议不是软件。
// 抗封：不依赖单一 GitHub API。任何镜像/种子都能提供版本清单，任一活着即可。
// 主源挂了（账号被封/下架）就静默试下一个，全挂则当「无更新」，绝不影响使用。

// 与画布 about-nc 屏「NoChat v0.4.0」对齐（画布是唯一视觉验收源）
export const VERSION = '0.8.11'

// 主真源：mynochat 账号（2026-12-11 老板令）。dongkunjian 只是候选之一，不再是唯一命脉。
export const REPO = 'mynochat/NoChat'
/** 辅助候选仓库（旧主源），主源挂了可退到这里取版本。 */
export const LEGACY_REPO = 'dongkunjian/NoChat'

export interface UpdateInfo {
  current: string
  latest: string
  url: string
  hasUpdate: boolean
  source: string
}

// 版本清单候选源。每个源返回 { version, url } 即视为可用。
// A 可以是任意镜像/种子：格式统一、谁能搭谁搭，没有中心。
interface VersionSource {
  name: string
  fetch: () => Promise<{ version: string; url: string } | null>
}

const sources: VersionSource[] = [
  ...[REPO, LEGACY_REPO].map((repo, idx) => ({
    name: idx === 0 ? 'github-release' : 'github-release-legacy',
    fetch: async () => {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { 'User-Agent': 'NoChat-PWA' }
      })
      if (!r.ok) return null
      const j = await r.json()
      const version = String(j.tag_name || '').replace(/^v/, '')
      return version ? { version, url: j.html_url || `https://github.com/${repo}/releases` } : null
    }
  })),
  {
    // 站点自带的 version.json：任何镜像/种子只要放了这个文件就能当更新源。
    // 相对路径，跟随当前站点——GitHub 挂了，活着的镜像文件照样能提供版本。
    name: 'self-version-json',
    fetch: async () => {
      // 离线种子是 file://，取不到 version.json，直接跳过（静默）
      if (typeof window === 'undefined' || !window.location || !/^https?:$/.test(window.location.protocol)) return null
      const base = window.location.href.split('#')[0].split('?')[0].replace(/\/$/, '')
      const r = await fetch(`${base}/version.json`, { cache: 'no-store' })
      if (!r.ok) return null
      const j = await r.json()
      const version = String(j.version || '').replace(/^v/, '')
      return version ? { version, url: String(j.url || `${base}/?from=update&v=${version}#/install`) } : null
    }
  }
]

export async function checkUpdate(): Promise<UpdateInfo | null> {
  // 桌面安装版由 Electron 自动更新器负责（后台下载、静默安装、无需重装），不走 PWA 页内升级。
  if (typeof window !== 'undefined'
    && (window as unknown as { nochatDesktop?: { isDesktop?: boolean } }).nochatDesktop?.isDesktop) {
    return null
  }
  for (const src of sources) {
    try {
      const got = await src.fetch()
      if (!got) continue
      return {
        current: VERSION,
        latest: got.version,
        url: got.url,
        hasUpdate: compareVersion(got.version, VERSION) > 0,
        source: src.name
      }
    } catch {
      // 这个源挂了，静默试下一个；绝不影响用户使用
      continue
    }
  }
  // 所有源都不可用 = 当作没有更新，静默
  return null
}

export function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0
    if (x !== y) return x - y
  }
  return 0
}

