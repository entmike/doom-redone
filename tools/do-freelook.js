// do-freelook.js — live gate for the FREE-LOOK deviation (DEVIATION: vanilla
// 1.10 has no pitch input at all). Boots E1M1 on the dev server, takes real
// pointer lock, and drives the port's mousemove handler with synthetic
// movementY/movementX events (movementX/Y are prototype getters — shadowed
// per-instance with defineProperty). Asserts the input seam end-to-end:
//   - movementY shifts viewpitch by the documented gain (canvas-relative,
//     sensitivity-scaled) and centery folds by exactly round(pitch*scale)
//   - the accumulator clamps at +/-lim both directions
//   - movementX turning still works through the restructured handler
//   - zero page exceptions, clean #hud error strip
//   - screenshots at pitch 0 / +60 / -60 for pixel-level eyeballing
// Run: bash tools/launch-probe-chrome.sh  (then)  node tools/do-freelook.js
const http = require('http');
const fs = require('fs');
const SCRATCH = process.env.HOME + '/.hermes/cache/scratch';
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
  const ev = async (expr, gesture) => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: !!gesture });
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  const shot = async (name) => {
    const s = await call('Page.captureScreenshot', { format: 'png' });
    const p = SCRATCH + '/freelook-' + name + '.png';
    fs.writeFileSync(p, Buffer.from(s.result.data, 'base64'));
    console.log('shot:', p);
  };
  // synthetic mousemove under pointer lock (movementX/Y shadowed per-instance)
  const move = (dx, dy) => ev(`(function(){
    var e = new MouseEvent('mousemove', {bubbles: true});
    Object.defineProperty(e, 'movementX', {value: ${dx}});
    Object.defineProperty(e, 'movementY', {value: ${dy}});
    window.dispatchEvent(e);
    return viewpitch;
  })()`);
  const state = () => ev(`JSON.stringify({vp: viewpitch, dy: centery - centeryBase, rows: pitchRowsApplied,
    rs: RENDER_SCALE, vh: viewheight, ch: canvas.clientHeight, sens: mouseSensitivity,
    locked: document.pointerLockElement === canvas,
    hud: (document.getElementById('hud')||{}).textContent || ''})`).then(JSON.parse);
  const angle = () => ev(`G.player && G.player.mo ? G.player.mo.angle : -1`);

  await call('Runtime.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&res=1&t=' + Date.now() });
  for (let i = 0; i < 60; i++) { await sleep(500); if (await ev(`(typeof player!=='undefined'&&player&&player.mo&&!window.isWiping())?'r':'w'`) === 'r') break; }

  // HERMETIC GEOMETRY: the probe profile persists renderScale (do-amapwheel
  // era saved 2) and menu defaults (test-shrink-live saved a shrunken
  // screenblocks) — this boot got 2x/windowed@7 and the sway rows check
  // caught it. ?res=1 beats storage for THIS boot; clear both keys so
  // future boots start clean, then force the known-good 1x/blocks-10 live.
  await ev(`(function(){
    try {
      localStorage.removeItem('doom-redone:renderScale');
      localStorage.removeItem('\\u2693DOOM\\u2693');
    } catch (e) {}
    if (window.applyResolution) applyResolution(1);
    R_SetViewSize(10, 0); R_ExecuteSetViewSize();
    R_SetViewPitch(0); pitchSway = 0;
    return 'ok';
  })()`);
  await sleep(250);

  await ev(`canvas.requestPointerLock()`, true); await sleep(300);
  let st = await state();
  ok('pointer lock held', st.locked === true, st);

  // baseline: pitch 0, horizon centered
  await ev(`R_SetViewPitch(0); 'ok'`); await sleep(250);
  st = await state();
  ok('baseline: viewpitch 0, centery == base', st.vp === 0 && st.dy === 0, st);
  await shot('level');

  // documented gain: full traverse = canvas.clientHeight * SWEEP_FRAC (0.5) px
  const gain = (st.vh / st.rs) / (st.ch * 0.5) * ((st.sens + 5) / 10);
  const lim = Math.floor(st.vh / st.rs / 2);
  const limPhys = lim * st.rs;   // sway compares PHYSICAL rows: lim*RENDER_SCALE
  // mouse UP 60px -> look up -> pitch +60*gain
  await move(0, -60); await sleep(250);
  const expUp = Math.min(lim, 60 * gain);
  st = await state();
  ok(`movementY -60 -> viewpitch ${expUp.toFixed(2)} (gain ${gain.toFixed(3)} rows/px)`,
    Math.abs(st.vp - expUp) < 0.01, { vp: st.vp, expUp });
  ok('centery folded by round(pitch*RENDER_SCALE)', st.dy === Math.round(st.vp * st.rs), st);

  // hard up -> clamp at +lim; hard down -> clamp at -lim
  await move(0, -5000); await sleep(200);
  st = await state();
  ok(`movementY -5000 clamps at +${lim}`, st.vp === lim && st.dy === Math.round(lim * st.rs), st);
  await shot('up');
  await move(0, 20000); await sleep(200);
  st = await state();
  ok(`movementY +20000 clamps at -${lim}`, st.vp === -lim && st.dy === -Math.round(lim * st.rs), st);
  await shot('down');

  // mid pitch for the visual record
  await ev(`R_SetViewPitch(30); 'ok'`); await sleep(250);
  await shot('mid');
  await ev(`R_SetViewPitch(0); 'ok'`); await sleep(150);

  // X-axis regression: the restructured handler must still feed mouse turn
  const a0 = await angle();
  for (let i = 0; i < 5; i++) { await move(120, 0); await sleep(60); }
  await sleep(400);
  const a1 = await angle();
  ok('movementX still turns the player (angle changed)', a0 !== a1, { a0, a1 });

  // AGGREGATION MODEL (audit item 1 fix): event-time scaling + last-event-
  // wins. Feed movementX=+100 every 15ms (2+ events per 28.6ms tic window):
  // under C semantics only the LAST event of each window survives, so
  // cmd.angleturn is exactly -3200 on every tic (trunc(100<<2 * 10/10) =
  // 400 stored; 400*8); the old per-tic accumulate model produced -6400+
  // (variable). Tics the 15ms timer missed read 0 — tolerated.
  await ev(`window.__holdX = function(dx){
    if (window.__holdT) clearInterval(window.__holdT);
    window.__holdT = setInterval(function(){
      var e = new MouseEvent('mousemove', {bubbles: true});
      Object.defineProperty(e, 'movementX', {value: dx});
      Object.defineProperty(e, 'movementY', {value: 0});
      window.dispatchEvent(e);
    }, 15);
  }; 'ok'`);
  await ev(`__holdX(100); 'ok'`);
  const tsamples = [];
  for (let i = 0; i < 12; i++) { tsamples.push(await ev(`cmd.angleturn`)); await sleep(25); }
  await ev(`clearInterval(window.__holdT); window.__holdT = 0; mousex = 0; 'ok'`);
  const nz = tsamples.filter(t => t !== 0);
  ok(`aggregation: last-event-wins -> angleturn stuck at one event's worth (${nz.length}/12 non-zero, distinct: ${[...new Set(nz)].join(',')})`,
    nz.length >= 5 && nz.every(t => t <= -3000 && t >= -3400), { tsamples });
  await sleep(150);

  // debug strip readout shows the live pitch
  await ev(`R_SetViewPitch(30); 'ok'`); await sleep(500);
  const strip = await ev(`document.getElementById('debugtext').textContent`);
  ok('debug strip shows PITCH:+30', /PITCH:\+30/.test(strip), strip);

  // CHEATS checkbox: off => movementY ignored + horizon re-centers
  await ev(`R_SetViewPitch(0); var b=document.getElementById('ch-freelook');
    b.checked=false; b.dispatchEvent(new Event('change')); b.checked`);
  await sleep(250);
  await move(0, -100); await sleep(200);
  st = await state();
  ok('freelook OFF: movementY ignored, horizon centered', st.vp === 0 && st.dy === 0, st);

  // back on => input works again
  await ev(`var b=document.getElementById('ch-freelook');
    b.checked=true; b.dispatchEvent(new Event('change')); b.checked`);
  await move(0, -60); await sleep(250);
  st = await state();
  ok('freelook ON again: movementY works', Math.abs(st.vp - Math.min(lim, 60 * gain)) < 0.01, st);
  await ev(`R_SetViewPitch(0); 'ok'`); await sleep(150);

  // weapon sway: a hard flick must leave the gun TRAILING, then settle EXACTLY
  await ev(`R_SetViewPitch(0); pitchSway = 0; 'ok'`); await sleep(120);
  await move(0, -3000);                          // hard up-flick -> clamps to +lim
  let mid = null;
  for (let i = 0; i < 25; i++) {
    await sleep(40);
    mid = JSON.parse(await ev(`JSON.stringify({sway: pitchSway, rows: pitchRowsApplied})`));
    if (mid.rows === limPhys) break;
  }
  ok(`sway: rows folded to +lim (${limPhys} physical) after flick`, mid.rows === limPhys, mid);
  ok('sway lags mid-flick (gun trails the pinned position)', mid.sway < mid.rows, mid);
  await sleep(1000);                             // ease complete (~21 frames worst case)
  const end = JSON.parse(await ev(`JSON.stringify({sway: pitchSway, rows: pitchRowsApplied})`));
  ok('sway settles EXACTLY to applied rows', end.sway === end.rows && end.rows === limPhys, end);
  await ev(`R_SetViewPitch(0); 'ok'`); await sleep(300);

  // KEYBOARD pitch: PageUp/PageDown held impulses via trusted CDP key events
  const key = (type, code, vk) => call('Input.dispatchKeyEvent',
    { type, code, windowsVirtualKeyCode: vk, key: code });
  await ev(`R_SetViewPitch(0); 'ok'`); await sleep(150);
  await key('keyDown', 'PageDown', 34); await sleep(400); await key('keyUp', 'PageDown', 34);
  const vpDown = await ev(`viewpitch`);
  ok('PageDown held ~400ms pitches down (~-64 rows at 160/s)', vpDown < -30 && vpDown > -95, { vpDown });
  await key('keyDown', 'PageUp', 33); await sleep(800); await key('keyUp', 'PageUp', 33);
  const vpUp = await ev(`viewpitch`);
  ok('PageUp held ~800ms climbs back up', vpUp > vpDown + 60, { vpDown, vpUp });
  // same checkbox gate as the mouse path
  await ev(`var b=document.getElementById('ch-freelook'); b.checked=false;
    b.dispatchEvent(new Event('change')); 'ok'`);
  await ev(`R_SetViewPitch(0); 'ok'`); await sleep(150);
  await key('keyDown', 'PageDown', 34); await sleep(300); await key('keyUp', 'PageDown', 34);
  const vpOff = await ev(`viewpitch`);
  ok('freelook OFF: PageDown ignored (pitch stays 0)', vpOff === 0, { vpOff });
  await ev(`var b=document.getElementById('ch-freelook'); b.checked=true;
    b.dispatchEvent(new Event('change')); R_SetViewPitch(0); 'ok'`);
  await sleep(150);

  // MOUSEWALK toggle: with freelook OFF, mouse y walks; freelook ON overrides.
  // Held via a page-side interval feeding movementY; cmd.forwardmove polled
  // per tic (the pulse lives one tic, so sustained feeding is the reliable
  // observable — position deltas can hide behind walls).
  await ev(`window.__holdY = function(dy){
    if (window.__holdT) clearInterval(window.__holdT);
    window.__holdT = setInterval(function(){
      var e = new MouseEvent('mousemove', {bubbles: true});
      Object.defineProperty(e, 'movementX', {value: 0});
      Object.defineProperty(e, 'movementY', {value: dy});
      window.dispatchEvent(e);
    }, 15);
  }; 'ok'`);
  const unhold = () => ev(`clearInterval(window.__holdT); window.__holdT = 0; 'ok'`);

  // 1) BOTH on: freelook OVERRIDES — pitch climbs, forwardmove stays 0
  await ev(`R_SetViewPitch(0); var b=document.getElementById('ch-tradmousey');
    b.checked=true; b.dispatchEvent(new Event('change')); 'ok'`);
  await sleep(120);
  await ev(`__holdY(-30); 'ok'`);
  let maxF1 = 0, vpHold = 0;
  for (let i = 0; i < 10; i++) {
    const s = JSON.parse(await ev(`JSON.stringify({f: cmd.forwardmove, vp: viewpitch})`));
    if (Math.abs(s.f) > maxF1) maxF1 = Math.abs(s.f);
    vpHold = s.vp;
    await sleep(25);
  }
  await unhold();
  ok('override: freelook ON + mousewalk ON -> pitch climbs, forwardmove stays 0',
    vpHold > 5 && maxF1 === 0, { vpHold, maxF1 });

  // 2) freelook OFF + mousewalk ON: mouse-up => FORWARD impulse on the ticcmd
  await ev(`R_SetViewPitch(0); var b=document.getElementById('ch-freelook');
    b.checked=false; b.dispatchEvent(new Event('change')); 'ok'`);
  await sleep(150);
  await ev(`__holdY(-30); 'ok'`);
  let maxF2 = 0;
  for (let i = 0; i < 12; i++) {
    const f = await ev(`cmd.forwardmove`);
    if (f > maxF2) maxF2 = f;
    await sleep(25);
  }
  await unhold();
  ok(`freelook OFF + mousewalk ON: mouse-up walks FORWARD (max forwardmove ${maxF2})`,
    maxF2 > 20, { maxF2 });

  // 3) BOTH off: mouse y inert (pure vanilla)
  await ev(`var b=document.getElementById('ch-tradmousey');
    b.checked=false; b.dispatchEvent(new Event('change')); R_SetViewPitch(0); 'ok'`);
  await sleep(120);
  await ev(`__holdY(-40); 'ok'`);
  let maxF3 = 0, vp3 = 0;
  for (let i = 0; i < 10; i++) {
    const s = JSON.parse(await ev(`JSON.stringify({f: cmd.forwardmove, vp: viewpitch})`));
    if (Math.abs(s.f) > maxF3) maxF3 = Math.abs(s.f);
    vp3 = s.vp;
    await sleep(25);
  }
  await unhold();
  ok('both OFF: mouse y inert (no walk impulse, no pitch)', maxF3 === 0 && vp3 === 0, { maxF3, vp3 });

  // restore probe defaults (freelook on) for the tail checks
  await ev(`var b=document.getElementById('ch-freelook');
    b.checked=true; b.dispatchEvent(new Event('change')); 'ok'`);
  await sleep(150);

  // no negative pitch leaking into the sim: ticcmds/demos never see viewpitch
  st = await state();
  ok('#hud error strip clean', st.hud.trim() === '', st.hud);
  ok('zero page exceptions', errors.length === 0, errors.slice(0, 3));

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL LIVE CHECKS PASSED');
  process.exit(fails || errors.length ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });