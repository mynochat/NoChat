import { describe, it, expect } from 'vitest'
import {
  EVENT_KIND, EVENT_KIND_VALUES, EVENT_KIND_NAME, isKnownKind, kindName,
  TAGS, TAG_KEYS, CORE_TAG_KEYS, EXT_TAG_KEYS, isKnownTag, tagFilter, tagValues, firstTag, hasTag,
  PROTOCOL_VERSION
} from '../core/types'

// 协议常量锁定（03 §1.3 / §2.4 / §2.5 / §2.6.1；04 篇末尾号段裁决注）。
// 这些值是**对外契约**：改一个数字/字母就等于换协议，老客户端与 Fork 立刻不互通。
// 本文件的作用不是"测试实现"，而是"防止有人手滑改值"——失败时先改文档并登记 00 报告，再改这里。

describe('PROTOCOL_VERSION', () => {
  it('锁死为 "1"（消息体 v 与标签 v 的唯一合法值）', () => {
    expect(PROTOCOL_VERSION).toBe('1')
  })
})

describe('EVENT_KIND 号段（03 §2.5）', () => {
  it('1001–1017 冻结段逐项锁值（v0.4.0 已上线，永不复用空号）', () => {
    expect(EVENT_KIND.DM).toBe(1001)
    expect(EVENT_KIND.GROUP).toBe(1002)
    expect(EVENT_KIND.PROFILE).toBe(1003)
    expect(EVENT_KIND.PUSH_HINT).toBe(1004)
    expect(EVENT_KIND.BACKUP).toBe(1005)
    expect(EVENT_KIND.FRIEND_REQUEST).toBe(1006)
    expect(EVENT_KIND.FRIEND_ACCEPT).toBe(1007)
    expect(EVENT_KIND.DEVICE_ANNOUNCE).toBe(1008)
    expect(EVENT_KIND.DEVICE_REVOKE).toBe(1009)
    expect(EVENT_KIND.DEVICE_GRANT).toBe(1010)   // @deprecated 但值不许动
    expect(EVENT_KIND.DEVICE_ROTATE).toBe(1011)  // @deprecated 但值不许动
    expect(EVENT_KIND.NC_CLAIM).toBe(1012)
    expect(EVENT_KIND.SELF_NOTE).toBe(1013)
    expect(EVENT_KIND.DIRECT_SIGNAL).toBe(1014)
    expect(EVENT_KIND.VERSION_BEACON).toBe(1015)
    expect(EVENT_KIND.IDENTITY_HANDOFF).toBe(1016)
    expect(EVENT_KIND.SELF_SYNC).toBe(1017)
  })

  it('1018 = CIRCLE_POST（圈子段，绝不再是 WAKE_GRANT）', () => {
    expect(EVENT_KIND.CIRCLE_POST).toBe(1018)
    expect(EVENT_KIND.CIRCLE_CHUNK).toBe(1019)
    expect(EVENT_KIND.CIRCLE_COMMENT).toBe(1020)
    expect(EVENT_KIND.CIRCLE_LIKE).toBe(1021)
    expect(EVENT_KIND.CIRCLE_TOMBSTONE).toBe(1022)
    expect(EVENT_KIND.CIRCLE_FETCH).toBe(1023)
  })

  it('1030–1037 控制+分布式段锁值（1030 撤回 / 1031-1036 恢复 / 1037 唤醒）', () => {
    expect(EVENT_KIND.MSG_RECALL).toBe(1030)
    expect(EVENT_KIND.RECOVER_REQ).toBe(1031)
    expect(EVENT_KIND.RECOVER_RES).toBe(1032)
    expect(EVENT_KIND.KEEPALIVE).toBe(1033)
    expect(EVENT_KIND.SHARD_REQ).toBe(1034)
    expect(EVENT_KIND.SHARD_RES).toBe(1035)
    expect(EVENT_KIND.SHARD).toBe(1036)
    expect(EVENT_KIND.WAKE_GRANT).toBe(1037)
  })

  it('1060–1064 社交段锁值（Lead 裁决：1018–1022 已被圈子占用，改空闲号段）', () => {
    expect(EVENT_KIND.INTRO).toBe(1060)
    expect(EVENT_KIND.AREA_CARD).toBe(1061)
    expect(EVENT_KIND.AREA_REVOKE).toBe(1062)
    expect(EVENT_KIND.HELLO).toBe(1063)
    expect(EVENT_KIND.HELLO_REPLY).toBe(1064)
  })

  it('1024–1025 圈子短视频段锁值（只增不改，1018–1023 不动）', () => {
    expect(EVENT_KIND.CIRCLE_VIDEO_MANIFEST).toBe(1024)
    expect(EVENT_KIND.CIRCLE_VIDEO_CHUNK).toBe(1025)
    // 原圈子段一个都不许动
    expect(EVENT_KIND.CIRCLE_POST).toBe(1018)
    expect(EVENT_KIND.CIRCLE_FETCH).toBe(1023)
  })

  it('1040–1044 群段锁值', () => {
    expect(EVENT_KIND.GROUP_JOIN_REQUEST).toBe(1040)
    expect(EVENT_KIND.GROUP_JOIN_DECIDE).toBe(1041)
    expect(EVENT_KIND.GROUP_DISMISS).toBe(1042)
    expect(EVENT_KIND.GROUP_META).toBe(1043)
    expect(EVENT_KIND.GROUP_NICK).toBe(1044)
  })

  it('没有撞号：所有 kind 值互不相同（1018 撞号的教训）', () => {
    const values = Object.values(EVENT_KIND)
    expect(new Set(values).size).toBe(values.length)
  })

  it('没有落在别人的段里：圈子段 1018–1023、短视频段 1024–1025、用户推送节点段 1026、控制段 1030–1039、群段 1040–1044、通话段 1050、终端转话站段 1051–1052、社交段 1060–1066', () => {
    const inRange = (v: number, lo: number, hi: number) => v >= lo && v <= hi
    const allowed = (v: number) =>
      inRange(v, 1001, 1023) || inRange(v, 1030, 1039) || inRange(v, 1040, 1044)
      || inRange(v, 1024, 1026) || inRange(v, 1050, 1052) || inRange(v, 1060, 1066)
    for (const [name, value] of Object.entries(EVENT_KIND)) {
      expect(allowed(value), `${name}=${value} 不在已登记号段内`).toBe(true)
    }
  })

  it('EVENT_KIND 被冻结：运行时改不动（防止运行期被意外改写）', () => {
    expect(Object.isFrozen(EVENT_KIND)).toBe(true)
    expect(() => { (EVENT_KIND as any).DM = 9999 }).toThrow()
    expect(EVENT_KIND.DM).toBe(1001)
  })
})

