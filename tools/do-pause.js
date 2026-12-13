// tools/do-pause.js — live probe for the tick-level pause (2026-12-13).
// Requires: dev server on :8791 + probe chrome on :9333
// (bash tools/launch-probe-chrome.sh http://127.0.0.1:8791/index.html).
//
// Asserts: #pausetog freezes the WHOLE tic pipeline (leveltime/gametic/player
// position held — hence demo stream held too), strip shows PAUSED, button
// glyph/class flip, resume is 1:1 with no backlog burst, and the hardware
// Pause key shares the same seam. Exit 0 = all passed.
'use strict';
const http = require('http');
function getJSON(p) {
  return new Promise((res, rej) => {
    const r = http.get({ host: '127.0.0.1', port: 9333, path: p }, (rs) => {
      let b = ''; rs.on('data', d => b += d); rs.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }); r.on('error', rej);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? 'ok   - ' : 'FAIL - ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra)));
  if (!cond) fails++;
}
(async () => {
  let list;
  try { list = await getJSON('/json'); }
  catch (e) { console.error('probe chrome not reachable on :9333 — run tools/launch-probe-chrome.sh first'); process.exit(2); }
  const page = list.find(t => t.type === 'page');
  if (!page) { console.error('no page target'); process.exit(2); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  let id = 0; const pend = new Map(); const errors = [];
  ws.onmessage = e => {
    const j = JSON.parse(e.data);
    if (j.id && pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown')
      errors.push(String(((j.params.exceptionDetails.exception || {}).description) || j.params.exceptionDetails.text).split('\n')[0]);
  };
  const call = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  const ev = async (expr) => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true });
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  const state = async () => JSON.parse(await ev(
    `JSON.stringify({lt: G.leveltime, gt: G.gametic, x: G.player.mo.x, y: G.player.mo.y, pz: G.paused})`));

  await call('Page.enable'); await call('Runtime.enable');
  const URL0 = 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&res=1';
  await call('Page.navigate', { url: URL0 });
  await sleep(1200);
  // hermetic: drop persisted render-scale + menu-default keys, reload clean
  await ev(`localStorage.removeItem('doom-redone:renderScale'); localStorage.removeItem('\\u2693DOOM\\u2693'); 'cleared'`);
  await call('Page.navigate', { url: URL0 });
  // wait for the level to be ticking
  let s = null;
  for (let i = 0; i < 60; i++) {
    await sleep(400);
    try { s = await state(); } catch (e) { continue; }
    if (s && s.lt > 5) break;
    s = null;
  }
  if (!s) { console.error('level never started'); process.exit(1); }

  // sanity: sim advances unpaused
  const s0 = await state(); await sleep(400); const s1 = await state();
  ok('sim advances before pause', s1.lt > s0.lt, { s0: s0.lt, s1: s1.lt });

  // pause via the debugstrip button
  await ev(`document.getElementById('pausetog').click(); 'clicked'`);
  await sleep(150);
  const p0 = await state();
  ok('button engages paused', p0.pz === true, p0);
  ok('button shows resume glyph + on class',
    (await ev(`document.getElementById('pausetog').textContent.trim()`)) === '\u25b6' &&
    (await ev(`document.getElementById('pausetog').classList.contains('on')`)) === true);
  ok('strip shows PAUSED marker', /PAUSED/.test(await ev(`document.getElementById('debugtext').textContent`)));

  // hold ~1s: everything frozen (=> demo stream frozen: consumption happens
  // inside the same tic loop that is not running)
  await sleep(1000);
  const p1 = await state();
  ok('leveltime frozen while paused', p1.lt === p0.lt, { p0: p0.lt, p1: p1.lt });
  ok('gametic frozen while paused', p1.gt === p0.gt, { p0: p0.gt, p1: p1.gt });
  ok('player frozen while paused', p1.x === p0.x && p1.y === p0.y, { p0, p1 });

  // resume: 1:1, no backlog burst (700ms ≈ 24 tics; allow generous margin)
  await ev(`document.getElementById('pausetog').click(); 'clicked'`);
  await sleep(700);
  const r0 = await state();
  ok('unpause resumes ticks', r0.pz === false && r0.lt > p1.lt, { p1: p1.lt, r0: r0.lt });
  ok('no backlog burst after resume', r0.lt - p1.lt <= 40, { dt: r0.lt - p1.lt });
  ok('button glyph restored', (await ev(`document.getElementById('pausetog').textContent.trim()`)) === '\u23f8');

  // Pause key parity (synthetic keydown on window)
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', {code:'Pause', bubbles:true})); 'k'`);
  await sleep(150);
  const k0 = await state();
  ok('Pause key pauses (same seam)', k0.pz === true, k0);
  await sleep(500);
  const k1 = await state();
  ok('Pause key freeze holds', k1.lt === k0.lt && k1.gt === k0.gt, { k0, k1 });
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', {code:'Pause', bubbles:true})); 'k'`);
  await sleep(600);
  const k2 = await state();
  ok('Pause key resumes', k2.pz === false && k2.lt > k1.lt, { k1: k1.lt, k2: k2.lt });

  ok('zero page exceptions', errors.length === 0, errors.slice(0, 3));
  console.log(fails ? 'PAUSE-PROBE: ' + fails + ' FAILURES' : 'PAUSE-PROBE all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });