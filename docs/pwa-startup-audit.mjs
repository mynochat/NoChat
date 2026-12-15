#!/usr/bin/env node
// PWA 启动性能审计（0.8.0 启动性能门禁）：白屏计时 + 首屏时刻 + 启动期请求瀑布 + reload 检测
// 单场景单模式运行（稳）：node docs/pwa-startup-audit.mjs --base http://localhost:4173 --out out \
//   --scenario brand --mode first [--profile <dir>] [--port 9460]
//   --mode first：全新 profile（无 SW/无缓存，冷 HTTP）
//   --mode pwa  ：复用 --profile（该 profile 已由 first 跑过、SW 已安装）→ 已装 PWA 冷启动
// 只读：Edge headless + CDP；不改源码/仓库产物。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const args = process.argv.slice(2)
const arg = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d }
const BASE = arg('base', 'http://localhost:4173').replace(/\/$/, '')
const OUT = path.resolve(arg('out', 'docs/pwa-audit-out'))
const PORT = Number(arg('port', '9460'))
const EDGE = arg('edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
const SCENARIO = arg('scenario', 'brand')
const MODE = arg('mode', 'first')
const STANDALONE = args.includes('--standalone') // 模拟「已安装 PWA」窗口（display-mode: standalone），否则 purgeOnFreshBrowserSession 会清掉 SW/缓存
let PROFILE = arg('profile', '')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const ROUTES = {
  brand: '/',
  install: '/#/install',
  'add-device': '/#/add-device',
  app: '/#/messages'
}
if (!ROUTES[SCENARIO]) { console.error('unknown scenario', SCENARIO); process.exit(2) }
if (MODE === 'first' && !PROFILE) PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-audit-' + SCENARIO + '-'))
if (MODE === 'pwa' && !PROFILE) { console.error('pwa mode needs --profile'); process.exit(2) }
const TAG = SCENARIO + '-' + MODE
fs.mkdirSync(OUT, { recursive: true })

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data)
      if (m.id) { const p = this.pending.get(m.id); if (p) { clearTimeout(p.timer); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result) } }
      else this.events.push(m)
    })
  }
  send(method, params = {}, timeoutMs = 15000) {
    const id = ++this.id
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error('CDP timeout ' + method)) }, timeoutMs)
      this.pending.set(id, { resolve: res, reject: rej, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error')
    return r.result?.value
  }
}