describe('EVENT_KIND 查询工具', () => {
  it('EVENT_KIND_VALUES 覆盖全部常量', () => {
    expect(EVENT_KIND_VALUES.length).toBe(Object.keys(EVENT_KIND).length)
    expect(EVENT_KIND_VALUES).toContain(1018)
    expect(EVENT_KIND_VALUES).toContain(1037)
  })

  it('isKnownKind：已登记 true，未登记 false（未知 kind 必须能安全忽略，不抛错）', () => {
    expect(isKnownKind(1001)).toBe(true)
    expect(isKnownKind(1018)).toBe(true)
    expect(isKnownKind(1037)).toBe(true)
    expect(isKnownKind(1038)).toBe(true)   // MSG-25 已读回执（1034 已被分片占用后改号）
    expect(isKnownKind(1039)).toBe(true)   // MSG_DELIVERED 投递回执
    expect(isKnownKind(1065)).toBe(true)   // 遇见媒体清单
    expect(isKnownKind(1066)).toBe(true)   // 遇见媒体分片
    expect(isKnownKind(1024)).toBe(true)   // 短视频清单（P0-3 新占用）
    expect(isKnownKind(1025)).toBe(true)   // 短视频分片
    expect(isKnownKind(1026)).toBe(true)   // 用户推送节点公告
    expect(isKnownKind(9999)).toBe(false)
    expect(isKnownKind(0)).toBe(false)
  })

  it('kindName 反向查名：未知返回 undefined 而不是抛错', () => {
    expect(kindName(1001)).toBe('DM')
    expect(kindName(1030)).toBe('MSG_RECALL')
    expect(kindName(1018)).toBe('CIRCLE_POST')
    expect(kindName(1038)).toBe('MSG_READ')
    expect(kindName(1065)).toBe('MEET_MEDIA_MANIFEST')
    expect(kindName(1039)).toBe('MSG_DELIVERED')
    expect(EVENT_KIND_NAME[1037]).toBe('WAKE_GRANT')
  })
})

