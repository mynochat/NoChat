// 视频号 feed 三 Tab 端侧排序（0.8.0 P0）：纯函数，无网络/无中心推荐。
export type VideoFeedTab = 'following' | 'friends' | 'recommend'

export interface FeedVideoLike {
  q: string
  author: string
  createdAt: number
  /** 点赞者 pubkey 列表（可选：端侧已聚合的本机/互动数据） */
  likedBy?: string[]
  /** 本机点赞数（可选；推荐权重用） */
  likeCount?: number
}

export interface FeedContext {
  /** 我关注的作者 pubkey */
  follows: readonly string[]
  /** 我的好友 pubkey（用于「朋友」Tab：好友发布或赞过） */
  friends: readonly string[]
}

export interface FeedEntry<T extends FeedVideoLike> {
  video: T
  /** 朋友 Tab 的来源：哪个好友赞过（没有则为空） */
  likedByFriend?: string
}

/** 按 Tab 过滤+本地排序；输出稳定可复现。 */
export function buildVideoFeed<T extends FeedVideoLike>(items: readonly T[], tab: VideoFeedTab, ctx: FeedContext): FeedEntry<T>[] {
  const follows = new Set(ctx.follows.filter(Boolean))
  const friends = new Set(ctx.friends.filter(Boolean))
  const base = items.filter(v => v && v.q)
  if (tab === 'following') {
    return base
      .filter(v => follows.has(v.author))
      .sort((a, b) => b.createdAt - a.createdAt || a.q.localeCompare(b.q))
      .map(video => ({ video }))
  }
  if (tab === 'friends') {
    const out: FeedEntry<T>[] = []
    for (const v of base) {
      const friendLikes = (v.likedBy || []).filter(p => friends.has(p))
      if (friends.has(v.author) || friendLikes.length > 0) {
        out.push({ video: v, likedByFriend: friendLikes[0] })
      }
    }
    return out.sort((a, b) => b.video.createdAt - a.video.createdAt || a.video.q.localeCompare(b.video.q))
  }
  // 推荐：关注作者加权 + 本机点赞 + 好友赞过 + 新鲜度（全部端侧，无行为上传）
  const now = Date.now()
  const score = (v: T) => {
    const likes = Math.max(0, Number(v.likeCount || 0))
    const friendLikes = (v.likedBy || []).filter(p => friends.has(p)).length
    const ageHours = Math.max(0, (now - v.createdAt) / 3600000)
    const fresh = 1 / (1 + ageHours / 24)
    return (follows.has(v.author) ? 3 : 0) + likes + friendLikes * 2 + fresh
  }
  return base
    .map(video => ({ video, s: score(video) }))
    .sort((a, b) => b.s - a.s || b.video.createdAt - a.video.createdAt || a.video.q.localeCompare(b.video.q))
    .map(({ video }) => ({ video }))
}

/** 下一 Tab 循环（用于空态「去推荐看看」）。 */
export function nextFeedTab(tab: VideoFeedTab): VideoFeedTab {
  if (tab === 'following') return 'recommend'
  if (tab === 'friends') return 'recommend'
  return 'following'
}
