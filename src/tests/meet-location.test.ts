import { describe, it, expect, afterEach, vi } from 'vitest'
import { coarseAreaFromReverse, locateCurrentArea } from '../core/meet-location'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('遇见定位', () => {
  it('把反向地理编码结果收敛为预设四级区域，且不携带坐标', () => {
    const area = coarseAreaFromReverse({
      countryName: '中国',
      principalSubdivision: '浙江省',
      city: '杭州市',
      district: '西湖区',
    })

    expect(area.country).toBe('中国')
    expect(area.province).toBe('浙江省')
    expect(area.city).toBe('杭州市')
    expect(area.district).toBe('西湖区')
    expect(area.area).toBe('浙江省-杭州市-西湖区')
    expect(JSON.stringify(area)).not.toContain('latitude')
    expect(JSON.stringify(area)).not.toContain('longitude')
  })

  it('读取设备定位后只返回粗略地区，不把经纬度写进结果', async () => {
    const getPosition = vi.fn((success: PositionCallback) => {
      success({ coords: { latitude: 30.25, longitude: 120.15 }, timestamp: Date.now() } as GeolocationPosition)
    })
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: getPosition } })
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        countryName: '中国',
        principalSubdivision: '浙江省',
        city: '杭州市',
        district: '西湖区',
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const area = await locateCurrentArea()

    expect(getPosition).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(area.area).toBe('浙江省-杭州市-西湖区')
    expect(JSON.stringify(area)).not.toContain('30.25')
    expect(JSON.stringify(area)).not.toContain('120.15')
  })
})
