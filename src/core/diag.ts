// 登录链路诊断（只写阶段标记，不写身份码、消息或密钥）
export function diag(...parts: unknown[]): void {
  try {
    const d = (window as unknown as { nochatDesktop?: { diag?: (m: string) => void } }).nochatDesktop
    d?.diag?.(parts.map(p => String(p)).join(' '))
  } catch { /* ignore */ }
}
