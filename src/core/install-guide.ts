// PWA 安装兼容指南：按平台 + 浏览器给不同安装路径，不假设所有浏览器都支持 beforeinstallprompt。
// 低版本 iOS：只有 Safari 能“添加到主屏幕”；iOS 12/13 的第三方浏览器/微信内置浏览器不行。
export type InstallPlatform = 'ios' | 'android' | 'desktop'
export type InstallGuideKind =
  | 'installed' | 'ios-safari' | 'ios-other' | 'android-chromium' | 'android-firefox'
  | 'android-unsupported' | 'desktop-chromium' | 'desktop-firefox' | 'desktop-other'

export interface InstallEnv {
  ua: string
  touchPoints?: number
  standalone?: boolean
  displayModeStandalone?: boolean
  hasInstallPrompt?: boolean
}

export interface InstallGuide {
  kind: InstallGuideKind
  platform: InstallPlatform
  browser: string
  /** 浏览器菜单/系统支持 PWA 安装（不一定有 beforeinstallprompt） */
  installable: boolean
  /** 当前页面能否显示一键安装按钮 */
  canOneTap: boolean
  title: string
  steps: string[]
  note?: string
}

function isIOS(ua: string, touchPoints = 0): boolean {
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)
}
function iosBrowser(ua: string): string {
  if (/CriOS/i.test(ua)) return 'Chrome'
  if (/FxiOS/i.test(ua)) return 'Firefox'
  if (/EdgiOS/i.test(ua)) return 'Edge'
  if (/OPiOS|OPT\//i.test(ua)) return 'Opera'
  if (/MicroMessenger/i.test(ua)) return '微信'
  if (/QQ\//i.test(ua) || /MQQBrowser/i.test(ua)) return 'QQ'
  if (/Weibo/i.test(ua)) return '微博'
  return 'Safari'
}
function androidBrowser(ua: string): string {
  if (/MicroMessenger/i.test(ua)) return '微信'
  if (/QQ\//i.test(ua) || /MQQBrowser/i.test(ua)) return 'QQ'
  if (/UCBrowser/i.test(ua)) return 'UC'
  if (/baiduboxapp|Baidu/i.test(ua)) return '百度'
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet'
  if (/EdgA\//i.test(ua)) return 'Edge'
  if (/OPR\/|Opera/i.test(ua)) return 'Opera'
  if (/Firefox|FxiOS/i.test(ua)) return 'Firefox'
  if (/Chrome\//i.test(ua)) return 'Chrome'
  if (/HuaweiBrowser/i.test(ua)) return '华为浏览器'
  if (/MiuiBrowser/i.test(ua)) return '小米浏览器'
  return '系统浏览器'
}
function desktopBrowser(ua: string): string {
  if (/Edg\//i.test(ua)) return 'Edge'
  if (/OPR\//i.test(ua)) return 'Opera'
  if (/Firefox\//i.test(ua)) return 'Firefox'
  if (/Chrome\//i.test(ua)) return 'Chrome'
  if (/Safari\//i.test(ua)) return 'Safari'
  return '浏览器'
}

/** 纯函数：按环境判定安装方式（单测覆盖 iOS 12/Android/各浏览器）。 */
export function detectInstallGuide(env: InstallEnv): InstallGuide {
  const ua = env.ua || ''
  const installed = !!env.standalone || !!env.displayModeStandalone
  const platform: InstallPlatform = isIOS(ua, env.touchPoints) ? 'ios' : /Android/i.test(ua) ? 'android' : 'desktop'
  const canOneTap = !!env.hasInstallPrompt && !installed

  if (installed) {
    return { kind: 'installed', platform, browser: platform === 'ios' ? iosBrowser(ua) : platform === 'android' ? androidBrowser(ua) : desktopBrowser(ua), installable: true, canOneTap: false, title: '已安装到桌面', steps: [] }
  }

  if (platform === 'ios') {
    const b = iosBrowser(ua)
    if (b === 'Safari') {
      return { kind: 'ios-safari', platform, browser: b, installable: true, canOneTap: false, title: '安装到 iPhone / iPad 主屏幕', steps: ['用 Safari 打开本页', '点底部「分享」按钮（方框向上箭头）', '向下滑，点「添加到主屏幕」', '右上角点「添加」'], note: 'iOS 12/13 没有自动安装弹窗，必须走「添加到主屏幕」。' }
    }
    return { kind: 'ios-other', platform, browser: b, installable: false, canOneTap: false, title: '请改用 Safari 打开', steps: [`当前是 iOS ${b}，低版本 iOS 只有 Safari 能安装到主屏幕`, '复制本页网址，打开 Safari 粘贴访问', 'Safari 点「分享」→「添加到主屏幕」'], note: 'iOS 12–16.3 的第三方浏览器/微信内置浏览器不支持 PWA 安装。' }
  }

  if (platform === 'android') {
    const b = androidBrowser(ua)
    if (['微信', 'QQ', 'UC', '百度'].includes(b)) {
      return { kind: 'android-unsupported', platform, browser: b, installable: false, canOneTap: false, title: '请改用 Chrome / Edge 打开', steps: [`${b} 内置浏览器不支持安装 PWA`, '点右上角菜单选「在浏览器打开」', '用 Chrome / Edge / Samsung Internet 打开后安装'], note: '安装后可添加到主屏幕，离线也能打开。' }
    }
    if (b === 'Firefox') {
      return { kind: 'android-firefox', platform, browser: b, installable: true, canOneTap: false, title: '安装到 Android 主屏幕', steps: ['点右上角菜单', '选择「安装」或「添加到主屏幕」', '确认安装'], note: 'Firefox 不提供 beforeinstallprompt 一键弹窗，请走菜单。' }
    }
    const chromium = ['Chrome', 'Edge', 'Samsung Internet', 'Opera', '华为浏览器', '小米浏览器', '系统浏览器'].includes(b)
    return { kind: 'android-chromium', platform, browser: b, installable: true, canOneTap, title: canOneTap ? '一键安装到 Android' : '安装到 Android 主屏幕', steps: canOneTap ? ['点上方「安装到桌面」按钮'] : ['点右上角菜单（⋮ 或 ≡）', '选择「安装应用」或「添加到主屏幕」', '确认安装'], note: 'Chrome/Edge/Samsung 等支持 PWA 安装；部分旧版浏览器菜单文案不同。' }
  }

  const b = desktopBrowser(ua)
  if (['Chrome', 'Edge', 'Opera'].includes(b)) {
    const guideTitle = canOneTap ? '一键安装到桌面' : '安装到桌面'
    return { kind: 'desktop-chromium', platform, browser: b, installable: true, canOneTap, title: guideTitle, steps: canOneTap ? ['点上方「安装到桌面」按钮'] : desktopInstallInstructions(ua).steps, note: 'Safari/Firefox 桌面版不支持安装 PWA，请用 Chrome/Edge。' }
  }
  if (b === 'Firefox') {
    return { kind: 'desktop-firefox', platform, browser: b, installable: false, canOneTap: false, title: '请改用 Chrome / Edge 安装', steps: ['Firefox 桌面版不支持安装 PWA', '复制网址，用 Chrome / Edge 打开', '地址栏点安装图标'], note: '也可以直接用浏览器访问，功能不受影响。' }
  }
  return { kind: 'desktop-other', platform, browser: b, installable: false, canOneTap: false, title: '用浏览器直接访问', steps: ['当前浏览器不支持安装 PWA', '建议用 Chrome / Edge / Safari 打开'], note: '不安装也可以在浏览器里正常使用。' }
}


/** 桌面浏览器「安装到电脑」的分步引导（2026-12-14 复核后的正确流程，不用旧版“点菜单→安装 NoChat”假文案）。 */
export interface DesktopInstallInstructions {
  browser: string
  installable: boolean
  title: string
  steps: string[]
  note: string
}

export function desktopInstallInstructions(ua: string): DesktopInstallInstructions {
  const b = desktopBrowser(ua || '')
  if (b === 'Edge') {
    return {
      browser: 'Edge',
      installable: true,
      title: '在 Edge 里安装 NoChat 到这台电脑',
      steps: [
        '看地址栏右侧：出现「应用可用 / 安装」图标（显示器带下箭头）时，直接点它并选「安装」。',
        '也可以点右上角「⋯」→「应用」→「将此站点作为应用安装」。',
        '在弹窗里点「安装」。装好后从桌面或开始菜单打开 NoChat。',
      ],
      note: '',
    }
  }
  if (b === 'Chrome') {
    return {
      browser: 'Chrome',
      installable: true,
      title: '在 Chrome 里安装 NoChat 到这台电脑',
      steps: [
        '看地址栏右侧：出现「安装 NoChat」图标（显示器 / 向下箭头）时，直接点它并选「安装」。',
        '也可以点右上角「⋮」→「投放、保存和分享」→「将页面安装为应用…」→ 点「安装」。',
        '旧版 Chrome：点「⋮」→「保存并分享」→「创建快捷方式…」，勾选「在窗口中打开」后点「创建」。',
      ],
      note: '',
    }
  }
  if (b === 'Opera') {
    return {
      browser: 'Opera',
      installable: true,
      title: '在 Opera 里安装 NoChat 到这台电脑',
      steps: [
        '点地址栏左侧的「安装」图标，或打开菜单 →「安装为应用」。',
        '在弹窗里点「安装」。装好后从桌面或开始菜单打开 NoChat。',
      ],
      note: '',
    }
  }
  if (b === 'Firefox') {
    return {
      browser: 'Firefox',
      installable: false,
      title: 'Firefox 桌面版暂不支持安装 PWA',
      steps: [
        '复制本页地址，改用 Chrome 或 Edge 打开。',
        '在 Chrome / Edge 里按页面上的安装步骤安装到电脑。',
        '也可以不安装，直接在浏览器里使用 NoChat。',
      ],
      note: 'Firefox 稳定版目前没有「安装为应用」入口；不安装也能正常聊天。',
    }
  }
  return {
    browser: b,
    installable: false,
    title: `${b} 暂不支持安装 PWA`,
    steps: [
      '复制本页地址，改用 Chrome 或 Edge 打开。',
      '在 Chrome / Edge 里按页面上的安装步骤安装到电脑。',
    ],
    note: '不安装也可以在浏览器里正常使用。',
  }
}