describe('TAGS 命名空间（03 §2.4）', () => {
  it('核心字母 11 个，一个字母一个语义', () => {
    expect(TAGS.recipient).toBe('p')
    expect(TAGS.group).toBe('g')
    expect(TAGS.version).toBe('v')
    expect(TAGS.device).toBe('d')
    expect(TAGS.sid).toBe('sid')
    expect(TAGS.event).toBe('e')
    expect(TAGS.query).toBe('q')
    expect(TAGS.shard).toBe('s')
    expect(TAGS.claim).toBe('claim')
    expect(TAGS.ncNumber).toBe('n')
    expect(TAGS.topic).toBe('t')
    expect(CORE_TAG_KEYS.length).toBe(11)
  })

  it('扩展字母 7 个', () => {
    expect(TAGS.owner).toBe('o')
    expect(TAGS.epoch).toBe('ep')
    expect(TAGS.hash).toBe('h')
    expect(TAGS.audience).toBe('a')
    expect(TAGS.role).toBe('r')
    expect(TAGS.threshold).toBe('k')
    expect(TAGS.expire).toBe('x')
    expect(EXT_TAG_KEYS.length).toBe(7)
  })

  it('C-08 裁决：e = 事件引用，ep = 身份代数，两者绝不混用', () => {
    expect(TAGS.event).toBe('e')
    expect(TAGS.epoch).toBe('ep')
    expect(TAGS.event).not.toBe(TAGS.epoch)
    // 作废写法：以前用 ["e", epoch] 表示身份代数 —— 现在 e 只能放事件 id
    expect(TAGS.epoch).not.toBe('e')
  })

  it('1018 圈子作者用 o 不用 p（p = 最终接收者，feed 靠 authors 订阅）', () => {
    expect(TAGS.owner).toBe('o')
    expect(TAGS.owner).not.toBe(TAGS.recipient)
  })

  it('全部 tag key 互不重复（同一字母不能有两种语义）', () => {
    const values = Object.values(TAGS)
    expect(new Set(values).size).toBe(values.length)
    expect(TAG_KEYS.length).toBe(18)
  })

  it('TAGS 被冻结：运行时改不动', () => {
    expect(Object.isFrozen(TAGS)).toBe(true)
    expect(() => { (TAGS as any).recipient = 'zz' }).toThrow()
    expect(TAGS.recipient).toBe('p')
  })

  it('isKnownTag：已登记 true；未登记 false（接收侧不得据此拒收事件）', () => {
    expect(isKnownTag('p')).toBe(true)
    expect(isKnownTag('ep')).toBe(true)
    expect(isKnownTag('sid')).toBe(true)
    expect(isKnownTag('zz')).toBe(false)
    expect(isKnownTag('e ')).toBe(false)
  })
})

describe('标签读写工具', () => {
  it('tagFilter 生成 Nostr 过滤器的井号键', () => {
    expect(tagFilter(TAGS.recipient)).toBe('#p')
    expect(tagFilter(TAGS.owner)).toBe('#o')
    expect(tagFilter(TAGS.epoch)).toBe('#ep')
    expect(tagFilter(TAGS.query)).toBe('#q')
  })

  it('tagValues 取出同名标签的全部值（多片 s 标签）', () => {
    const tags = [['q', 'aa'], ['s', '1/8'], ['s', '2/8'], ['v', '1']]
    expect(tagValues(tags, TAGS.shard)).toEqual(['1/8', '2/8'])
    expect(tagValues(tags, TAGS.recipient)).toEqual([])
  })

  it('firstTag 取第一个匹配值，缺失返回 undefined', () => {
    const tags = [['p', 'me'], ['d', 'dev'], ['v', '1']]
    expect(firstTag(tags, TAGS.recipient)).toBe('me')
    expect(firstTag(tags, TAGS.device)).toBe('dev')
    expect(firstTag(tags, TAGS.group)).toBeUndefined()
  })

  it('hasTag 可只判键，也可同时比值', () => {
    const tags = [['p', 'me'], ['v', '1']]
    expect(hasTag(tags, TAGS.recipient)).toBe(true)
    expect(hasTag(tags, TAGS.recipient, 'me')).toBe(true)
    expect(hasTag(tags, TAGS.recipient, 'other')).toBe(false)
    expect(hasTag(tags, TAGS.group)).toBe(false)
  })

  it('未知 tag key 被忽略而不是报错（03 §2.4.3 第 2 条）', () => {
    const tags = [['zz', 'future'], ['p', 'me']]
    expect(firstTag(tags, TAGS.recipient)).toBe('me')
    expect(tagValues(tags, TAGS.recipient)).toEqual(['me'])
  })
})


