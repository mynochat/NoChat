// 聊天相关的默认开启项：启动时自动生效，不要求用户逐项设置。
import { getKV, setKV } from './db'

export const AUTO_NOTIFY_KEY = 'nochat-auto-notify-enabled'
export const AUTO_P2P_RELAY_KEY = 'nochat-auto-p2p-relay-enabled'
export const AUTO_PUSH_KEY = 'nochat-auto-push-enabled'

/** 默认开启；只有明确关闭过才返回 false。 */
export async function isAutoNotifyEnabled(): Promise<boolean> {
  return (await getKV<boolean>(AUTO_NOTIFY_KEY)) !== false
}
export async function isAutoPushEnabled(): Promise<boolean> {
  return (await getKV<boolean>(AUTO_PUSH_KEY)) !== false
}
export async function isAutoP2PEnabled(): Promise<boolean> {
  return (await getKV<boolean>(AUTO_P2P_RELAY_KEY)) !== false
}
export async function setAutoPushEnabled(on: boolean): Promise<void> {
  await setKV(AUTO_PUSH_KEY, !!on)
}
export async function setAutoNotifyEnabled(on: boolean): Promise<void> {
  await setKV(AUTO_NOTIFY_KEY, !!on)
}
export async function setAutoP2PEnabled(on: boolean): Promise<void> {
  await setKV(AUTO_P2P_RELAY_KEY, !!on)
}
export async function markAutoDefaultsApplied(): Promise<void> {
  await setKV('nochat-auto-defaults-v083', true)
}
export async function autoDefaultsApplied(): Promise<boolean> {
  return !!(await getKV<boolean>('nochat-auto-defaults-v083'))
}
