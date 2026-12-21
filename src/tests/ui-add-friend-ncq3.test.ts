// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, sign } from '../core/crypto'
import { profileCanonical } from '../core/events'
import { encodeCardCompact3, makeCompactCardUrl3 } from '../core/spread'
import type { IdentityKeys, Profile } from '../core/types'
import { i18n } from '../i18n'

vi.mock('../stores/app', () => ({
  useAppStore: () => ({
    myPub: 'me-pub', SELF_CONV: 'self', contactList: [], groupList: [],
    refresh: vi.fn(async () => {}),
    resolveNCNumber: vi.fn(async () => null),
    sendFriendRequest: vi.fn(async () => ({ pubkey: 'p1' })),
  })
}))
import AddFriendNoView from '../views/AddFriendNoView.vue'

async function signedJson(id: IdentityKeys, name: string): Promise<string> {
  const p: Profile = {
    pubkey: id.edPubHex, xpub: id.xPubHex, displayName: name, realName: '',
    avatar: '', bio: '', sig: '', updatedAt: Date.now()
  }
  p.sig = await sign(id.edSeedHex, profileCanonical(p))
  return JSON.stringify({ p, ts: Date.now() })
}

async function mountPage(query = '') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/add-friend/no', component: AddFriendNoView },
      { path: '/:p(.*)*', component: { template: '<div/>' } },
    ],
  })
  await router.push('/add-friend/no' + query)
  await router.isReady()
  const w = mount(AddFriendNoView, { global: { plugins: [router, i18n] } })
  await flushPromises()
  return { w, router }
}

describe('添加好友 · NCQ3 短码兼容', () => {
  it("输入框粘贴 NCQ3 直接解析为好友名片", async () => {
    const id = await deriveIdentity(randomSeed())
    const code = encodeCardCompact3(await signedJson(id, '短码好友'))
    const { w } = await mountPage()
    await w.find('.nc-addno__input').setValue(code)
    await w.find('.nc-btn--primary').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('短码好友')
    w.unmount()
  })

  it("系统相机打开的 ?add=NCQ3 链接也能进入添加流程", async () => {
    const id = await deriveIdentity(randomSeed())
    const json = await signedJson(id, '相机好友')
    const url = makeCompactCardUrl3('https://mynochat.github.io/NoChat/', json)
    const code = url.slice(url.indexOf('?add=') + 5)
    const { w } = await mountPage('?add=' + encodeURIComponent(code))
    await flushPromises()
    expect(w.text()).toContain('相机好友')
    w.unmount()
  })
})
