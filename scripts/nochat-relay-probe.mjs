#!/usr/bin/env node
// 按当前运行种子全量探测：WSS 握手 + REQ/EOSE 或 EVENT 回帧 + EVENT 写入 OK 回帧。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const seedPath = process.argv[2] || 'public/relay-seed.json'
const seed = JSON.parse(readFileSync(resolve(seedPath), 'utf8'))
const urls = Array.isArray(seed.urls) ? seed.urls : []
const OPEN_TIMEOUT = 8000
const FRAME_TIMEOUT = 6000

async function probe(url) {
  const t0 = Date.now()
  let ws
  let done = false
  let openTimer, frameTimer
  let readDone = false
  let openMs = 0
  let readMs = 0
  let readFrame = ''
  const finish = (extra) => {
    if (done) return
    done = true
    clearTimeout(openTimer)
    clearTimeout(frameTimer)
    try { if (ws && (ws.readyState === 0 || ws.readyState === 1)) ws.close() } catch {}
    resolve({ url, openMs, readMs, readFrame, ...extra })
  }
  return await new Promise((resolve) => {
    try { ws = new WebSocket(url) } catch (e) { finish({ okRead: false, okWrite: false, stage: 'construct', detail: String(e?.message || e) }); return }
    openTimer = setTimeout(() => finish({ okRead: false, okWrite: false, stage: 'open', detail: `握手超时 ${OPEN_TIMEOUT}ms` }), OPEN_TIMEOUT)
    ws.onclose = () => finish({ okRead: readDone, okWrite: false, stage: readDone ? 'write-close' : 'open-close', detail: `连接关闭（${Date.now() - t0}ms）` })
    ws.onerror = () => {}
    ws.onopen = () => {
      openMs = Date.now() - t0
      clearTimeout(openTimer)
      try { ws.send(JSON.stringify(['REQ', 'nochat-probe', { kinds: [1], limit: 1 }])) } catch (e) { finish({ okRead: false, okWrite: false, stage: 'req-send', detail: String(e?.message || e) }); return }
      frameTimer = setTimeout(() => finish({ okRead: false, okWrite: false, stage: 'read', detail: `REQ 无 EVENT/EOSE ${FRAME_TIMEOUT}ms` }), FRAME_TIMEOUT)
    }
    ws.onmessage = (m) => {
      let arr
      try { arr = JSON.parse(m.data) } catch { return }
      if (!Array.isArray(arr)) return
      const kind = String(arr[0] ?? '')
      if (!readDone) {
        if (kind === 'EVENT' || kind === 'EOSE') {
          readDone = true
          readMs = Date.now() - t0
          readFrame = kind
          clearTimeout(frameTimer)
          const bogus = { id: 'a'.repeat(64), pubkey: 'b'.repeat(64), created_at: Math.floor(Date.now() / 1000), kind: 1, tags: [], content: 'probe', sig: 'c'.repeat(128) }
          try { ws.send(JSON.stringify(['EVENT', bogus])) } catch (e) { finish({ okRead: true, okWrite: false, stage: 'event-send', detail: String(e?.message || e) }); return }
          frameTimer = setTimeout(() => finish({ okRead: true, okWrite: false, stage: 'write', detail: `EVENT 无 OK ${FRAME_TIMEOUT}ms` }), FRAME_TIMEOUT)
        }
        return
      }
      if (kind === 'OK') {
        finish({ okRead: true, okWrite: true, stage: 'ok', detail: `OK ${String(arr[2])} ${String(arr[3] ?? '').slice(0, 80)}`, writeMs: Date.now() - t0 })
      }
    }
  })
}

async function pool(items, worker, n) {
  const out = []
  let i = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await worker(items[idx]) }
  }))
  return out
}

const results = await pool(urls, async (u) => {
  const r = await probe(u)
  console.error(`${r.okRead && r.okWrite ? '[FULL]' : r.okRead ? '[READ]' : '[DEAD]'} ${u} open=${r.openMs}ms read=${r.readMs}ms ${r.detail || ''}`)
  return r
}, 8)

const full = results.filter(r => r.okRead && r.okWrite)
const read = results.filter(r => r.okRead && !r.okWrite)
const dead = results.filter(r => !r.okRead)
console.log('\n===== 当前运行种子全量探测 =====')
console.log(`FULL ${full.length} / READ ${read.length} / DEAD ${dead.length}`)
for (const r of full.sort((a,b)=>a.readMs-b.readMs)) console.log(`FULL ${r.url} open=${r.openMs} read=${r.readMs} write=${r.writeMs} ${r.detail}`)
for (const r of read) console.log(`READ ${r.url} open=${r.openMs} read=${r.readMs} ${r.detail}`)
for (const r of dead) console.log(`DEAD ${r.url} ${r.detail}`)
console.log('\nRESULT-JSON ' + JSON.stringify({ at: new Date().toISOString(), full, read, dead }))
