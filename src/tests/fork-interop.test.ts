import { describe, it, expect } from 'vitest'
import { randomSeed } from '../core/mnemonic'
import { deriveIdentity, encryptFor, decryptFrom, sign, verify } from '../core/crypto'
import { profileCanonical } from '../core/events'
import { inviteUrl } from '../core/config'
import { createClaim } from '../core/handoff'

// 老板诉求：「任何其他用户 fork 我的仓库后，只要底层一样，我们所有用户都可能互相添加。」
// 证明：署名名片与加好友握手里没有任何「部署地址」字段——不同 origin（GitHub / fork / 离线种子）
// 生成的内容完全同构，跨镜像可互加。
describe('fork 互通 · 不同部署地址的用户可互相添加', () => {
  const mkCard = async (k: any, name: string) => {
    const p: any = {
      pubkey: k.edPubHex, xpub: k.xPubHex, displayName: name,
      realName: '', avatar: '', bio: '', sig: '', updatedAt: 123
    }
    p.sig = await sign(k.edSeedHex, profileCanonical(p))
    return p
  }

  it('不同 origin 的邀请码载荷同构，都只含签名名片、不含部署地址', () => {
    const cardA = { pubkey: 'PUB_A', xpub: 'XPUB_A', displayName: '小王' }
    const urlGitHub = inviteUrl(JSON.stringify(cardA), 'https://mynochat.github.io/NoChat/')
    const urlFork = inviteUrl(JSON.stringify(cardA), 'https://fork-user.pages.dev/nc/')
    const urlSeed = inviteUrl(JSON.stringify(cardA), 'file:///C:/alice/nochat-seed.html')
    // 三条链接各自指向不同部署，但 ?c= 里的名片载荷一模一样
    const payload = (u: string) => new URLSearchParams(u.split('?')[1].split('#')[0]).get('c')
    expect(payload(urlGitHub)).toBe(payload(urlFork))
    expect(payload(urlFork)).toBe(payload(urlSeed))
    // 链接里的域名不同；名片本身不含任何域名
    expect(urlGitHub).not.toBe(urlFork)
    expect(payload(urlGitHub)).not.toMatch(/https?:|github|pages\.dev|file:/)
  })

  it('跨 fork 握手：A(GitHub) 发请求 → B(fork) 解密并验签通过', async () => {
    const A = await deriveIdentity(randomSeed()) // 假设 A 在 GitHub 主站
    const B = await deriveIdentity(randomSeed()) // 假设 B 在别人的 fork
    const cardA = await mkCard(A, 'GitHub小王')
    const cardB = await mkCard(B, 'Fork老张')

    // A 在自己的部署上，把带名片的请求加密给 B
    const cipher = await encryptFor(cardB.xpub, JSON.stringify({ card: cardA, greeting: '加个好友' }))
    // B 在自己的 fork 上解开——部署地址完全不参与
    const plain = JSON.parse(await decryptFrom(B.xSeedHex, cipher))
    expect(await verify(plain.card.pubkey, plain.card.sig, profileCanonical(plain.card))).toBe(true)
    expect(plain.card.pubkey).toBe(A.edPubHex)
    expect(plain.greeting).toBe('加个好友')
  })

  it('添加设备码在不同部署上产物同构（一次性 session 在片段，域名各不相同）', async () => {
    const a = (await createClaim('https://github-host/')).url
    const b = (await createClaim('https://fork-host/')).url
    const frag = (u: string) => u.split('#')[1]
    // 片段里都只有路由 + 一次性 session + 临时 xPub，不含任何部署地址
    expect(frag(a)).toMatch(/^\/add-device\?s=[^&]+&x=[^&]+$/)
    expect(frag(b)).toMatch(/^\/add-device\?s=[^&]+&x=[^&]+$/)
    expect(frag(a).split('?')[0]).toBe(frag(b).split('?')[0]) // 路由同构
    expect(frag(a)).not.toContain('github-host')
    expect(frag(b)).not.toContain('fork-host')
    expect(a.split('#')[0]).not.toBe(b.split('#')[0]) // 域名不同
  })
})
