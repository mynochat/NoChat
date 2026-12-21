// 会话级本地偏好：置顶/免打扰。只存本机，不进协议、不进备份。
import { getKV, setKV } from './db'

export interface ConversationPrefs {
  pinned?: boolean
  muted?: boolean
}

const KEY = 'nochat:conversation-prefs'

async function readAll(): Promise<Record<string, ConversationPrefs>> {
  try {
    const v = await getKV<Record<string, ConversationPrefs>>(KEY)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch { return {} }
}

export async function getConversationPref(id: string): Promise<ConversationPrefs> {
  if (!id) return {}
  const all = await readAll()
  return all[id] || {}
}

export async function setConversationPref(id: string, patch: ConversationPrefs): Promise<void> {
  if (!id) return
  const all = await readAll()
  all[id] = { ...(all[id] || {}), ...patch }
  await setKV(KEY, all)
}

export async function listConversationPrefs(): Promise<Record<string, ConversationPrefs>> {
  return readAll()
}
