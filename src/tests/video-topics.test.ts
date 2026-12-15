import { describe, it, expect } from 'vitest'
import { parseTopics, VIDEO_TOPIC_MAX, VIDEO_TOPIC_LEN_MAX } from '../core/video-topics'
import { VIDEO_CAPTION_MAX } from '../core/circle-video'

describe('视频号话题解析（0.8.0 P0 · D7 TAG）', () => {
  it('常量口径：话题最多 5 个、每个 20 码点、文案上限 1000', () => {
    expect(VIDEO_TOPIC_MAX).toBe(5)
    expect(VIDEO_TOPIC_LEN_MAX).toBe(20)
    expect(VIDEO_CAPTION_MAX).toBe(1000)
  })
  it('提取 #话题，去重（大小写不敏感），最多 5 个', () => {
    expect(parseTopics('周末 #爬山 #云海 #爬山 #Hiking #hiking #日出 #星空 #咖啡馆 #第6个')).toEqual(['爬山', '云海', 'Hiking', '日出', '星空'])
  })
  it('每个话题按码点截断到 20；过滤空/纯符号/零宽', () => {
    const long = '一二三四五六七八九十十一十二十三十四十五十六十七十八十九二十'
    const t = parseTopics(`#${long} #!!! #$$$ #\u200B\u200B #正常`)
    expect(t).toEqual(['一二三四五六七八九十十一十二十三十四十五', '正常'])
  })
  it('无话题返回空数组', () => {
    expect(parseTopics('普通文案，没有井号 # 单独符号')).toEqual([])
  })
})

