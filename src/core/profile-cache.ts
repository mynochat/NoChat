// 本机资料快照：名字/头像这类每次界面都要用的信息先读本地，网络只做后续校正。
// 分布式口径：每个用户自己就是自己资料的第一分发点，不能等 relay 回包才显示。
import { getKV, setKV } from './db'
import type { Profile } from './types'

const KEY = 'nochat:my-profile-snapshot'

export interface MyProfileSnapshot {
  displayName: string
  avatar: string
  bio?: string
  ts: number
}

export async function saveMyProfileSnapshot(p: Pick<Profile, 'displayName' | 'avatar' | 'bio'>): Promise<void> {
  await setKV(KEY, {
    displayName: String(p.displayName || ''),
    avatar: String(p.avatar || ''),
    bio: String(p.bio || ''),
    ts: Date.now()
  } satisfies MyProfileSnapshot)
}

export async function readMyProfileSnapshot(): Promise<MyProfileSnapshot | null> {
  try {
    const v = await getKV<MyProfileSnapshot>(KEY)
    if (!v || typeof v !== 'object') return null
    return {
      displayName: String(v.displayName || ''),
      avatar: String(v.avatar || ''),
      bio: String(v.bio || ''),
      ts: Number(v.ts) || 0
    }
  } catch { return null }
}
