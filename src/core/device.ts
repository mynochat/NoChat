// 设备清单（三端平等，方案 §3.4）。
//
// 旧模型（主设备持控制私钥、副设备只验签、被踢设备全屏锁死 + 扫码重新上线）已废除：
//  - 每台设备 = 一个独立 deviceId + 同一份身份密钥；**没有主设备**。
//  - 任何一台设备都能：发消息、加好友、改资料、**添加设备、移出设备**。
//  - 设备事件全部用**身份私钥**签名（能进本号订阅、别人伪造不了），再加 rev 防重放。
//  - 「移出」= 软下线：不再同步，但本地旧数据仍在。无中心做不到远程销毁（见方案 §6）。
import {
  getIdentity, getDeviceId, saveDeviceId, listDevices, saveDevices,
  isRemoved, setRemoved
} from './db'
import { toHex } from './crypto'
import { buildSignedEvent } from './events'
import { EVENT_KIND } from './types'
import type { WireEvent, DeviceInfo } from './types'
import { relay } from './relay'
import { syncDevice, syncOnPeerOnline, myDeviceId } from './sync'
import { DIST_EVENT_KIND, KEEPALIVE_FOREGROUND_MS, KEEPALIVE_BACKGROUND_MS } from './distributed-constants'
import { userRelayDescriptor } from './user-relay'
import { buildKeepaliveEvent, buildHaveDigest, KEEPALIVE_EVENT_MAX_BYTES } from './keepalive'

/** 判定本机设备形态（只用于给清单起个默认名，不参与任何权限）。 */
export function deviceType(): DeviceInfo['type'] {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Macintosh/i.test(ua) && (navigator as any).maxTouchPoints > 1)) return 'tablet'
  if (/Android|iPhone|iPod|Mobile/i.test(ua)) return 'phone'
  return 'desktop'
}

/**
 * 本机是否允许「新建身份」：只有手机可以。
 * PC / 平板是消费端：只能接入已有身份（登录码接入 / 输入 12 词身份码），不能在本地生成新身份。
 * 2026-12-15 全局画布审查：PC/平板设计帧大量出现「新建身份 / 生成 12 个词」，代码侧补硬闸。
 */
export function canCreateIdentity(): boolean {
  return deviceType() === 'phone'
}

function defaultDeviceName(type: DeviceInfo['type']): string {
  return type === 'phone' ? '我的手机' : type === 'tablet' ? '我的平板' : '我的电脑'
}
/** 本机设备名称与基础信息：桌面壳用真实主机名，浏览器用 UA 推断。 */
export function localDeviceProfile(): NonNullable<DeviceInfo['profile']> & { machineKey?: string } {
  const type = deviceType()
  const desktop = (typeof window !== 'undefined' ? (window as any).nochatDesktop : undefined) || {}
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const info = desktop.deviceInfo || {}
  const platform = String(desktop.platform || info.platform || '')
  const os = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux'
    : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : 'Web'
  const arch = String(info.arch || '')
  const name = String(info.name || '').trim() || defaultDeviceName(type)
  const appVersion = String(info.version || '')
  const machineKey = type === 'desktop' ? `desktop:${name}|${os}|${arch}` : ''
  return { name, os, arch, appVersion, ua, machineKey }
}

/** 同一台电脑重装/换 deviceId 后只保留一条：按 machineKey 合并，保留旧 id 避免权限记录失效。 */
export function dedupeDevices(list: DeviceInfo[], myId = ''): DeviceInfo[] {
  const seen = new Map<string, number>()
  const out: DeviceInfo[] = []
  for (const d of list) {
    const key = d.machineKey || (d.type === 'desktop' ? `desktop:${d.profile?.name || d.name || 'device'}|${d.profile?.os || ''}|${d.profile?.arch || ''}` : `${d.type}:${d.name || ''}`)
    if (key && seen.has(key)) {
      const at = seen.get(key)!
      const old = out[at]
      const mine = !!myId && d.id === myId
      const oldMine = !!myId && old.id === myId
      const newer = (d.rev || d.ts || 0) > (old.rev || old.ts || 0)
      if (mine || (!oldMine && newer)) out[at] = { ...d, id: old.id }
      continue
    }
    if (key) seen.set(key, out.length)
    out.push(d)
  }
  return out
}

