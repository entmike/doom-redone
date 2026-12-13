// do-texscale.js — live gate for the TEXTURE-SCALING experiment (DEVIATION).
// Boots E1M1 at render 2x (where the filter's effect is most visible),
// freezes a deterministic frame through the CDP pause seam
// (window.__togglePause — render keeps running while ticks are frozen),
// then switches modes live via applyTexScale and pins:
//   - wall-band viewbuffer pixels CHANGE in every mode (filters engage)
//   - span bands (ceilings+floors) respond in every mode (v2 scope)
//   - ROUND-TRIP: mode 0 after 1+2 === baseline BYTE-IDENTICALLY (pure fn
//     of mode; no state leaks); scene re-verified frozen before it
//   - TEX_SCALE_MODE / wallcolfunc / dropdown flip together
//   - localStorage 'doom-redone:texScale' survives a reload (no ?tex= param)
//   - zero page exceptions, clean #hud strip
// Screenshots are in-page viewbuffer dumps (never Page.captureScreenshot —
// it disturbs the surface between pixel captures) landing in
// ~/.hermes/cache/scratch/texscale-{original,smooth,mipmap}.png.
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
    // Pure viewbuffer dump via in-page canvas — NEVER Page.captureScreenshot:
    // screenshot calls made between pixel captures were observed (twice,
    // nondeterministically) to disturb the page surface and corrupt saved
    // baselines / round-trip comparisons. This dump is pixel-exact evidence.
    const b64 = await ev(`(function(){
      var rows = Math.floor(viewbuffer.length / RW);
      var cv = document.createElement('canvas'); cv.width = RW; cv.height = rows;
      var ctx = cv.getContext('2d');
      var img = ctx.createImageData(RW, rows);
      new Uint32Array(img.data.buffer).set(viewbuffer.subarray(0, RW * rows));
      ctx.putImageData(img, 0, 0);
      return cv.toDataURL('image/png');
    })()`);
    const p = SCRATCH + '/texscale-' + name + '.png';
    fs.writeFileSync(p, Buffer.from(String(b64).split(',')[1], 'base64'));
    console.log('shot (viewbuffer dump):', p);
  };
  const ready = async () => {
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      if (await ev(`(typeof player!=='undefined'&&player&&player.mo&&!window.isWiping())?'r':'w'`) === 'r') return true;
    }
    return false;
  };
  const URL0 = 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&res=1&tex=0&t=';

  await call('Runtime.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: URL0 + Date.now() });
  ok('page boots to a live level (?res=1&tex=0)', await ready());
  // ENGINE FRESHNESS: subresources (src/*.js) carry no cache buster — a
  // stale cached engine.js once produced chain-era luminance vectors from a
  // box-filter page (mystery numbers). Fail fast with a clear reason.
  const fresh = await ev(`(function(){
    var s = String(R_DrawColumnMip) + String(R_DrawSpanMip) + String(R_InitData) + String(setTexScale);
    return [/texBuildMips/, /texMips/, /flatHalf/, /ds_flatid/].some(function(re){ return re.test(s); }) ? 'STALE' : 'fresh';
  })()`);
  ok('engine.js is the current on-disk build (no stale cached renderers)', fresh === 'fresh', { fresh: fresh });

  // FREEZE FIRST: pause immediately after ready — zero tick window before
  // the baseline. (An earlier ordering normalized/unpaused ~800ms before
  // pausing; imp rush + animation translations then froze wherever poll
  // jitter landed, making cross-run numbers bimodal and letting the
  // mid-probe R_InitData stress see different scene states per run.)
  await ev(`window.__togglePause(); G.paused`);
  ok('pause seam active', (await ev(`G.paused`)) === true);

  // HERMETIC GEOMETRY + MODE: clear persisted keys, force fullscreen 2x,
  // explicit original mode, horizon centered, free-look state zeroed exactly
  // like loadMap (viewpitch/pitchSway/pitchRowsApplied) so the frozen frame
  // is a pure function of the map, not of pre-pause easing history.
  await ev(`(function(){
    try {
      localStorage.removeItem('doom-redone:renderScale');
      localStorage.removeItem('doom-redone:texScale');
      localStorage.removeItem('\\u2693DOOM\\u2693');
    } catch (e) {}
    viewpitch = 0; pitchSway = 0; pitchRowsApplied = null;
    if (window.applyResolution) applyResolution(1);
    R_SetViewSize(10, 0); R_ExecuteSetViewSize();
    if (window.applyTexScale) applyTexScale(0);
    R_SetViewPitch(0); pitchSway = 0;
    return 'ok';
  })()`);
  await sleep(800);
  const st0 = JSON.parse(await ev(`JSON.stringify({m: TEX_SCALE_MODE, rs: RENDER_SCALE,
    wall: wallcolfunc === R_DrawColumn, sel: (document.getElementById('ch-texscale')||{}).value})`));
  ok('baseline: mode original, 1x raster (the resolution the bright-distant bug appeared at), dropdown synced',
    st0.m === 0 && st0.rs === 1 && st0.wall === true && String(st0.sel) === '0', st0);

  // freeze happened right after ready() — see FREEZE FIRST above; nothing
  // to toggle here (a second __togglePause would UNPAUSE the scene).
  await sleep(200);

  // capture ORIGINAL frame — with a STATIC-FRAME GATE: two captures 300ms
  // apart must be identical, otherwise the scene isn't frozen and every
  // diff number below would be a lie. (Freeze-first ordering above makes
  // this deterministic; the gate is the belt-and-suspenders check.)
  await ev(`window.__texA = Uint32Array.from(viewbuffer); 'a'`);
  await sleep(300);
  const staticOK = await ev(`(function(){
    var B = viewbuffer, A = window.__texA, n = Math.min(A.length, B.length), d = 0;
    for (var i = 0; i < n; i++) if (A[i] !== B[i]) d++;
    return d;
  })()`);
  ok(`scene frozen for the diff: dual-capture delta = 0 (${staticOK} px)`, staticOK === 0);
  // Screenshots run AFTER each diff — Page.captureScreenshot with
  // captureBeyondViewport between captures was observed to disturb the page
  // surface (baseline contamination => bogus sky-band diffs in earlier runs).

  // BRIGHTNESS GUARD (user report: "distant area becomes bright with the
  // wrong colors where it should be just darker"): per-band mean luminance
  // of every filtered mode must never exceed mode 0's by more than TOL.
  // The index-chain defect measured +1..+20 per band; TOL=6 pins the class.
  const lumExpr = `(function(){
    var out = [], nb = 10;
    for (var b = 0; b < nb; b++) {
      var r0 = (RH * b / nb | 0), r1 = (RH * (b + 1) / nb | 0), s = 0, n = 0;
      for (var y = r0; y < r1; y++) for (var x = 0; x < RW; x++) {
        var p = viewbuffer[y * RW + x];
        s += (((p >> 16) & 0xff) * 3 + ((p >> 8) & 0xff) * 6 + (p & 0xff)) / 10; n++;
      }
      out.push(+(s / n).toFixed(2));
    }
    return JSON.stringify(out);
  })()`;
  const lum0 = JSON.parse(await ev(lumExpr));
  const snapExpr = `JSON.stringify({vp: viewpitch, ps: pitchSway, pra: pitchRowsApplied, cy: centery, vwy: viewwindowy, mode: TEX_SCALE_MODE, paused: G.paused})`;
  const TOL = 6;
  const guard = async (name) => {
    const lum = JSON.parse(await ev(lumExpr));
    const snap = JSON.parse(await ev(snapExpr));
    const worst = Math.max.apply(null, lum.map((v, i) => v - lum0[i]));
    ok(`${name} brightness guard: no band brighter than mode 0 by >${TOL} (worst ${worst > 0 ? '+' : ''}${worst.toFixed(2)})`,
      worst <= TOL, { lum0: lum0, mode: lum, snap: snap });
  };

  // switch to SMOOTH live
  await ev(`applyTexScale(2); TEX_SCALE_MODE`); await sleep(400);
  const st2 = JSON.parse(await ev(`JSON.stringify({m: TEX_SCALE_MODE,
    smooth: wallcolfunc === R_DrawColumnSmooth, pure: colfunc === R_DrawColumn,
    sel: (document.getElementById('ch-texscale')||{}).value,
    saved: localStorage.getItem('doom-redone:texScale')})`));
  ok('mode 2 live: wallcolfunc===Smooth, colfunc pristine, dropdown+storage synced',
    st2.m === 2 && st2.smooth === true && st2.pure === true && String(st2.sel) === '2' && st2.saved === '2', st2);

  // pixel diff: wall band must CHANGE; span bands (top 0-25% + bottom 80-100%
  // = ceilings + floors) must react to filtering too. The old "sky band
  // UNTOUCHED" assertion is obsolete from v2 on: those bands include ceiling/
  // floor flats, which are filtered BY DESIGN now. Sky itself draws through
  // R_DrawColumnSky, which no mode touches (gate-pinned via colfunc purity).
  const diff = JSON.parse(await ev(`(function(){
    var A = window.__texA, B = viewbuffer, n = Math.min(A.length, B.length);
    var RH_ = RH, skyEnd = (RH_ * 0.25 | 0) * RW, wallA = (RH_ * 0.35 | 0) * RW, wallB = (RH_ * 0.8 | 0) * RW;
    var wall = 0, span = 0, total = 0;
    for (var i = 0; i < n; i++) {
      if (A[i] !== B[i]) { total++; if (i >= wallA && i < wallB) wall++; else if (i < skyEnd || i >= wallB) span++; }
    }
    return JSON.stringify({ wall: wall, span: span, total: total, pix: n });
  })()`));
  ok(`smooth wall band filtered (${diff.wall} px changed)`, diff.wall > 500, diff);
  ok(`smooth span bands respond (ceilings+floors: ${diff.span} px changed)`, diff.span > 50, diff);
  await guard('smooth');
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
    var wall = 0, span = 0;
    var wallA = (RH * 0.35 | 0) * RW, wallB = (RH * 0.8 | 0) * RW;
    for (var i = 0; i < n; i++) {
      if (A[i] !== B[i]) { if (i >= wallA && i < wallB) wall++; else if (i < wallA || i >= wallB) span++; }
    }
    return JSON.stringify({ wall: wall, span: span });
  })()`));
  ok(`mipmap wall band filtered (${diff1.wall} px changed)`, diff1.wall > 200, diff1);
  ok(`mipmap span bands respond (ceilings+floors: ${diff1.span} px changed)`, diff1.span > 50, diff1);
  await guard('mipmap');
  await shot('mipmap');

  // LEVEL-LOAD STRESS (user report: black walls after transitions): save the
  // mode-1 frame, force the loadMap nulling path (bare R_InitData under mode
  // 1 — what every warp/next-level runs), render a frame, and the view must
  // be BYTE-IDENTICAL: no black window. (Cache-free box filter: nothing to
  // rebuild — this now pins that structural property.)
  await ev(`window.__texMip = Uint32Array.from(viewbuffer); 'save'`);
  await ev(`R_InitData(); TEX_SCALE_MODE`); await sleep(500);
  const TR = JSON.parse(await ev(`(function(){
    var A = window.__texMip, B = viewbuffer, n = Math.min(A.length, B.length), d = 0;
    for (var i = 0; i < n; i++) if (A[i] !== B[i]) d++;
    return JSON.stringify({ d: d, mode: TEX_SCALE_MODE });
  })()`));
  ok(`level-load stress: R_InitData under mode 1 keeps the frame byte-identical (${TR.d} px differ = 0)`, TR.d === 0 && TR.mode === 1, TR);

  // ROUND-TRIP IDENTITY: mode 0 after 1+2 must restore the baseline frame
  // BYTE-IDENTICALLY — filtering is a pure function of mode; no state leaks.
  const frozen = await ev(`G.paused === true`);
  ok('scene still frozen entering the round-trip leg', frozen === true, { frozen: frozen });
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
