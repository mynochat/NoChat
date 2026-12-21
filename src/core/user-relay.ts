// 互助转话站节点（NoChat 对“用户即服务点”的统一命名）。
// 定义：任何已登录终端默认就是一个节点，承担本机缓存、D5 分片应答、P2P 种子广播。
// 这是账号级能力，不是用户开关；关页面会下线，但在线期间始终工作。
export const USER_RELAY_NAME = '互助转话站节点'
export const USER_RELAY_KIND = 'mutual-relay-node'

export interface UserRelayDescriptor {
  kind: typeof USER_RELAY_KIND
  name: typeof USER_RELAY_NAME
  enabled: true
  capabilities: readonly ['d5-shard', 'local-cache', 'p2p-seed']
}

/** 所有登录终端的统一节点描述；写入设备公告，让同号其他端知道本机可供应。 */
export function userRelayDescriptor(): UserRelayDescriptor {
  return {
    kind: USER_RELAY_KIND,
    name: USER_RELAY_NAME,
    enabled: true,
    capabilities: ['d5-shard', 'local-cache', 'p2p-seed']
  }
}

/** 默认开启，任何历史关闭值都不再生效。 */
export async function isUserRelayActive(): Promise<boolean> { return true }
