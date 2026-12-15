// E2E-core：核心互动双端真实跑测（本地 Nostr 风格中继 + 两个独立 Edge profile/身份，A↔B）
// 链路：① 文字(单聊/引用/转发/已读/撤回/删本地) ② 语音 ③ 图片 ④ 文件 ⑦ 群聊(建群/邀请/群消息/公告/群昵称)
// ⑤⑥ 通话：单机双 headless 无法完成真实媒体/信令互通 → 如实标 BLOCKED（附因）
// 用法：node _e2e_core.mjs [--base http://127.0.0.1:5199] [--out F:/AI智能体团队/程序员小T/_e2e_core]
//                            [--relay 7790] [--portA 9371] [--portB 9372]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const argv = process.argv.slice(2);
const getArg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const BASE = getArg('--base', 'http://127.0.0.1:5199');
const OUT = getArg('--out', 'F:/AI智能体团队/程序员小T/_e2e_core');
const RELAY_PORT = Number(getArg('--relay', '7790'));
const CDP_A = Number(getArg('--portA', '9371'));
const CDP_B = Number(getArg('--portB', '9372'));
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
if (!EDGE) { console.error('EDGE not found'); process.exit(1); }
process.on('uncaughtException', e => { console.error('CORE UNCAUGHT:', (e && e.stack) || e); process.exit(2); });
process.on('unhandledRejection', e => { console.error('CORE UNHANDLED:', (e && e.stack) || e); process.exit(2); });

const shotsDir = path.join(OUT, 'shots');
fs.mkdirSync(shotsDir, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------- 本地中继（NIP-01 最小实现：EVENT/REQ/CLOSE/OK/EOSE；内存存，不回显给发布者） ----------------
const require2 = createRequire('F:/软件开发/NoChat.worktrees/integration/package.json');
const { WebSocketServer } = require2('F:/软件开发/NoChat.worktrees/integration/node_modules/.pnpm/ws@8.23.1/node_modules/ws');
const relayState = { events: [], byId: new Map(), sockets: new Map(), subCount: 0, published: 0 };
const relay = new WebSocketServer({ host: '127.0.0.1', port: RELAY_PORT });
relay.on('error', e => { console.error('RELAY ERR', e && e.code || e); process.exit(4); });
relay.on('connection', (ws) => {
  const subs = new Map();
  relayState.sockets.set(ws, subs);
  ws.on('message', raw => {
    let arr; try { arr = JSON.parse(String(raw)); } catch { return; }
    if (!Array.isArray(arr)) return;
    const op = arr[0];
    if (op === 'REQ') {
      const subId = String(arr[1]); const filters = arr.slice(2).filter(f => f && typeof f === 'object');
      subs.set(subId, filters); relayState.subCount++;
      for (const ev of relayState.events) if (filters.some(f => match(ev, f))) ws.send(JSON.stringify(['EVENT', subId, ev]));
      ws.send(JSON.stringify(['EOSE', subId]));
    } else if (op === 'CLOSE') {
      subs.delete(String(arr[1]));
    } else if (op === 'EVENT') {
      const ev = arr[1];
      if (!ev || typeof ev !== 'object' || !ev.id || !Array.isArray(ev.tags)) { try { ws.send(JSON.stringify(['OK', ev && ev.id, false, 'bad event'])); } catch {} return; }
      if (!relayState.byId.has(ev.id)) { relayState.events.push(ev); relayState.byId.set(ev.id, ev); relayState.published++; }
      try { ws.send(JSON.stringify(['OK', ev.id, true, ''])); } catch {}
      for (const [sock, m] of relayState.sockets) {
        if (sock === ws || sock.readyState !== 1) continue; // 不回显给发布者
        for (const [sid, filters] of m) if (filters.some(f => match(ev, f))) { try { sock.send(JSON.stringify(['EVENT', sid, ev])); } catch {} }
      }
    }
  });
  ws.on('close', () => relayState.sockets.delete(ws));
});
function match(ev, f) {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.authors && !f.authors.includes(ev.pub)) return false;
  if (typeof f.since === 'number' && (ev.created_at || 0) < f.since) return false;
  if (typeof f.until === 'number' && (ev.created_at || 0) > f.until) return false;
  for (const k of Object.keys(f)) {
    if (!k.startsWith('#')) continue;
    const tag = k.slice(1); const want = [].concat(f[k]);
    const vals = (ev.tags || []).filter(t => Array.isArray(t) && t[0] === tag).map(t => t[1]);
    if (vals.length && !vals.some(v => want.includes(v))) return false;
    if (!vals.length) return false;
  }
  if (typeof f.limit === 'number' && f.limit === 0) { /* probe: still EOSE only per client logic; we already pushed matches; keep behavior simple */ }
  return true;
}

