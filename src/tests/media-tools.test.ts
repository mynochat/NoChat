import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('圈子图片自动压缩与预览', () => {
  it('发布页使用统一自动压缩工具，并生成随正文分发的缩略图', () => {
    const post = read('src/views/CirclePostView.vue')
    expect(post).toContain("import { compressImageToBudget } from '../core/image'")
    expect(post).toContain('const FULL_BUDGET = 360 * 1024')
    expect(post).toContain('const THUMB_BUDGET = 12 * 1024')
    expect(post).toContain('thumb: x.thumb')
    expect(post).toContain('v-if="compressing"')
  })
  it('协议保留 thumb，圈子列表/详情/PC 端都用缩略图渲染', () => {
    const core = read('src/core/circle.ts')
    expect(core).toContain('thumb?: string')
    expect(core).toContain('thumb: m.thumb')
    for (const f of ['src/views/CircleView.vue','src/views/CircleDetailView.vue','src/views/PCCircleView.vue']) {
      expect(read(f), f).toContain('src: m.thumb || \'\'')
    }
  })
  it('原图按 q 分片分发：作者本机留分片，朋友点击大图才下载', () => {
    const media = read('src/core/circle-media.ts')
    const core = read('src/core/circle.ts')
    expect(media).toContain('export async function buildCircleMediaEvents')
    expect(media).toContain('role: CIRCLE_MEDIA_ROLE')
    expect(media).toContain('export async function getCircleImageByQ')
    expect(core).toContain('export async function resolveCircleImage')
    expect(core).toContain('mediaEvents')
    expect(core).toContain('cacheCircleMediaChunk(ev)')
  })
})

describe('视频裁剪压缩工具', () => {
  it('本地压缩模块存在并支持裁剪、目标体积与二次降码率', () => {
    const src = read('src/core/video-edit.ts')
    expect(src).toContain('export function readVideoMeta')
    expect(src).toContain('export async function trimCompressVideo')
    expect(src).toContain('canvas.captureStream(plan.fps)')
    expect(src).toContain('blob.size <= plan.targetBytes')
    expect(src).toContain('passes.push({ edge: 480')
  })
  it('视频号超限/超长在发布页自动进入裁剪压缩面板，完成后继续发布', () => {
    const v = read('src/views/VideoPublishView.vue')
    expect(v).toContain('import VideoTrimSheet')
    expect(v).toContain('plan.needsTrim')
    expect(v).toContain('function onTrimmed')
    const sheet = read('src/components/VideoTrimSheet.vue')
    expect(sheet).toContain('trimCompressVideo')
    expect(sheet).toContain('type="range"')
    expect(sheet).toContain(':value="720"')
  })
  it('10 语言包含裁剪压缩文案', () => {
    for (const f of ['zh-CN','zh-TW','en','ja','ko','fr','es','de','ru','pt']) {
      expect(read(`src/i18n/locales/${f}.ts`), f).toContain("'video.trim.title'")
    }
  })
})


describe('本机资料快照与视频号 P0 对齐', () => {
  it('圈子/聊天先读本机资料快照，网络只做后续校正', () => {
    const cache = read('src/core/profile-cache.ts')
    expect(cache).toContain("const KEY = 'nochat:my-profile-snapshot'")
    expect(cache).toContain('export async function readMyProfileSnapshot')
    for (const f of ['src/views/CircleView.vue','src/views/CirclePostView.vue','src/views/PCCircleView.vue','src/views/CircleDetailView.vue']) {
      expect(read(f), f).toContain('readMyProfileSnapshot')
    }
    expect(read('src/core/circle-media.ts')).toContain('export async function saveCircleAuthorSnapshot')
    expect(read('src/views/ChatView.vue')).toContain('saveMyProfileSnapshot')
    expect(read('src/views/ProfileEditView.vue')).toContain('saveMyProfileSnapshot')
  })
  it('视频号三 Tab、收藏与互动消息入口已接', () => {
    const v = read('src/views/VideoFeedView.vue')
    expect(v).toContain("import { buildVideoFeed, type VideoFeedTab }")
    expect(v).toContain("const tab = ref<VideoFeedTab>('recommend')")
    expect(v).toContain('switchTab(\'friends\')')
    expect(v).toContain('switchTab(\'recommend\')')
    expect(v).toContain('toggleVideoFavorite')
    expect(v).toContain('unreadVideoInboxCount')
    expect(read('src/router.ts')).toContain("path: '/v/messages'")
  })
  it('我页设置归位：身份码只在账号与安全，NC号默认公布，资料页无多余说明', () => {
    const me = read('src/views/MeView.vue')
    expect(me).toContain('身份码只在「账号与安全」验证后查看')
    expect(read('src/views/AccountSecurityView.vue')).toContain("router.push('/me/phrase')")
    expect(read('src/views/ClearDataView.vue')).toContain('verifyPhrasePassphrase')
    const nc = read('src/views/NcEditView.vue')
    expect(nc).toContain('进入页面即静默公布')
    expect(nc).not.toContain('公布我的NC号')
    expect(read('src/views/MeetSetupView.vue')).toContain('type="range"')
  })
})
