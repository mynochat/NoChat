import { describe, expect, it } from 'vitest'
import {
  CHINA_REGIONS, WORLD_COUNTRIES, REGION_ROOTS,
  areaOf, splitArea, areaShort, secondOptions, thirdOptions,
  COUNTRIES, provinceOptionsFor, cityOptionsFor, districtOptionsFor, areaOf4, splitArea4
} from '../core/meet-regions'

describe('遇见全球区域预设', () => {
  it('中国：省市区全量，杭州西湖区三级可达', () => {
    expect(CHINA_REGIONS.length).toBeGreaterThanOrEqual(31)
    const zj = CHINA_REGIONS.find(r => r.province === '浙江省')
    expect(zj).toBeTruthy()
    const hangzhou = zj!.cities.find(c => c.city === '杭州市')
    expect(hangzhou?.districts).toContain('西湖区')
    expect(secondOptions('浙江省')).toContain('杭州市')
    expect(thirdOptions('浙江省', '杭州市')).toContain('西湖区')
  })

  it('海外：美/日/俄/新加坡等国家可达，粒度只到州/城市', () => {
    const us = WORLD_COUNTRIES.find(c => c.country === '美国')
    expect(us).toBeTruthy()
    expect(us!.states.map(s => s.state)).toContain('加利福尼亚州')
    const ca = us!.states.find(s => s.state === '加利福尼亚州')!
    expect(ca.cities.length).toBeGreaterThan(0)
    expect(ca.cities.length).toBeLessThanOrEqual(12)
    const jp = WORLD_COUNTRIES.find(c => c.country === '日本')
    expect(jp!.states.map(s => s.state)).toContain('东京')
    const ru = WORLD_COUNTRIES.find(c => c.country === '俄罗斯')
    expect(ru!.states.length).toBeGreaterThan(50)
    const sg = WORLD_COUNTRIES.find(c => c.country === '新加坡')
    expect(sg!.states.length).toBeGreaterThan(0)
  })

  it('区域串只到三级；名片信息行只显示后两级', () => {
    expect(areaOf('浙江省', '杭州市', '西湖区')).toBe('浙江省-杭州市-西湖区')
    expect(areaOf('美国', '加利福尼亚州', 'Los Angeles')).toBe('美国-加利福尼亚州-Los Angeles')
    expect(splitArea('美国-加利福尼亚州-Los Angeles')).toEqual({
      root: '美国', second: '加利福尼亚州', third: 'Los Angeles'
    })
    expect(areaShort('浙江省-杭州市-西湖区')).toBe('杭州市 · 西湖区')
    expect(areaShort('美国-加利福尼亚州-Los Angeles')).toBe('加利福尼亚州 · Los Angeles')
    // 不含街道/坐标：区域串本身只拼三个字段
    const a = areaOf('浙江省', '杭州市', '西湖区')
    expect(a).not.toMatch(/街道|路|号|纬度|经度/)
  })

  it('第一级下拉覆盖中国省份 + 全球国家，去重排序', () => {
    const names = REGION_ROOTS.map(r => r.name)
    expect(new Set(names).size).toBe(names.length)
    for (const must of ['浙江省', '美国', '日本', '英国', '德国', '法国', '俄罗斯', '韩国', '印度', '巴西', '澳大利亚', '加拿大', '新加坡', '泰国']) {
      expect(names).toContain(must)
    }
    expect(names.length).toBeGreaterThan(240)
  })

  it('#1058 不出现重复的「中国」世界条目：中国走省市区中文数据，浙江第三级是中文区县不是拼音', () => {
    const names = REGION_ROOTS.map(r => r.name)
    expect(names).not.toContain('中国')
    expect(secondOptions('中国')).toEqual([])
    expect(secondOptions('浙江省')).toContain('杭州市')
    expect(thirdOptions('浙江省', '杭州市')).toContain('西湖区')
    // 世界数据里原本带的中国拼音城市不可通过世界路径访问（不会出现 Anji / Beilun）
    expect(thirdOptions('浙江省', '杭州市')).not.toContain('Anji')
    expect(secondOptions('美国')).toContain('加利福尼亚州')
  })
})
describe('#1081 国家与省份分离（4 级联动）', () => {
  it('第一级只列国家，省份/城市/区县逐级联动', () => {
    expect(COUNTRIES).toContain('中国')
    expect(COUNTRIES).toContain('美国')
    expect(COUNTRIES).not.toContain('浙江省')
    expect(provinceOptionsFor('中国')).toContain('浙江省')
    expect(provinceOptionsFor('中国')).not.toContain('美国')
    expect(provinceOptionsFor('美国')).toContain('加利福尼亚州')
    expect(cityOptionsFor('中国', '浙江省')).toContain('杭州市')
    expect(districtOptionsFor('中国', '浙江省', '杭州市')).toContain('西湖区')
    expect(cityOptionsFor('美国', '加利福尼亚州').length).toBeGreaterThan(0)
    expect(districtOptionsFor('美国', '加利福尼亚州', 'Los Angeles')).toEqual([])
  })
  it('区域串仍三段兼容并可还原 4 级', () => {
    expect(areaOf4('中国', '浙江省', '杭州市', '西湖区')).toBe('浙江省-杭州市-西湖区')
    expect(splitArea4('浙江省-杭州市-西湖区')).toEqual({ country: '中国', province: '浙江省', city: '杭州市', district: '西湖区' })
    expect(areaOf4('美国', '加利福尼亚州', 'Los Angeles', '')).toBe('美国-加利福尼亚州-Los Angeles')
    expect(splitArea4('美国-加利福尼亚州-Los Angeles')).toEqual({ country: '美国', province: '加利福尼亚州', city: 'Los Angeles', district: '' })
  })
})