async function waitRelay() {
  for (let i = 0; i < 15 && !relay.hasConnection(); i++) await new Promise(r => setTimeout(r, 200))
}

/**
 * 本机启动：分配设备标识并登记进设备清单。不再生成任何控制密钥（三端平等）。
 * 返回本机 deviceId。
 */
export async function initMyDevice(): Promise<{ id: string; isMain: boolean }> {
  let id = await getDeviceId()
  if (!id) { id = toHex(crypto.getRandomValues(new Uint8Array(16))); await saveDeviceId(id) }
  const list = await listDevices()
  const profile = localDeviceProfile()
  if (!list.some(d => d.id === id)) {
    const type = deviceType()
    const entry: DeviceInfo = { id, type, name: profile.name || defaultDeviceName(type), ts: Date.now(), status: 'active', rev: Date.now(), machineKey: profile.machineKey, profile, relay: userRelayDescriptor() }
    await saveDevices(dedupeDevices([...list, entry]))
    syncDevice(entry)
  }
  // 三端平等：isMain 恒为 true，仅为旧调用方保留返回值形状（store 不再暴露 isMain）。
  return { id, isMain: true }
}

/** 设备清单（含已移出项，UI 用 status 显示灰字「已移出」）。 */
export async function pairedDevices(): Promise<DeviceInfo[]> { return dedupeDevices(await listDevices()) }

/**
 * 上线广播：让同号的其他端发现本机。
 * 收到 DEVICE_ANNOUNCE 的端会回一份 op:'snapshot'，新设备借此一次补齐通讯录/群/设备清单。
 */
export async function announceDevice(): Promise<void> {
  const id = await getIdentity()
  if (!id) return
  await initMyDevice()
  await waitRelay()
  const deviceId = (await getDeviceId())!
  const list = await listDevices()
  const me = list.find(d => d.id === deviceId)
  const profile = localDeviceProfile()
  const body = JSON.stringify({
    deviceId, type: me?.type || deviceType(), name: me?.name || profile.name || defaultDeviceName(deviceType()),
    rev: me?.rev || Date.now(), machineKey: profile.machineKey, profile, relay: userRelayDescriptor()
  })
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.DEVICE_ANNOUNCE,
    [['p', id.edPubHex], ['d', deviceId], ['v', '1']], body)
  relay.publish(ev)
}

/**
 * 把某台设备移出（三端平等：任何一端都能做）。
 * 事件用**身份私钥**签名（buildSignedEvent 已签），body 带 rev 防重放；
 * 成功后本机清单标 status:'removed' 并广播 op:'device' 同步包。
 *
 * 诚实口径：这只是「不再给它同步」，不是远程销毁——它手里的旧数据还在。
 */
export async function revokeDevice(targetDeviceId: string): Promise<boolean> {
  const id = await getIdentity()
  if (!id) return false
  const myId = await getDeviceId()
  if (!myId) return false
  if (targetDeviceId === myId) return false // 移出自己请走「退出登录」，这里不做
  await waitRelay()
  const rev = Date.now()
  const body = JSON.stringify({ targetDeviceId, rev, by: myId, ts: rev })
  const ev = await buildSignedEvent(id.edSeedHex, id.edPubHex, EVENT_KIND.DEVICE_REVOKE,
    [['p', id.edPubHex], ['d', targetDeviceId], ['v', '1']], body)
  const ok = relay.publish(ev)
  if (ok) {
    const list = await listDevices()
    const idx = list.findIndex(d => d.id === targetDeviceId)
    if (idx >= 0) {
      const entry: DeviceInfo = { ...list[idx], status: 'removed', rev }
      const next = list.slice(); next[idx] = entry
      await saveDevices(next)
      syncDevice(entry, rev)
    }
  }
  return ok
}