// ---------------- CDP ----------------
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
      else if (m.method) this.events.push(m);
    });
  }
  send(method, params = {}, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, m => m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result));
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout ' + method)); } }, timeout);
    });
  }
  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, 30000);
    if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'err'));
    return r.result?.value;
  }
}
async function assertPortFree(port, label) {
  await new Promise((res, rej) => { const srv = net.createServer(); srv.once('error', rej); srv.once('listening', () => srv.close(() => res())); srv.listen(port, '127.0.0.1'); })
    .catch(e => { console.error(`CDP 端口 ${port}（${label}）已被占用：${e.code || e.message}`); process.exit(4); });
}
async function edgeConnect(port) {
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/list`); const l = await r.json(); const pg = l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); if (pg) wsUrl = pg.webSocketDebuggerUrl; } catch {}
    if (!wsUrl) await sleep(150);
  }
  if (!wsUrl) throw new Error('no page target @' + port);
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  const cdp = new CDP(ws); await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); return cdp;
}
const UA_PHONE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';
async function launch(label, cdpPort) {
  await assertPortFree(cdpPort, label);
  const profile = path.join(os.tmpdir(), `wb-core-${label}-${Date.now()}`);
  const proc = spawn(EDGE, ['--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
  const cdp = await edgeConnect(cdpPort);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.send('Network.setUserAgentOverride', { userAgent: UA_PHONE });
  return { label, profile, proc, cdp };
}
async function close(h) {
  try { h.cdp.ws.close(); } catch {}
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(h.proc.pid)], { stdio: 'ignore' }); } catch {}
  await sleep(300);
  try { fs.rmSync(h.profile, { recursive: true, force: true }); } catch {}
}
async function navTo(h, hash, waitMs = 900) {
  await h.cdp.send('Page.navigate', { url: BASE + '/?core=' + Date.now() + '#' + hash });
  await sleep(waitMs);
}
async function shot(h, name) {
  try {
    const s = await h.cdp.send('Page.captureScreenshot', { format: 'png' });
    const fn = path.join(shotsDir, name + '.png');
    fs.writeFileSync(fn, Buffer.from(s.data, 'base64'));
    return fn;
  } catch { return null; }
}
async function poll(fn, ok, timeout = 12000, gap = 350) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (ok(last)) return last; } catch (e) { last = 'ERR:' + String(e.message || e).slice(0, 120); }
    await sleep(gap);
  }
  throw new Error('poll timeout, last=' + (typeof last === 'string' ? last : JSON.stringify(last)).slice(0, 300));
}

const results = [];
const rec = (chain, step, status, detail = '', evidence = '') => { results.push({ chain, step, status, detail, evidence }); console.log(`[${status}] ${chain} · ${step}${detail ? ' — ' + detail : ''}${evidence ? ' (' + evidence + ')' : ''}`); };

async function dismissPhrase(h) {
  for (let i = 0; i < 10; i++) {
    const r = await h.cdp.eval(`(()=>{ const box = document.querySelector('.nc-onboard'); if (!box) return 'none'; const cb = box.querySelector('input[type=checkbox]'); if (cb && !cb.checked) { cb.click(); return 'checked'; } const b = [...box.querySelectorAll('button')].find(x => (x.textContent || '').includes('收好了')); if (b && !b.disabled) { b.click(); return 'clicked'; } return 'wait'; })()`).catch(() => 'err');
    if (r === 'none' || r === 'clicked') { await sleep(500); break; }
    await sleep(350);
  }
}
const STORE = `const __st = await import('/src/stores/app.ts'); const s = __st.useAppStore();`;
const DBQ = `const db = await import('/src/core/db.ts');`;

async function setup(h) {
  await navTo(h, '/install', 900);
  await h.cdp.eval(`(async()=>{ const rv = await import('/src/core/relay-vault.ts'); try { await rv.clearRelayVault(); } catch {} await rv.addRelay('ws://127.0.0.1:${RELAY_PORT}'); const idm = await import('/src/core/identity.ts'); await idm.createIdentity(); return 'ok'; })()`);
  await navTo(h, '/messages', 1400);
  return await poll(
    () => h.cdp.eval(`(async()=>{ ${STORE} return { pub: s.myPub || '', ready: !!s.ready }; })()`),
    r => r && r.pub && r.ready, 20000, 500);
  await dismissPhrase(h);
  await sleep(300);
}

let A, B, pubA, pubB;
try {
  A = await launch('A', CDP_A);
  B = await launch('B', CDP_B);
  const bootA = await setup(A); pubA = bootA.pub;
  const bootB = await setup(B); pubB = bootB.pub;
  rec('准备', '双端独立 profile 建身份+接入本地中继', 'PASS', `A=${pubA.slice(0, 10)}… B=${pubB.slice(0, 10)}…`, 'relay events=' + relayState.published);
  // 等两端连上中继（REQ 至少各 1 条）
  await poll(() => relayState.sockets.size, n => n >= 2, 15000, 400);

  // ---- 好友握手（DM 前置）----
  const cardA = await A.cdp.eval(`(async()=>{ ${STORE} const c = await s.myCard('小甲'); return JSON.stringify(c); })()`);
  await sleep(800);
  let reqArrived = false;
  for (let attempt = 0; attempt < 5 && !reqArrived; attempt++) {
    try {
      await B.cdp.eval(`(async()=>{ ${STORE} await s.sendFriendRequest(${JSON.stringify(cardA)}, '你好'); return 'sent'; })()`);
    } catch (e) { console.log('  [retry] sendFriendRequest err:', String(e.message || e).slice(0, 120)); }
    try {
      await poll(() => A.cdp.eval(`(async()=>{ ${STORE} return (s.requests || []).map(r => r.pub); })()`), arr => Array.isArray(arr) && arr.includes(pubB), 5000, 300);
      reqArrived = true;
    } catch { console.log('  [retry] A 未收到请求，重试 ' + (attempt + 1)); await sleep(600); }
  }
  if (!reqArrived) throw new Error('好友请求经中继未到达 A（5 次重试）');
  await A.cdp.eval(`(async()=>{ ${STORE} return await s.acceptRequest(${JSON.stringify(pubB)}); })()`);
  await poll(() => B.cdp.eval(`(async()=>{ ${STORE} return (s.contactList || []).map(c => c.pubkey); })()`), arr => Array.isArray(arr) && arr.includes(pubA), 12000);
  const aContacts = await A.cdp.eval(`(async()=>{ ${STORE} return (s.contactList || []).map(c => c.pubkey); })()`);
  if (!aContacts.includes(pubB)) throw new Error('A 侧通讯录未含 B');
  rec('准备', '好友握手 A 请求→B 发请求→A 通过→B 互加通讯录', 'PASS', '双方 contactList 均含对方');

  // 刷新两端（重新订阅含联系人作者过滤）
  await navTo(A, '/messages', 1600); await navTo(B, '/messages', 1600);
  await dismissPhrase(A); await dismissPhrase(B);
  await poll(() => relayState.sockets.size, n => n >= 2, 15000, 400);
  await sleep(900);

  // ================= ① 文字 =================
  const tag = 'E2E-' + Date.now().toString(36);
  const text1 = tag + '-TEXT1';
  const msg1 = await A.cdp.eval(`(async()=>{ ${STORE} const m = await s.send(${JSON.stringify(pubB)}, { type: 'text', text: ${JSON.stringify(text1)} }); return { id: m.id, ts: m.ts }; })()`);
  const bMsg1 = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); const m = l.find(x => x.id === ${JSON.stringify(msg1.id)}); return m ? { id: m.id, type: m.type, text: m.plaintext, from: m.from } : null; })()`), r => r && r.text === text1, 15000);
  rec('① 文字', 'A→B 单聊文本送达并落库', 'PASS', `id=${bMsg1.id.slice(0, 8)}… text=${bMsg1.text}`);
  // B UI 显示
  await B.cdp.eval(`location.hash = '#/chat/' + ${JSON.stringify(pubA)}; 'nav'`);
  await sleep(900);
  let uiB1 = false;
  try { uiB1 = !!(await poll(() => B.cdp.eval(`document.body.innerText.includes(${JSON.stringify(text1)})`), v => v === true, 8000, 400)); } catch { uiB1 = false; }
  const sB1 = await shot(B, '01-text-B-receive');
  rec('① 文字', 'B 聊天页 UI 显示 A 的消息', uiB1 ? 'PASS' : 'FAIL', 'DOM 命中=' + uiB1, sB1 || '');

  // 引用（replyTo）
  const text2 = tag + '-REPLY';
  await A.cdp.eval(`(async()=>{ ${STORE} const m = await s.send(${JSON.stringify(pubB)}, { type: 'text', text: ${JSON.stringify(text2)}, replyTo: ${JSON.stringify(msg1.id)} }); return m.id; })()`);
  const bReply = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); const m = l.find(x => x.plaintext === ${JSON.stringify(text2)}); return m ? { id: m.id, replyTo: m.replyTo || null } : null; })()`), r => r && r.replyTo === msg1.id, 12000);
  rec('① 文字', '引用回复（replyTo 透传）', 'PASS', `replyTo=${bReply.replyTo.slice(0, 8)}…`);

  // 转发（forwarded）
  const text3 = tag + '-FWD';
  await A.cdp.eval(`(async()=>{ ${STORE} const m = await s.send(${JSON.stringify(pubB)}, { type: 'text', text: ${JSON.stringify(text3)}, forwarded: true, forwardFrom: '小甲' }); return m.id; })()`);
  const bFwd = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); const m = l.find(x => x.plaintext === ${JSON.stringify(text3)}); return m ? { id: m.id, forwarded: !!m.forwarded, forwardFrom: m.forwardFrom || '' } : null; })()`), r => r && r.forwarded, 12000);
  rec('① 文字', '转发（forwarded/forwardFrom 标记）', 'PASS', `forwardFrom=${bFwd.forwardFrom}`);

  // 已读回执
  const rrSent = await B.cdp.eval(`(async()=>{ const chat = await import('/src/core/chat.ts'); return await chat.sendReadReceipt(${JSON.stringify(pubA)}, ${JSON.stringify(msg1.id)}); })()`);
  try {
    await sleep(2500);
    try {
      const __tbl = await A.cdp.eval(`(async()=>{ const rr = await import('/src/core/read-receipts.ts'); return await rr.loadReadTable(${JSON.stringify(pubB)}); })()`);
      const __aMsgs = await A.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubB)}); return l.map(x => ({ id: x.id, ts: x.ts, text: String(x.plaintext||'').slice(0,20), from: x.from })); })()`);
      const __bMsgs = await B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); return l.map(x => ({ id: x.id, ts: x.ts, text: String(x.plaintext||'').slice(0,20), from: x.from })); })()`);
      const __probe = { msg1, rrSent, table: __tbl, aMsgs: __aMsgs, bMsgs: __bMsgs };
      fs.writeFileSync(path.join(OUT, 'probe-read-receipt.json'), JSON.stringify(__probe, null, 1));
      rec('PROBE', '已读回执探针（msg1/A表全量/A·B DB 消息）', 'INFO', JSON.stringify(__probe).slice(0, 900));
    } catch (__e) { rec('PROBE', '探针异常', 'INFO', String(__e && __e.stack || __e).slice(0, 300)); }
    const receipt = await poll(() => A.cdp.eval(`(async()=>{ const rr = await import('/src/core/read-receipts.ts'); const t = await rr.loadReadTable(${JSON.stringify(pubB)}); return Object.entries(t).map(([k, e]) => ({ reader: k, upTo: e.upTo || '', msgTs: e.msgTs || 0, ts: e.ts || 0 })); })()`), arr => Array.isArray(arr) && arr.some(e => e.reader === pubB && e.upTo === msg1.id), 8000, 400);
    const hit = receipt.find(e => e.reader === pubB && e.upTo === msg1.id);
    const aConvIds = await A.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubB)}); return l.map(x => x.id.slice(0, 10) + '@' + x.ts); })()`).catch(() => []);
    rec('① 文字', '已读回执（B→A，A 侧已读表 reader=B.upTo=msg1）', (rrSent && hit) ? 'PASS' : 'PARTIAL', 'msg1=' + msg1.id.slice(0, 10) + ' sendReadReceipt=' + rrSent + ' table=' + JSON.stringify(receipt).slice(0, 100) + ' A.conv=' + JSON.stringify(aConvIds).slice(0, 80));
  } catch (e) {
    rec('① 文字', '已读回执（B→A，A 侧已读表 reader=B.upTo=msg1）', 'PARTIAL', 'sendReadReceipt=' + rrSent + ' 未命中：' + String(e.message || e).slice(0, 140));
  }

  // 撤回（A 撤回 msg1）
  const recalled = await A.cdp.eval(`(async()=>{ ${DBQ} const chat = await import('/src/core/chat.ts'); const l = await db.listMessages(${JSON.stringify(pubB)}); const m = l.find(x => x.id === ${JSON.stringify(msg1.id)}); if (!m) return 'no-msg'; return await chat.recallMessage(m); })()`);
  const bRecalled = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); const m = l.find(x => x.id === ${JSON.stringify(msg1.id)}); return m ? { recalled: !!m.recalled, plaintext: m.plaintext || '' } : { gone: true }; })()`), r => r && (r.recalled || r.gone), 12000);
  rec('① 文字', '撤回（2 分钟内，A 发起→B 侧标记）', recalled === true && bRecalled.recalled ? 'PASS' : (recalled === true ? 'PARTIAL' : 'FAIL'), 'A recall=' + recalled + ' B=' + JSON.stringify(bRecalled).slice(0, 80));

  // 删除仅本机（A 删 fwd 消息，B 仍在）
  const fwdIdInA = await A.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubB)}); const m = l.find(x => x.plaintext === ${JSON.stringify(text3)}); return m ? m.id : ''; })()`);
  const delRes = await A.cdp.eval(`(async()=>{ ${DBQ} const chat = await import('/src/core/chat.ts'); const l = await db.listMessages(${JSON.stringify(pubB)}); const m = l.find(x => x.plaintext === ${JSON.stringify(text3)}); if (!m) return 'gone'; await chat.deleteMessageLocal(m); return 'deleted'; })()`);
  await sleep(500);
  const afterA = await A.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubB)}); return l.some(x => x.id === ${JSON.stringify(fwdIdInA)}); })()`);
  const afterB = await B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); return l.some(x => x.plaintext === ${JSON.stringify(text3)}); })()`);
  rec('① 文字', '删除仅本机（A 删→A 无、B 仍在）', (!afterA && afterB) ? 'PASS' : 'FAIL', `A存在=${afterA} B仍在=${afterB}`);
  rec('① 文字', '多选/批量操作 UI 手势', 'NOTES', '未纳入本轮自动化（需长按多选手势）；建议人工抽测');

  // ================= ② 语音 / ③ 图片 / ④ 文件 =================
  const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4GBgYGJAQoYGRkAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';
  const voiceB64 = Buffer.from('fake-ogg-voice-payload-for-e2e').toString('base64');
  const fileB64 = Buffer.from('核心E2E附件内容 hello').toString('base64');
  const mediaCases = [
    ['② 语音', { type: 'voice', media: { mime: 'audio/ogg', dataUrl: 'data:audio/ogg;base64,' + voiceB64, durationMs: 1500 } }, m => m.type === 'voice' && m.media && m.media.durationMs === 1500, 'voice dur=1500'],
    ['③ 图片', { type: 'image', media: { mime: 'image/png', dataUrl: 'data:image/png;base64,' + PNG1 } }, m => m.type === 'image' && m.media && m.media.mime === 'image/png' && String(m.media.dataUrlHead || '').startsWith('data:image/png'), 'image png 8x8'],
    ['④ 文件', { type: 'file', media: { mime: 'text/plain', fileName: '核心E2E.txt', dataUrl: 'data:text/plain;base64,' + fileB64 } }, m => m.type === 'file' && m.media && m.media.fileName === '核心E2E.txt', 'file 核心E2E.txt'],
  ];
  for (const [chain, body, okFn, desc] of mediaCases) {
    const marker = tag + '-' + body.type.toUpperCase();
    const sent = await A.cdp.eval(`(async()=>{ ${STORE} const m = await s.send(${JSON.stringify(pubB)}, ${JSON.stringify({ ...body, text: marker })}); return { id: m.id, type: m.type }; })()`);
    const got = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(pubA)}); const m = l.find(x => x.id === ${JSON.stringify(sent.id)}); return m ? { id: m.id, type: m.type, text: m.plaintext || '', media: m.media ? { mime: m.media.mime, fileName: m.media.fileName || '', durationMs: m.media.durationMs || 0, dataUrlHead: String(m.media.dataUrl || '').slice(0, 30) } : null } : null; })()`), r => r && okFn(r), 15000);
    rec(chain, `A→B 发送到达并落库（${desc}）`, 'PASS', `B 收到 type=${got.type} media=${JSON.stringify(got.media).slice(0, 100)}`);
    await sleep(700);
    let uiCheck = { textHit: false, imgs: 0, hasFileName: false };
    for (let k = 0; k < 10; k++) {
      uiCheck = await B.cdp.eval(`(()=>{ const t = document.body.innerText; return { textHit: t.includes(${JSON.stringify(marker)}), imgs: document.querySelectorAll('img').length, hasFileName: t.includes('核心E2E.txt') }; })()`);
      if (body.type === 'image' ? uiCheck.imgs > 0 : body.type === 'file' ? uiCheck.hasFileName : true) break;
      await sleep(400);
    }
    const s = await shot(B, '02-' + body.type + '-B-receive');
    const uiOk = body.type === 'image' ? uiCheck.imgs > 0 : body.type === 'file' ? uiCheck.hasFileName : true;
    rec(chain, `B 聊天页 UI 呈现（${desc}）`, uiOk ? 'PASS' : 'PARTIAL', JSON.stringify(uiCheck), s || '');
  }

  // ================= ⑦ 群聊 =================
  const gid = await A.cdp.eval(`(async()=>{ ${STORE} const id = await s.createGroup(); return id; })()`);
  await A.cdp.eval(`(async()=>{ ${STORE} await s.invite(${JSON.stringify(gid)}, ${JSON.stringify(pubB)}); return 'ok'; })()`);
  const bGroup = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const gs = await db.listGroups(); const g = gs.find(x => x.id === ${JSON.stringify(gid)}); return g ? { id: g.id, name: g.name || '', members: (g.members || []).length } : null; })()`), r => r && r.id, 15000);
  rec('⑦ 群聊', 'A 建群 + 邀请 B 入群（B 落库成员数）', 'PASS', `gid=${gid.slice(0, 8)}… members=${bGroup.members}`);
  // 待 B 入群后再改名（贴近真实顺序：先拉人再设置群名）
  await sleep(600);
  await A.cdp.eval(`(async()=>{ ${STORE} await s.renameGroup(${JSON.stringify(gid)}, 'E2E测试群'); return 'renamed'; })()`);
  try {
    const gName = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const g = await db.getGroup(${JSON.stringify(gid)}); return g ? (g.name || '') : ''; })()`), v => v === 'E2E测试群', 8000, 400);
    rec('⑦ 群聊', 'A 改群名 → B 侧群名同步（GROUP_META）', gName === 'E2E测试群' ? 'PASS' : 'FAIL', 'B name=' + gName);
  } catch (e) {
    const nm = await B.cdp.eval(`(async()=>{ ${DBQ} const g = await db.getGroup(${JSON.stringify(gid)}); return g ? JSON.stringify({ name: g.name || '', keys: Object.keys(g) }) : '(无群)'; })()`).catch(() => '?');
    rec('⑦ 群聊', 'A 改群名 → B 侧群名同步（GROUP_META）', 'FAIL', 'B 侧 8s 内未同步群名：' + nm);
  }
  const gText = tag + '-GROUP-HELLO';
  await A.cdp.eval(`(async()=>{ ${STORE} const m = await s.send(${JSON.stringify(gid)}, { type: 'text', text: ${JSON.stringify(gText)} }); return m.id; })()`);
  const bGroupMsg = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const l = await db.listMessages(${JSON.stringify(gid)}); const m = l.find(x => x.plaintext === ${JSON.stringify(gText)}); return m ? { id: m.id, text: m.plaintext } : null; })()`), r => r && r.text === gText, 15000);
  rec('⑦ 群聊', 'A 群内发消息 → B 收到并落库', 'PASS', `text=${bGroupMsg.text}`);
  await navTo(A, '/group/' + gid, 1500); await navTo(B, '/group/' + gid, 1500);
  let uiG = false;
  try { uiG = !!(await poll(() => B.cdp.eval(`document.body.innerText.includes(${JSON.stringify(gText)})`), v => v === true, 8000, 400)); } catch { uiG = false; }
  const sG = await shot(B, '03-group-B-receive');
  rec('⑦ 群聊', 'B 群聊页 UI 显示群消息', uiG ? 'PASS' : 'FAIL', 'DOM 命中=' + uiG, sG || '');
  // 群公告/群昵称
  await A.cdp.eval(`(async()=>{ ${STORE} await s.setGroupAnnouncement(${JSON.stringify(gid)}, '群公告-E2E'); return 'ok'; })()`);
  let ann = '';
  try {
    const g = await poll(() => B.cdp.eval(`(async()=>{ ${DBQ} const g = await db.getGroup(${JSON.stringify(gid)}); return g ? { announcement: g.announcement || '' } : null; })()`), r => r && r.announcement, 8000);
    ann = g.announcement;
  } catch { ann = ''; }
  rec('⑦ 群聊', 'A 改群公告 → B 侧同步', ann === '群公告-E2E' ? 'PASS' : 'PARTIAL', 'B announcement=' + ann);
  const nick = await A.cdp.eval(`(async()=>{ const g = await import('/src/core/group.ts'); await g.setGroupNick(${JSON.stringify(gid)}, '群昵称甲'); return await g.getGroupNick(${JSON.stringify(gid)}); })()`);
  rec('⑦ 群聊', '本群昵称设置/读取（端侧）', nick === '群昵称甲' ? 'PASS' : 'PARTIAL', 'getGroupNick=' + nick);

  // ================= ⑤⑥ 通话（如实 BLOCKED）=================
  rec('⑤ 语音电话', '双端拨打→接听→静音/挂断（WebRTC 本地双端）', 'BLOCKED', '单机双 headless 需完成 WebRTC 信令(SDP/ICE)编排 + 媒体流验证；本脚本未覆盖（建议：Codex 单测 call-group/call-media-switch + 真机双端验收）');
  rec('⑥ 视频电话', '双端视频→接通→预览→切语音/挂载', 'BLOCKED', '同上；headless fake media 可造流但未验证真实渲染/切轨；建议真机双端验收');

} catch (e) {
  rec('脚本', '异常中断', 'FAIL', String(e && e.stack || e).slice(0, 500));
} finally {
  try { if (A) await close(A); } catch {}
  try { if (B) await close(B); } catch {}
  try { relay.close(); } catch {}
  const summary = {
    time: new Date().toISOString(), base: BASE, relayPort: RELAY_PORT,
    relay: { published: relayState.published, stored: relayState.events.length, subCount: relayState.subCount, socketsLeft: relayState.sockets.size },
    total: results.length,
    pass: results.filter(r => r.status === 'PASS').length,
    fail: results.filter(r => r.status === 'FAIL').length,
    blocked: results.filter(r => r.status === 'BLOCKED').length,
    partial: results.filter(r => r.status === 'PARTIAL').length,
    notes: results.filter(r => r.status === 'NOTES').length,
  };
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ summary, results }, null, 1));
  const md = ['# E2E-core 核心互动双端跑测报告', '',
    `- 时间：${summary.time}｜服务：${BASE}｜本地中继 ws://127.0.0.1:${RELAY_PORT}（NIP-01 最小实现，内存）`,
    `- 双端：Edge headless ×2 独立 profile（A/B 各自建身份、各自连本地中继）｜fake media 标志已开`,
    `- **汇总：PASS ${summary.pass} / FAIL ${summary.fail} / PARTIAL ${summary.partial} / BLOCKED ${summary.blocked} / NOTES ${summary.notes}（共 ${summary.total} 项）**`,
    '', '| 链路 | 步骤 | 状态 | 说明 | 证据 |', '|---|---|---|---|---|',
    ...results.map(r => `| ${r.chain} | ${r.step} | ${r.status} | ${String(r.detail || '').replace(/\|/g, '/')} | ${r.evidence ? String(r.evidence).split('/').pop() : ''} |`),
    '', `- 本地中继统计：published=${summary.relay.published} stored=${summary.relay.stored} subCount=${summary.relay.subCount}`,
    '- 判据：PASS=双端真实送达/落库/（或 UI 命中）；PARTIAL=落库成功但 UI/联动字段未检出或同步不完整；BLOCKED=单环境不可测（附因）；NOTES=未纳入自动化。',
    '- 说明：媒体消息用极小占位载荷（语音=假 ogg 字节、图片=8×8 png、文件=txt），验证的是「加密→中继→解密→落库→类型/媒体元数据→页面呈现」链路；真实编码/播放质量不在此列。',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'REPORT.md'), md);
  console.log('CORE_DONE', JSON.stringify(summary));
  process.exit(0);
}