async function main() {
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=412,915', 'about:blank'], { stdio: 'ignore' })
  let target = null
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250)
    try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = j.find(x => x.type === 'page') } catch {}
  }
  if (!target) throw new Error('CDP target not ready')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await Promise.race([new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) }), sleep(10000).then(() => { throw new Error('ws open timeout') })])
  const cdp = new CDP(ws)
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable'); await cdp.send('Log.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true })
  if (STANDALONE) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      try { const orig = window.matchMedia.bind(window); window.matchMedia = (q) => { const s = String(q); if (s.includes('display-mode: standalone') || s.includes('display-mode: fullscreen')) return { matches: true, media: s, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){} }; return orig(q) }; } catch {}
      try { Object.defineProperty(navigator, 'standalone', { get: () => true }); } catch {}
    })()` })
  }

  const url = BASE + ROUTES[SCENARIO]
  const t0 = Date.now()
  await cdp.send('Page.navigate', { url })
  const samples = []
  const shotAt = [0, 100, 300, 500, 1000, 2000]
  let shotIdx = 0, nextSample = 0
  while (Date.now() - t0 < 3500) {
    const t = Date.now() - t0
    while (shotIdx < shotAt.length && t >= shotAt[shotIdx]) {
      try { const s = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, `${TAG}-t${shotAt[shotIdx]}.png`), Buffer.from(s.data, 'base64')) } catch {}
      shotIdx++
    }
    if (t >= nextSample) {
      try {
        const st = await cdp.eval(`(() => { const a = document.getElementById('app'); return { textLen: (document.body?.innerText || '').trim().length, appChildren: a ? a.children.length : -1, head: (document.body?.innerText || '').trim().slice(0, 30), hash: location.hash, ready: document.readyState } })()`)
        samples.push({ t, ...st })
      } catch { samples.push({ t, error: true }) }
      nextSample += 50
    }
    await sleep(25)
  }
  const perf = await cdp.eval(`(() => {
    const paints = performance.getEntriesByType('paint').map(p => ({ name: p.name, t: Math.round(p.startTime) }))
    const nav = performance.getEntriesByType('navigation')[0] || {}
    const res = performance.getEntriesByType('resource')
    const lcp = (performance.getEntriesByType('largest-contentful-paint') || []).slice(-1)[0]
    const sw = ('serviceWorker' in navigator) ? { controller: !!navigator.serviceWorker.controller } : null
    return {
      paints, fcp: paints.find(p => p.name === 'first-contentful-paint')?.t ?? null,
      lcp: lcp ? Math.round(lcp.startTime) : null,
      domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0), load: Math.round(nav.loadEventEnd || 0),
      responseEnd: Math.round(nav.responseEnd || 0), transferSize: nav.transferSize || 0,
      resources: res.length, resTransfer: res.reduce((s, r) => s + (r.transferSize || 0), 0), sw
    }
  })()`)
  perf.caches = await cdp.eval(`(async () => { try { const ks = await caches.keys(); const out = {}; for (const k of ks) { const c = await caches.open(k); const rs = await c.keys(); out[k] = rs.length } return out } catch (e) { return { error: String(e) } } })()`)
  let swWait = null
  if (STANDALONE) {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      try {
        swWait = await cdp.eval(`(async () => { const reg = await navigator.serviceWorker.getRegistration(); const ks = await caches.keys(); let n = 0; for (const k of ks) n += (await (await caches.open(k)).keys()).length; return { reg: !!reg, active: !!reg?.active, controlled: !!navigator.serviceWorker.controller, caches: ks.length, entries: n } })()`)
        if (swWait.active && swWait.entries > 0) break
      } catch {}
      await sleep(1000)
    }
  }
  const errors = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown').length
  const logErrors = cdp.events.filter(e => e.method === 'Log.entryAdded' && e.params.entry.level === 'error').length
  const docs = cdp.events.filter(e => e.method === 'Network.requestWillBeSent' && e.params.type === 'Document').length
  const requests = cdp.events.filter(e => e.method === 'Network.requestWillBeSent').map(e => {
    const id = e.params.requestId
    const resp = cdp.events.find(x => x.method === 'Network.responseReceived' && x.params.requestId === id)
    const fin = cdp.events.find(x => x.method === 'Network.loadingFinished' && x.params.requestId === id)
    const fail = cdp.events.find(x => x.method === 'Network.loadingFailed' && x.params.requestId === id)
    return { url: e.params.request.url, type: e.params.type, method: e.params.request.method, start: Math.round(e.params.timestamp * 1000), status: resp?.params.response.status ?? null, size: fin?.params.encodedDataLength ?? 0, failed: fail ? (fail.params.errorText || true) : false }
  })
  let lastWhite = 0
  for (const s of samples) if (!(s.textLen > 0)) lastWhite = s.t
  const first = samples.find(s => s.textLen > 0)
  const result = {
    tag: TAG, url, scenario: SCENARIO, mode: MODE, standalone: STANDALONE, profile: PROFILE, time: new Date().toISOString(),
    firstVisibleAt: first ? first.t : null, whiteUntilMs: lastWhite,
    perf, swWait, errors, logErrors, documentRequests: docs, requests, samples
  }
  fs.writeFileSync(path.join(OUT, TAG + (STANDALONE ? '-sa' : '') + '.json'), JSON.stringify(result, null, 1))
  console.log(TAG, STANDALONE ? '(standalone)' : '', 'visible=', result.firstVisibleAt, 'whiteUntil=', lastWhite, 'fcp=', perf.fcp, 'dcl=', perf.domContentLoaded, 'load=', perf.load, 'reqs=', requests.length, 'docs=', docs, 'errors=', errors, 'sw=', JSON.stringify(perf.sw), 'caches=', JSON.stringify(perf.caches), 'swWait=', JSON.stringify(swWait))
  try { ws.close() } catch {}
  edge.kill()
  process.exit(0)
}
main().catch(e => { console.error('AUDIT_ERR', e.message); process.exit(1) })
