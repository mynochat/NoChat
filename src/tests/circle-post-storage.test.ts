import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// #1047：圈子图片发不出/刷新丢图——本机帖子（含图片 dataUrl）改存 IndexedDB，不再受 localStorage 5MB 配额限制。
describe('圈子本机动态存储（#1047）', () => {
  const post = readFileSync('src/views/CirclePostView.vue', 'utf8')
  const view = readFileSync('src/views/CircleView.vue', 'utf8')
  it('发布页保存走 IndexedDB setKV 且 await，失败才提示保存失败', () => {
    expect(post).toContain("const LOCAL_KEY = 'circle-posts-local'")
    expect(post).toContain('await setKV(LOCAL_KEY')
    expect(post).toContain('await saveMine(')
    expect(post).toContain("localStorage.setItem(POSTS_KEY") // 仅 IndexedDB 失败时的缩略图降级
  })
  it('动态页优先从 IndexedDB 读回（含图片），并兼容旧 localStorage 缓存', () => {
    expect(view).toContain('await getKV<CirclePost[]>(LOCAL_KEY)')
    expect(view).toContain('await readMine()')
    expect(view).toContain('localStorage.getItem(POSTS_KEY)')
  })
  it('本机带图动态与 core 回显按 作者|正文 去重（不再因图片数不同重复两条）', () => {
    expect(view).toContain('${p.owner}|${p.text}`')
    expect(view).not.toContain('${p.owner}|${p.text}|${p.imgs.length}')
  })
})
describe('自己发的圈子动态可修改/删除（#1057）', () => {
  it('发布带 q、编辑/删除按钮、tombstone 1022 调用', () => {
    const post = readFileSync('src/views/CirclePostView.vue', 'utf8')
    const view = readFileSync('src/views/CircleView.vue', 'utf8')
    expect(post).toContain('saveMine(body, pics, q, {')
    expect(view).toContain('async function deleteMyPost')
    expect(view).toContain('async function saveEdit')
    expect(view).toContain('tombstoneCirclePost')
    expect(view).toContain('c-mytools')
    expect(view).toContain('c-editbox')
  })
})
describe('已删动态不被 relay 回显复活（§四-14）', () => {
  it('core saveLocalPost 对本机已墓碑的动态保留 deleted/rev，不被重新拼回的副本覆盖', () => {
    const core = readFileSync('src/core/circle.ts', 'utf8')
    expect(core).toContain('if (old.deleted && (post.rev || 0) <= (old.rev || 0)) post = { ...post, deleted: true, rev: old.rev }')
    expect(core).toContain('.filter(p => !p.deleted)')
  })
})
describe('朋友端圈子互动回显（1020/1021/1022）', () => {
  it('core 提供 fetchCircleInteractions；CircleView 过滤已删并回显、CircleDetailView 展示远端赞/评论', () => {
    const core = readFileSync('src/core/circle.ts', 'utf8')
    const view = readFileSync('src/views/CircleView.vue', 'utf8')
    const detail = readFileSync('src/views/CircleDetailView.vue', 'utf8')
    expect(core).toContain('export async function fetchCircleInteractions')
    expect(core).toContain('EVENT_KIND.CIRCLE_TOMBSTONE')
    expect(view).toContain('if (act?.deleted) continue')
    expect(detail).toContain('fetchCircleInteractions([probe])')
    expect(detail).toContain('remoteLikes.value = act.likes')
  })
})
describe('圈子详情页读本机动态（#1068）', () => {
  it('CircleDetailView 从 IndexedDB circle-posts-local 读（兼容旧 localStorage），并支持本机帖 q 评论/点赞', () => {
    const d = readFileSync('src/views/CircleDetailView.vue', 'utf8')
    expect(d).toContain('await getKV<CirclePost[]>(LOCAL_KEY)')
    expect(d).toContain('(await readList()).find')
    expect(d).toContain('if (p.q) return p.q')
  })
})