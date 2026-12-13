// do-freelook-demo.js — LIVE gate: freelook must not leak into demo playback.
// Flow:
//   (1) usergame at E1M1: hold PageUp -> pitch rises (positive control —
//       keyboard freelook is alive when no demo plays);
//   (2) start a REAL demo from gameplay via MEN.G_DoPlayDemo('DEMO1')
//       (synchronous hooks.initNew seam; G.demoplayback flips true) —
//       loadMap must clear viewpitch AND viewpitchTarget;
//   (3) hold PageUp during demo + 1.5s idle -> pitch/target stay 0
//       (input gated AND no stale-target glide-back);
//   (4) zero page exceptions.
// Keys dispatch via CDP Input.dispatchKeyEvent with code:'PageUp' — the
// port's keydown listener maps keys[e.code] (main.js ~:314).
'use strict';
const http = require('http');
function getJSON(p) { return new Promise((res, rej) => { http.get({ host: '127.0.0.1', port: 9333, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? 'ok   - ' : 'FAIL - ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra)));
  if (!cond) fails++;
}
(async () => {
  const list = await getJSON('/json');
  const page = list.find(t => t.type === 'page');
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
  const ev = async e => (await call('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value;
  const key = (type) => call('Input.dispatchKeyEvent', { type, key: type === 'keyDown' ? 'PageUp' : '', code: 'PageUp', windowsVirtualKeyCode: 33, nativeVirtualKeyCode: 33 });
  await call('Runtime.enable'); await call('Page.enable');
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&t=' + Date.now() });
  for (let k = 0; k < 60; k++) { if (await ev(`!!(window.player && window.player.mo && !window.isWiping())`)) break; await sleep(500); }
  ok('usergame boots (E1M1)', (await ev(`!!(window.player && window.player.mo)`)) === true);
  // (1) positive control — keyboard freelook alive in usergame
  await key('keyDown'); await sleep(450); await key('keyUp'); await sleep(200);
  const tilt = JSON.parse(await ev(`JSON.stringify({p: viewpitch, t: viewpitchTarget})`));
  ok('usergame: PageUp hold raises pitch (freelook alive — positive control)', tilt.p > 3, tilt);
  // (2) real demo from gameplay — loadMap clears pitch AND target
  const started = await ev(`MEN.G_DoPlayDemo('DEMO1')`);
  ok('G_DoPlayDemo accepted the demo (returned true)', started === true, { started: started });
  await sleep(1200);
  const st = JSON.parse(await ev(`JSON.stringify({db: G.demoplayback, gs: gamestate, p: viewpitch, t: viewpitchTarget})`));
  ok('demo playing: G.demoplayback===true, gamestate=level', st.db === true && st.gs === 'level', st);
  ok('demo start cleared pitch AND target (no glide-back seed)', st.p === 0 && st.t === 0, st);
  // (3) gated during demo: hold PageUp, then idle 1.5s (a stale target glides within ~1s)
  await key('keyDown'); await sleep(450); await key('keyUp'); await sleep(1500);
  const during = JSON.parse(await ev(`JSON.stringify({p: viewpitch, t: viewpitchTarget, db: G.demoplayback})`));
  ok('during demo: PageUp hold + 1.5s idle leaves pitch/target at 0',
    during.p === 0 && during.t === 0 && during.db === true, during);
  ok('zero page exceptions', errors.length === 0, errors.slice(0, 3));
  // teardown: stop the demo loop entirely (about:blank halts rAF + tickers)
  await call('Page.navigate', { url: 'about:blank' });
  console.log(fails ? '\nDO-FREELOOK-DEMO: ' + fails + ' FAILURES' : '\nALL LIVE CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('PROBE FAIL:', e); process.exit(2); });
