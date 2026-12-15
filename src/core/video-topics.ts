// 视频号话题解析（0.8.0 P0 · D7 TAG 规则）：统一出口，避免各处手写截取。
export const VIDEO_TOPIC_MAX = 5
export const VIDEO_TOPIC_LEN_MAX = 20

/** 过滤掉空串、纯符号/空白、零宽字符后，按码点截断。 */
function cleanTopic(raw: string): string {
  const stripped = String(raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  if (!stripped) return ''
  if (!/[\p{L}\p{N}\p{Script=Han}]/u.test(stripped)) return ''
  const cps = Array.from(stripped)
  return cps.slice(0, VIDEO_TOPIC_LEN_MAX).join('')
}

/** 从文案提取 #话题：去重、最多 5 个、每个 ≤20 码点；仅用于 public 文案派生。 */
export function parseTopics(caption: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const re = /#([^\s#，。,.!?！？、；;:："'“”‘’()（）\[\]【】]+)/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(String(caption || ''))) !== null) {
    const t = cleanTopic(m[1])
    if (!t) continue
    const key = t.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
    if (out.length >= VIDEO_TOPIC_MAX) break
  }
  return out
}
