// tools/test-highres.js — HIGH-RES branch gate (vm, real doom1.wad, E1M1).
//  1) scale-1 regression: the branch engine's fullscreen frame must be
//     BYTE-IDENTICAL to the pre-branch (main:) engine's frame.
//  2) scales 2/3/4: physical raster resizes, render stays non-black, frames
//     actually differ (real re-render, not the old buffer), windowed
//     setblocks view insets/scales correctly, LOW detail at 2x survives.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');
const root = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('ok   -', name);
  else { failures++; console.log('FAIL -', name, extra === undefined ? '' : JSON.stringify(extra)); }
}

// Boot engine+game on a real WAD map (same seam recipe as test-wad-live).
function boot(engineSrc, wadName, mapName) {
  wadName = wadName || 'doom1.wad'; mapName = mapName || 'E1M1';
  const ctx = vm.createContext({ console, Buffer, performance: { now: () => Date.now() } });
  require('./wadboot-host')(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/tables.js'), 'utf8'), ctx, { filename: 'src/tables.js' });
  vm.runInContext(engineSrc, ctx, { filename: 'engine.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'src/game.js'), 'utf8'), ctx, { filename: 'game.js' });
  const buf = fs.readFileSync(path.join(root, 'wads', wadName));
  ctx.__buf = buf;
  vm.runInContext(`
    globalThis.__buf = new Uint8Array(__buf);
    WadInstall.install(WAD.load(__buf.buffer));
    WadInstall.applyBundles();
    var __cache = {}; WadInstall.seedTitleCache(__cache);
    G.loadMap = loadMap;
    SndCall = function(){};
    G.currentMapJson = __cache[${JSON.stringify(mapName)}];
    G_InitNew(2, ${wadName === 'DOOM2.wad' ? 0 : 1}, ${wadName === 'DOOM2.wad' ? 1 : 1});
  `, ctx);
  return ctx;
}
const run = (ctx, e) => vm.runInContext(e, ctx);

// Render at scale s into the physical raster and hash it + count non-black.
function renderAt(ctx, s, blocks, detail) {
  return JSON.parse(run(ctx, `(function(){
    if (typeof setRenderScale === 'function') setRenderScale(${s});
    R_SetViewSize(${blocks}, ${detail}); R_ExecuteSetViewSize();
    R_RenderPlayerView(G.players[0]);
    var b = viewbuffer.subarray(0, RW * RH);
    var h = 0, nb = 0;
    for (var i = 0; i < b.length; i++) { h = (Math.imul(h, 31) + (b[i] >>> 0)) | 0; if (b[i] !== 0xff000000) nb++; }
    return JSON.stringify({RW:RW, RH:RH, h:h, nb:nb, n:b.length,
      ww:viewwindowx, wy:viewwindowy, sw:scaledviewwidth, vh:viewheight, vw:viewwidth});
  })()`));
}
// Old engine: no RW/RH/setRenderScale — hash the plain 320x200 viewbuffer.
function renderOld(ctx) {
  return JSON.parse(run(ctx, `(function(){
    R_SetViewSize(11, 0); R_ExecuteSetViewSize();
    R_RenderPlayerView(G.players[0]);
    var b = viewbuffer, h = 0, nb = 0;
    for (var i = 0; i < b.length; i++) { h = (Math.imul(h, 31) + (b[i] >>> 0)) | 0; if (b[i] !== 0xff000000) nb++; }
    return JSON.stringify({RW:320, RH:200, h:h, nb:nb, n:b.length});
  })()`));
}

// ---- new engine: scale 1 must render and match pre-branch byte-for-byte
const ctxNew = boot(fs.readFileSync(path.join(root, 'src/engine.js'), 'utf8'));
const n1 = renderAt(ctxNew, 1, 11, 0);
check('scale 1 fullscreen raster is 320x200', n1.RW === 320 && n1.RH === 200, n1);
check('scale 1 renders the view (mostly non-black)', n1.nb > n1.n * 0.5, n1);

// Baseline = the commit high-res branched from. Pinned via high-res~1 so it
// survives main advancing (after the merge, main:src/engine.js IS the new
// engine — comparing against it proves nothing).
let oldSrc = null;
const repo = JSON.stringify(root).slice(1, -1);
try {
  execSync('git -C ' + repo + ' rev-parse high-res~1', { stdio: 'pipe' });
  oldSrc = execSync('git -C ' + repo +
    ' show high-res~1:src/engine.js', { maxBuffer: 64 * 1024 * 1024 }).toString();
} catch (e) { console.log('note - high-res~1:src/engine.js unavailable; A/B skipped'); }
if (oldSrc) {
  const o = renderOld(boot(oldSrc));
  const n1b = renderAt(ctxNew, 1, 11, 0);
  check('scale-1 frame BYTE-IDENTICAL to pre-branch engine', o.h === n1b.h, { old: o.h, new: n1b.h });
}

// ---- scales 2..4
let prev = n1.h;
for (const s of [2, 3, 4]) {
  const r = renderAt(ctxNew, s, 11, 0);
  check(`scale ${s} fullscreen raster is ${320 * s}x${200 * s}`, r.RW === 320 * s && r.RH === 200 * s, r);
  check(`scale ${s} renders the view (mostly non-black)`, r.nb > r.n * 0.5, r);
  check(`scale ${s} frame differs from previous scale (real re-render)`, r.h !== prev, { h: r.h });
  prev = r.h;
}

// ---- windowed view at 2x: physical geometry scales with blocks
const w2 = renderAt(ctxNew, 2, 8, 0);
check('2x windowed: scaledviewwidth == 8*32*2, viewheight == ((8*168/10)&~7)*2',
  w2.sw === 512 && w2.vh === ((8 * 168 / 10) & ~7) * 2, w2);
check('2x windowed: view window centered inset', w2.ww === (640 - 512) >> 1, w2);

// ---- the border pass must NOT eat the rendered view (live user repro: '-'
// shrink blacked the whole 3D view at S>1 — R_DrawViewBorder right-strip loop
// started at column index instead of row+side+w absolute).
for (const s of [1, 2, 4]) {
  const c = JSON.parse(run(ctxNew, `(function(){
    setRenderScale(${s}); R_SetViewSize(7,0); R_ExecuteSetViewSize();
    R_RenderPlayerView(G.players[0]);
    function cen(){var n=0,t=0;
      for(var y=viewwindowy;y<viewwindowy+viewheight;y+=2)
        for(var x=viewwindowx;x<viewwindowx+scaledviewwidth;x+=2){t++;var v=viewbuffer[y*RW+x];if(v) n++;}
      return Math.round(100*n/t);}
    var before=cen();
    R_DrawViewBorder();
    var after=cen();
    // border region itself (row above the view) must be non-black too
    var bn=0,bt=0;
    for(var x=viewwindowx;x<viewwindowx+scaledviewwidth;x+=2){bt++;if(viewbuffer[(viewwindowy-1)*RW+x])bn++;}
    return JSON.stringify({before:before,after:after,borderPct:Math.round(100*bn/bt)});
  })()`));
  check(`scale ${s}: R_DrawViewBorder preserves the rendered view`, c.before > 90 && c.after > 90, c);
  check(`scale ${s}: border strip above view is drawn`, c.borderPct > 90, c);
}
check('2x windowed renders', w2.nb > w2.n * 0.3, w2);

// ---- LOW detail toggle at 2x must not throw (detailshift pair-writes on RW stride)
try {
  renderAt(ctxNew, 2, 11, 1);
  check('2x LOW detail render survives', true);
} catch (e) { check('2x LOW detail render survives', false, e.message); }

// ---- back-and-forth scale switch leaves a sane scale-1 raster
const back = renderAt(ctxNew, 1, 11, 0);
check('switching back to scale 1 restores the 320x200 frame exactly',
  back.RW === 320 && back.h === n1.h, { back: back.h, first: n1.h });

// ---- MPOOLBIAS must track RW: maskedBase = lastopening - rw_x goes down to
// -rw_x (PHYSICAL space); a fixed 512 headroom threw 'Start offset -N is
// outside the bounds of the buffer' on DOOM2 MAP01 grates at 2x (and silently
// dropped masked-column writes below scale-crash on other maps).
for (const s of [1, 2, 4]) {
  run(ctxNew, `setRenderScale(${s}); R_SetViewSize(11,0); R_ExecuteSetViewSize();`);
  check(`scale ${s}: MPOOLBIAS >= RW`,
    run(ctxNew, `MPOOLBIAS >= RW`), { bias: run(ctxNew, 'MPOOLBIAS'), RW: run(ctxNew, 'RW') });
}

// ---- DOOM2 MAP01 at 2x (masked mid textures / grates exercise the openings
// pool at physical x offsets; the original user-reported crash)
try {
  const ctx2 = boot(fs.readFileSync(path.join(root, 'src/engine.js'), 'utf8'),
    'DOOM2.wad', 'MAP01');
  const r = JSON.parse(run(ctx2, `(function(){
    setRenderScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
    R_RenderPlayerView(G.players[0]);
    for (var i=0;i<35;i++) G_Ticker();
    R_RenderPlayerView(G.players[0]);
    var b = viewbuffer.subarray(0, RW*RH), nb=0;
    for (var i=0;i<b.length;i++) if (b[i] !== 0xff000000) nb++;
    return JSON.stringify({RW:RW, nb:nb, n:b.length});
  })()`));
  check('DOOM2 MAP01 renders at 2x without throwing', r.RW === 640 && r.nb > r.n * 0.5, r);
} catch (e) { check('DOOM2 MAP01 renders at 2x without throwing', false, e.message); }

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
