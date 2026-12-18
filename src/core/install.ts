// PWA 安装提示的全局存储。
// beforeinstallprompt 在页面加载时就触发，而"我"页面是后来才挂载的，
// 所以必须全局捕获、存下来，让"我"页面能读到并给出一键安装按钮。

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let pending: InstallPromptEvent | null = null
let installed = false
const listeners = new Set<() => void>()

function emit() { listeners.forEach(fn => fn()) }

export function startInstallWatch() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    pending = e as InstallPromptEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    try { localStorage.setItem('nochat:pwa-installed', '1') } catch { /* ignore */ }
    pending = null
    emit()
  })
}

export function getInstallState() {
  return {
    prompt: pending,
    installed: installed || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  }
}

export function subscribeInstall(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export async function doInstall(): Promise<'accepted' | 'dismissed' | 'none'> {
  if (!pending) return 'none'
  await pending.prompt()
  let outcome: 'accepted' | 'dismissed' = 'dismissed'
  try { outcome = (await pending.userChoice).outcome } catch { /* ignore */ }
  pending = null
  emit()
  return outcome
}

