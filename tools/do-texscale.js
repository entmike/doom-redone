// do-texscale.js — live gate for the TEXTURE-SCALING experiment (DEVIATION).
// Boots E1M1 at render 2x (where the filter's effect is most visible),
// freezes a deterministic frame through the CDP pause seam
// (window.__togglePause — render keeps running while ticks are frozen),
// then switches modes live via applyTexScale and pins:
//   - wall-band viewbuffer pixels CHANGE (the filter actually engages)
//   - sky-band pixels are IDENTICAL (sky stays ORIGINAL by scope)
//   - TEX_SCALE_MODE / wallcolfunc / dropdown flip together
//   - localStorage 'doom-redone:texScale' survives a reload (no ?tex= param)
//   - zero page exceptions, clean #hud strip
// Screenshots land in ~/.hermes/cache/scratch/texscale-{original,smooth}.png
// for eyeballing. Run: bash tools/launch-probe-chrome.sh  (then)
//          node tools/do-texscale.js
'use strict';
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
    const p = SCRATCH + '/texscale-' + name + '.png';
    fs.writeFileSync(p, Buffer.from(s.result.data, 'base64'));
    console.log('shot:', p);
  };
  const ready = async () => {
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      if (await ev(`(typeof player!=='undefined'&&player&&player.mo&&!window.isWiping())?'r':'w'`) === 'r') return true;
    }
    return false;
  };
  const URL0 = 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&res=2&tex=0&t=';

  await call('Runtime.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: URL0 + Date.now() });
  ok('page boots to a live level (?res=2&tex=0)', await ready());

  // HERMETIC GEOMETRY + MODE: clear persisted keys, force fullscreen 2x,
  // explicit original mode, horizon centered.
  await ev(`(function(){
    try {
      localStorage.removeItem('doom-redone:renderScale');
      localStorage.removeItem('doom-redone:texScale');
      localStorage.removeItem('\\u2693DOOM\\u2693');
    } catch (e) {}
    if (window.applyResolution) applyResolution(2);
    R_SetViewSize(10, 0); R_ExecuteSetViewSize();
    if (window.applyTexScale) applyTexScale(0);
    R_SetViewPitch(0); pitchSway = 0;
    return 'ok';
  })()`);
  await sleep(400);
  const st0 = JSON.parse(await ev(`JSON.stringify({m: TEX_SCALE_MODE, rs: RENDER_SCALE,
    wall: wallcolfunc === R_DrawColumn, sel: (document.getElementById('ch-texscale')||{}).value})`));
  ok('baseline: mode original, 2x raster, dropdown synced', st0.m === 0 && st0.rs === 2 && st0.wall === true && String(st0.sel) === '0', st0);

  // freeze a deterministic frame (render keeps running; ticks frozen)
  await ev(`window.__togglePause(); G.paused`); await sleep(400);
  ok('pause seam active', (await ev(`G.paused`)) === true);

  // capture ORIGINAL frame — with a STATIC-FRAME GATE: two captures 250ms
  // apart must be identical, otherwise the scene isn't frozen and every
  // diff number below would be a lie.
  await ev(`window.__texA = Uint32Array.from(viewbuffer); 'a'`);
  await sleep(250);
  const staticOK = await ev(`(function(){
    var B = viewbuffer, A = window.__texA, n = Math.min(A.length, B.length), d = 0;
    for (var i = 0; i < n; i++) if (A[i] !== B[i]) d++;
    return d;
  })()`);
  ok(`scene frozen for the diff: dual-capture delta = 0 (${staticOK} px)`, staticOK === 0);
  // Screenshots run AFTER each diff — Page.captureScreenshot with
  // captureBeyondViewport between captures was observed to disturb the page
  // surface (baseline contamination => bogus sky-band diffs in earlier runs).

  // switch to SMOOTH live
  await ev(`applyTexScale(2); TEX_SCALE_MODE`); await sleep(400);
  const st2 = JSON.parse(await ev(`JSON.stringify({m: TEX_SCALE_MODE,
    smooth: wallcolfunc === R_DrawColumnSmooth, pure: colfunc === R_DrawColumn,
    sel: (document.getElementById('ch-texscale')||{}).value,
    saved: localStorage.getItem('doom-redone:texScale')})`));
  ok('mode 2 live: wallcolfunc===Smooth, colfunc pristine, dropdown+storage synced',
    st2.m === 2 && st2.smooth === true && st2.pure === true && String(st2.sel) === '2' && st2.saved === '2', st2);

  // pixel diff: wall band must CHANGE, sky band must NOT (sky stays original)
  const diff = JSON.parse(await ev(`(function(){
    var A = window.__texA, B = viewbuffer, n = Math.min(A.length, B.length);
    var sky = 0, wall = 0, total = 0;
    var RH_ = RH, skyEnd = (RH_ * 0.25 | 0) * RW, wallA = (RH_ * 0.35 | 0) * RW, wallB = (RH_ * 0.8 | 0) * RW;
    for (var i = 0; i < n; i++) {
      if (A[i] !== B[i]) { total++; if (i < skyEnd) sky++; else if (i >= wallA && i < wallB) wall++; }
    }
    return JSON.stringify({ sky: sky, wall: wall, total: total, pix: n });
  })()`));
  ok(`wall band filtered (${diff.wall} px changed)`, diff.wall > 1000, diff);
  ok(`sky band UNTOUCHED (${diff.sky} px changed = 0)`, diff.sky === 0, diff);
  await shot('smooth');

  // MIPMAP leg: wall band must ALSO move (different texel selection), sky identical
  await ev(`applyTexScale(1); TEX_SCALE_MODE`); await sleep(400);
  const st1 = JSON.parse(await ev(`JSON.stringify({m: TEX_SCALE_MODE,
    mip: wallcolfunc === R_DrawColumnMip, pure: colfunc === R_DrawColumn,
    sel: (document.getElementById('ch-texscale')||{}).value})`));
  ok('mode 1 live: wallcolfunc===Mip, colfunc pristine, dropdown synced',
    st1.m === 1 && st1.mip === true && st1.pure === true && String(st1.sel) === '1', st1);
  const diff1 = JSON.parse(await ev(`(function(){
    var A = window.__texA, B = viewbuffer, n = Math.min(A.length, B.length);
    var sky = 0, wall = 0;
    var skyEnd = (RH * 0.25 | 0) * RW, wallA = (RH * 0.35 | 0) * RW, wallB = (RH * 0.8 | 0) * RW;
    for (var i = 0; i < n; i++) {
      if (A[i] !== B[i]) { if (i < skyEnd) sky++; else if (i >= wallA && i < wallB) wall++; }
    }
    return JSON.stringify({ sky: sky, wall: wall });
  })()`));
  ok(`mipmap wall band filtered (${diff1.wall} px changed)`, diff1.wall > 500, diff1);
  ok(`mipmap sky band UNTOUCHED (${diff1.sky} px changed = 0)`, diff1.sky === 0, diff1);
  await shot('mipmap');

  // ROUND-TRIP IDENTITY: mode 0 after 1+2 must restore the baseline frame
  // BYTE-IDENTICALLY — filtering is a pure function of mode; no state leaks.
  await ev(`applyTexScale(0); TEX_SCALE_MODE`); await sleep(400);
  const rt = await ev(`(function(){
    var A = window.__texA, B = viewbuffer, n = Math.min(A.length, B.length), d = 0;
    for (var i = 0; i < n; i++) if (A[i] !== B[i]) d++;
    return d;
  })()`);
  ok(`round-trip: mode 0 after 1+2 === baseline byte-identically (${rt} px differ = 0)`, rt === 0);
  await shot('original');

  // leave mode 2 stored for the persistence leg below
  await ev(`applyTexScale(2); 'restore smooth for the persistence leg'`); await sleep(200);

  // persistence: reload WITHOUT ?tex= — stored mode must survive
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&res=2&t=' + Date.now() });
  ok('reload boots (no ?tex= param)', await ready());
  const st3 = JSON.parse(await ev(`JSON.stringify({m: TEX_SCALE_MODE,
    smooth: wallcolfunc === R_DrawColumnSmooth,
    sel: (document.getElementById('ch-texscale')||{}).value})`));
  ok('stored mode survives reload', st3.m === 2 && st3.smooth === true && String(st3.sel) === '2', st3);

  // hermetic teardown: back to original + drop the stored key
  await ev(`applyTexScale(0); localStorage.removeItem('doom-redone:texScale'); TEX_SCALE_MODE`);
  await sleep(200);

  const hud = String(await ev(`(document.getElementById('hud')||{}).textContent || ''`));
  ok('hud error strip clean', !/error|undefined|NaN/i.test(hud), hud.slice(0, 120));
  ok('zero page exceptions', errors.length === 0, errors.slice(0, 3));

  console.log(fails ? '\nDO-TEXSCALE: ' + fails + ' FAILURES' : '\nALL LIVE CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