/** 给设备改名（本地清单 + 同步给其他端）。 */
export async function renameDevice(id: string, name: string): Promise<void> {
  const clean = (name || '').trim().slice(0, 20)
  if (!id || !clean) return
  const list = await listDevices()
  const idx = list.findIndex(d => d.id === id)
  if (idx < 0) return
  const rev = Date.now()
  const entry: DeviceInfo = { ...list[idx], name: clean, rev }
  const next = list.slice(); next[idx] = entry
  await saveDevices(next)
  syncDevice(entry, rev)
}

/**
 * 收到设备事件：
 *  - DEVICE_ANNOUNCE：登记设备 + 回一份 snapshot（新设备一次补齐）
 *  - DEVICE_REVOKE：命中本机 → **软下线**（status:'removed'，不停摆全屏锁），并停止订阅
 *  - DEVICE_GRANT / DEVICE_ROTATE：已废除，忽略（老版本可能还在发）
 * 返回给 store 用的结果类型。
 */
export async function handleDeviceEvent(ev: WireEvent): Promise<'device' | 'removed' | null> {
  const id = await getIdentity()
  if (!id) return null
  if (ev.pub !== id.edPubHex) return null // 设备事件只可能由本号设备发出
  const myId = await getDeviceId()
  const dTag = ev.tags.find(t => t[0] === 'd')?.[1]

  if (ev.kind === EVENT_KIND.DEVICE_ANNOUNCE) {
    try {
      const body = JSON.parse(ev.content)
      if (!body.deviceId || body.deviceId === myId) return null
      const list = await listDevices()
      const idx = list.findIndex(d => d.id === body.deviceId)
      const rev = typeof body.rev === 'number' ? body.rev : Date.now()
      const profile = body.profile && typeof body.profile === 'object' ? body.profile : undefined
      const relay = body.relay && typeof body.relay === 'object' ? body.relay : undefined
      const machineKey = typeof body.machineKey === 'string' && body.machineKey ? body.machineKey : undefined
      const duplicateAt = machineKey ? list.findIndex(d => d.machineKey === machineKey && d.id !== body.deviceId) : -1
      if (duplicateAt >= 0) {
        // 同一台电脑换 deviceId 重装：只更新原条目，不再新增一行。
        const next = list.slice()
        const old = next[duplicateAt]
        next[duplicateAt] = { ...old, ts: Date.now(), rev: Math.max(old.rev || 0, rev), name: old.name || body.name || '设备', machineKey, profile: profile || old.profile, relay: relay || old.relay }
        await saveDevices(next)
      } else if (idx < 0) {
        const entry: DeviceInfo = {
          id: body.deviceId, type: body.type || 'desktop', name: body.name || '设备',
          ts: Date.now(), status: 'active', rev, machineKey, profile, relay: relay || userRelayDescriptor()
        }
        await saveDevices(dedupeDevices([...list, entry]))
      } else {
        // 已移出的设备重新上线：不自动复活（回来要走「添加设备」）
        const next = list.slice()
        next[idx] = { ...list[idx], ts: Date.now(), type: body.type || list[idx].type, name: list[idx].name || body.name || '设备', machineKey: machineKey || list[idx].machineKey, profile: profile || list[idx].profile, relay: relay || list[idx].relay }
        await saveDevices(next)
      }
      // 别的端上线 → 回一份全量快照；只回应 2 分钟内的新广播，
      // 历史补拉回来的旧 DEVICE_ANNOUNCE 不能反复触发快照互刷。
      const ageSec = ev.created_at ? (Date.now() / 1000 - Number(ev.created_at)) : 0
      if (!ev.created_at || Math.abs(ageSec) < 120) void syncOnPeerOnline()
      return 'device'
    } catch { return null }
  }

  if (ev.kind === EVENT_KIND.DEVICE_REVOKE) {
    if (!dTag || dTag !== myId) return null // 不是给我的
    try {
      const body = JSON.parse(ev.content)
      if (body.targetDeviceId !== myId) return null
      const rev = typeof body.rev === 'number' ? body.rev : 0
      // 防重放：只有比本机记录更新的撤销才生效
      const local = (await listDevices()).find(d => d.id === myId)
      const localRev = Math.max(local?.rev || 0, await removedAt())
      if (rev <= localRev) return null
      const entry: DeviceInfo = {
        ...(local || { id: myId, type: deviceType(), name: defaultDeviceName(deviceType()), ts: Date.now() }),
        status: 'removed', rev
      }
      const list = await listDevices()
      const idx = list.findIndex(d => d.id === myId)
      const next = list.slice()
      if (idx >= 0) next[idx] = entry; else next.push(entry)
      await saveDevices(next)
      await setRemoved(true)
      return 'removed'
    } catch { return null }
  }

  // DEVICE_GRANT / DEVICE_ROTATE：主副设备模型遗留，三端平等后不再处理
  return null
}

/** 本机被移出时的 rev 水位（存在清单里，读不到就 0）。 */
async function removedAt(): Promise<number> {
  const me = await getDeviceId()
  if (!me) return 0
  const local = (await listDevices()).find(d => d.id === me)
  return local?.status === 'removed' ? (local.rev || 0) : 0
}

/** 本机是否已被移出（软下线：UI 只显示顶部提示条，不全屏锁）。 */
export async function amIRemoved(): Promise<boolean> { return isRemoved() }

// ============================================================
// 保活心跳（05 规格 §3.2）：KEEPALIVE=1033，前台 5 min / 后台 30 min。
// 设备事件与心跳都只发事件，不删除任何数据。
// ============================================================

type KeepaliveTimer = ReturnType<typeof setInterval>
let keepaliveTimer: KeepaliveTimer | null = null
let keepaliveBackground = false

/** 构造一条 1033 心跳（不发送，供调用方/测试断言）。 */
export async function buildDeviceKeepalive(uptimeSec = 0) {
  const id = await getIdentity()
  if (!id) return null
  const deviceId = await myDeviceId()
  const have = await buildHaveDigest([])
  return buildKeepaliveEvent(id, deviceId, uptimeSec, have)
}

/** 发布一次 1033 心跳；无连接或超 2 KiB 时静默跳过（不删数据）。 */
export async function publishKeepalive(uptimeSec = 0): Promise<boolean> {
  const ev = await buildDeviceKeepalive(uptimeSec)
  if (!ev) return false
  if (new TextEncoder().encode(JSON.stringify(ev)).byteLength > KEEPALIVE_EVENT_MAX_BYTES) return false
  return relay.publish(ev)
}

/** 启动设备心跳：前台 5 min / 后台 30 min；后台标志由页面可见性切换驱动。 */
export function startDeviceKeepalive(background = false): void {
  stopDeviceKeepalive()
  keepaliveBackground = background
  keepaliveTimer = setInterval(() => { void publishKeepalive() },
    background ? KEEPALIVE_BACKGROUND_MS : KEEPALIVE_FOREGROUND_MS)
}

/** 切换前后台频率（网络切换/页面显隐立即补发一次）。 */
export function setKeepaliveVisibility(hidden: boolean): void {
  if (hidden === keepaliveBackground) return
  keepaliveBackground = hidden
  if (keepaliveTimer) clearInterval(keepaliveTimer)
  keepaliveTimer = setInterval(() => { void publishKeepalive() },
    hidden ? KEEPALIVE_BACKGROUND_MS : KEEPALIVE_FOREGROUND_MS)
  void publishKeepalive()
}

/** 停止心跳（只停定时器，不清任何数据）。 */
export function stopDeviceKeepalive(): void {
  if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null }
}

/** 本模块使用的心跳 kind，供 app.ts 分发/测试断言。 */
export function keepaliveKind(): number { return DIST_EVENT_KIND.KEEPALIVE }

