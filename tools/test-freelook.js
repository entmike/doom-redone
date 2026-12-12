// tools/test-freelook.js — FREE-LOOK branch gate (vm, real doom1.wad, E1M1).
// DEVIATION: vertical mouse-look (viewpitch). Vanilla 1.10 cannot look
// up/down at all — the horizon is a fixed projection center.
//  1) pitch-0 regression: the branch engine's E1M1 fullscreen frame must be
//     BYTE-IDENTICAL to the pre-branch engine (free-look~1) — the pitch path
//     is an exact no-op at zero.
//  2) anchors: R_SetupFrame folds viewpitch into centery/centeryfrac and the
//     yslope horizon by exactly round(pitch * RENDER_SCALE) physical rows;
//     the yslope table TRANSLATES by that many rows.
//  3) whole-frame translation: walls, floor/ceiling planes, sky and world
//     sprites all anchor to those same three values, so a pitched frame
//     must equal the pitch-0 frame shifted down by exactly that many rows,
//     pixel-exact over the overlap (rows with no counterpart are skipped).
//     Checked WORLD-ONLY (psprites stripped) because the weapon is pinned,
//     not translated — see 3b.
//  3b) weapon pin (ZDoom-style): R_DrawPSprite adds the pitch offset back
//     into texturemid, so the gun's drawn pixel SET and PIXEL VALUES must be
//     identical at pitch 0 and at +/-40/clamped — at scale 1 and 2.
//  4) clamps/safety: |rows| <= viewheight/2 physical, R_SetViewPitch clamps
//     the accumulator, NaN-safe, geometry changes re-fold without drift.
//  5) purity: game.js / p_saveg.js never mention viewpitch (ticcmd, demo
//     replay, RNG order and saves are untouched by design).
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

// Boot engine+game on a real WAD map (same seam recipe as test-highres).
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
    G_InitNew(2, 1, 1);
  `, ctx);
  return ctx;
}
const run = (ctx, e) => vm.runInContext(e, ctx);
const newSrc = fs.readFileSync(path.join(root, 'src/engine.js'), 'utf8');

function renderHash(ctx, s) {
  return JSON.parse(run(ctx, `(function(){
    if (typeof R_SetViewPitch === 'function') R_SetViewPitch(0);
    if (typeof setRenderScale === 'function') setRenderScale(${s});
    R_SetViewSize(11, 0); R_ExecuteSetViewSize();
    R_RenderPlayerView(G.players[0]);
    var b = viewbuffer.subarray(0, RW * RH), h = 0, nb = 0;
    for (var i = 0; i < b.length; i++) { h = (Math.imul(h, 31) + (b[i] >>> 0)) | 0; if (b[i] !== 0xff000000) nb++; }
    return JSON.stringify({h:h, nb:nb, n:b.length});
  })()`));
}

// ---- 1. pitch-0 A/B regression vs the pre-branch engine
let oldSrc = null;
const repo = JSON.stringify(root).slice(1, -1);
try {
  execSync('git -C ' + repo + ' rev-parse free-look~1', { stdio: 'pipe' });
  oldSrc = execSync('git -C ' + repo + ' show free-look~1:src/engine.js',
    { maxBuffer: 64 * 1024 * 1024 }).toString();
} catch (e) { console.log('note - free-look~1:src/engine.js unavailable; A/B skipped'); }

const ctxNew = boot(newSrc);
const n0 = renderHash(ctxNew, 1);
check('pitch-0: scale-1 E1M1 renders (mostly non-black)', n0.nb > n0.n * 0.5, n0);
if (oldSrc) {
  const o0 = renderHash(boot(oldSrc), 1);
  check('pitch-0 frame BYTE-IDENTICAL to pre-branch engine (free-look~1)',
    o0.h === n0.h, { old: o0.h, new: n0.h });
}

// ---- 2/3. anchors + whole-frame translation
function translateCheck(ctx, pitch, s) {
  return JSON.parse(run(ctx, `(function(){
    var pl = G.players[0], savePs = pl.psprites;
    pl.psprites = [];   // WORLD-ONLY: the weapon is pinned, tested separately
    R_SetViewPitch(0);
    if (typeof setRenderScale === 'function') setRenderScale(${s});
    R_SetViewSize(11, 0); R_ExecuteSetViewSize();
    R_RenderPlayerView(pl);
    var f0 = Uint32Array.from(viewbuffer.subarray(0, RW * RH));
    var rw0 = RW, rh0 = RH;
    R_SetViewPitch(${pitch});
    R_RenderPlayerView(pl);
    var rows = pitchRowsApplied;
    var bad = 0, first = null;
    // pitched[Y] == flat[Y - rows] for every row with a counterpart:
    // rows>0 (image slid down) -> Y in [rows, RH); rows<0 -> Y in [0, RH+rows).
    var yStart = Math.max(0, rows), yEnd = Math.min(rh0, rh0 + rows);
    for (var y = yStart; y < yEnd; y++) {
      var y0 = y - rows, base = y * rw0, base0 = y0 * rw0;
      for (var x = 0; x < rw0; x++) {
        if (viewbuffer[base + x] !== f0[base0 + x]) {
          bad++;
          if (first === null) first = [y, x, viewbuffer[base + x] >>> 0, f0[base0 + x] >>> 0];
        }
      }
    }
    var hash = (function(){var h=0;for(var i=0;i<viewbuffer.length;i++)h=(Math.imul(h,31)+(viewbuffer[i]>>>0))|0;return h;})();
    pl.psprites = savePs;
    return JSON.stringify({rows: rows, bad: bad, first: first,
      overlap: (yEnd - yStart) * rw0, hash: hash});
  })()`));
}
for (const [pitch, s] of [[40, 1], [-40, 1], [17, 1], [1000, 1], [40, 2]]) {
  const t = translateCheck(ctxNew, pitch, s);
  check(`translation @pitch=${pitch} scale=${s}: rows=${t.rows} overlap=${t.overlap}px pixel-EXACT`,
    t.bad === 0, t);
}
// pitched frames must actually differ from flat (sanity: pitch does something)
{
  const h0 = JSON.parse(run(ctxNew, `(function(){
    var pl = G.players[0], savePs = pl.psprites; pl.psprites = [];
    R_SetViewPitch(0); setRenderScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
    R_RenderPlayerView(pl);
    var b=viewbuffer.subarray(0,RW*RH),h=0;for(var i=0;i<b.length;i++)h=(Math.imul(h,31)+(b[i]>>>0))|0;
    pl.psprites = savePs;
    return JSON.stringify({h:h});
  })()`));
  const t40 = translateCheck(ctxNew, 40, 1);
  check('pitch=40 frame differs from pitch=0 frame', t40.hash !== h0.h, { t40: t40.hash, h0: h0.h });
}

// ---- 3b. WEAPON PIN (ZDoom-style): the gun must NOT translate with the
// world. Method: diff-mask A(x_pitch, gun) - A(x_pitch, no-gun) extracts the
// gun's drawn pixels at that pitch. Mask MEMBERSHIP is coincidence-sensitive
// (a gun texel that happens to equal the world pixel behind it is invisible
// to the diff, and the world behind shifts with pitch) — so pinning is
// asserted on the two coincidence-free invariants instead:
//   - identical silhouette BBOX across pitches (a welded gun's bbox would
//     move by +/-rows — that shift is the teeth of this check), and
//   - ZERO texel differences over the UNION of both confirmed gun pixel
//     sets (every gun-confirmed pixel keeps its exact color at any pitch).
// Membership flips are reported as a skirt (must stay < 5% — pure noise).
{
  const gun = JSON.parse(run(ctxNew, `(function(){
    var pl = G.players[0];
    setRenderScale(1);
    for (var i = 0; i < 40; i++) G_Ticker();       // raise the pistol, settle
    var save = pl.psprites, n = 0;
    if (save) for (var k = 0; k < save.length; k++) if (save[k] && save[k].state) n++;
    if (!n) { return JSON.stringify({err: 'no raised psprite after 40 tics'}); }
    function render(pitch, withGun, s) {
      setRenderScale(s);
      pl.psprites = withGun ? save : [];
      R_SetViewPitch(pitch);
      R_SetViewSize(11, 0); R_ExecuteSetViewSize();
      for (var si = 0; si < 30; si++) R_SetupFrame(pl);  // settle sway to exact rest
      R_RenderPlayerView(pl);
      return Uint32Array.from(viewbuffer.subarray(0, RW * RH));
    }
    function maskOf(w, n2) {
      var m = new Uint8Array(w.length);
      for (var i = 0; i < w.length; i++) m[i] = w[i] !== n2[i] ? 1 : 0;
      return m;
    }
    function bbox(m, w) {
      var x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
      for (var i = 0; i < m.length; i++) if (m[i]) {
        n++; var y = (i / w) | 0, x = i % w;
        if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
      }
      return {n: n, x0: x0, y0: y0, x1: x1, y1: y1};
    }
    var out = {};
    for (const s of [1, 2]) {
      var A = render(0, true, s), An = render(0, false, s);
      var mA = maskOf(A, An);
      var rec = {base: bbox(mA, 320 * s), cases: []};
      for (const p of [40, -40, 1000]) {
        var B = render(p, true, s), Bn = render(p, false, s);
        var mB = maskOf(B, Bn);
        var texelBad = 0, memFlip = 0;
        for (var i = 0; i < A.length; i++) {
          if ((mA[i] || mB[i]) && A[i] !== B[i]) texelBad++;
          if (mA[i] !== mB[i]) memFlip++;
        }
        rec.cases.push({p: p, bbox: bbox(mB, 320 * s), texelBad: texelBad, memFlip: memFlip});
      }
      out['s' + s] = rec;
    }
    pl.psprites = save;
    R_SetViewPitch(0);
    return JSON.stringify(out);
  })()`));
  if (gun.err) {
    check('fixture: pistol psprite raised after 40 tics', false, gun);
  } else {
    for (const s of [1, 2]) {
      const rec = gun['s' + s];
      check(`scale ${s}: fixture draws the gun (${rec.base.n} px)`, rec.base.n > 100, rec.base);
      for (const c of rec.cases) {
        const box = b => [b.x0, b.y0, b.x1, b.y1].join(',');
        const sameBox = box(c.bbox) === box(rec.base);
        check(`scale ${s} pitch ${c.p}: gun silhouette bbox IDENTICAL (${box(rec.base)}; weld would shift y by rows)`,
          sameBox, { base: rec.base, got: c.bbox });
        check(`scale ${s} pitch ${c.p}: gun texels unchanged (union mask, ${c.texelBad} bad)`,
          c.texelBad === 0, c);
        check(`scale ${s} pitch ${c.p}: membership flips are coincidence skirt only (${c.memFlip})`,
          c.memFlip <= 0.05 * rec.base.n, c);
      }
    }
  }
}

// ---- 3c. SKY CLAMP (DEVIATION): free-look up outdoors must NOT tile the
// 128-row sky panorama. Vanilla's &127 row mask wraps negative texture rows
// (looking up: frac row = y - pitch < 0) into repeated bands. Fixture: the
// gen_box_map room with its ceiling patched to F_SKY1 and a real WAD wall
// texture (BRICKV4 -> STARTAN2, same 8-byte name windows). At pitch +84 the
// top ~84 rows are clamped to texel row 0 => each sampled column carries a
// >=60-row CONSTANT-color run from y=0 whose color equals the pitch-0
// top-row texel (edge replication). The wrap would break the run at y=1
// (texel (y-84)&127 varies) — that is the teeth. Plus A/B: the pitch-0 box
// frame must be byte-identical to the PRE-BRANCH engine (frac is never
// negative at pitch 0, so the clamped pass must be a no-op there).
let boxOk = false;
{
  const boxPath = '/tmp/freelook-box.json';
  try {
    execSync(`python3 ${JSON.stringify(path.join(root, 'tools/gen_box_map.py'))} ${JSON.stringify(boxPath)}`, { stdio: 'pipe' });
    const bj = JSON.parse(fs.readFileSync(boxPath, 'utf8'));
    const submit = (b64, recSize, expect, replace, offsets) => {
      const b = Buffer.from(b64, 'base64');
      let hits = 0;
      for (let o = 0; o + recSize <= b.length; o += recSize)
        for (const off of offsets) {
          const at = o + off;
          if (b.slice(at, at + 8).equals(expect)) { replace.copy(b, at); hits++; }
        }
      return [b.toString('base64'), hits];
    };
    const F72 = Buffer.from('FLOOR7_2', 'latin1');
    const SKYN = Buffer.concat([Buffer.from('F_SKY1', 'latin1'), Buffer.alloc(2)]);
    const BRK = Buffer.from('BRICKV4\0', 'latin1');
    const STA = Buffer.from('STARTAN2', 'latin1');
    const [sectB64, ceilHits] = submit(bj.lumps.SECTORS, 26, F72, SKYN, [12]);
    const [sideB64, wallHits] = submit(bj.lumps.SIDEDEFS, 30, BRK, STA, [4, 12, 20]);
    if (!ceilHits || !wallHits) throw new Error(`patch hits ceil=${ceilHits} wall=${wallHits}`);
    bj.lumps.SECTORS = sectB64; bj.lumps.SIDEDEFS = sideB64;
    ctxNew.__box = JSON.stringify(bj);
    boxOk = true;
  } catch (e) { console.log('note - sky box fixture unavailable: ' + e.message); }
}

const skyBoxRender = (c, pitchExpr) => JSON.parse(run(c, `(function(){
  G.currentMapJson = JSON.parse(__box); G_InitNew(2, 1, 1);
  if (typeof R_SetViewPitch === 'function') R_SetViewPitch(${pitchExpr});
  setRenderScale(1); R_SetViewSize(11, 0); R_ExecuteSetViewSize();
  R_RenderPlayerView(G.players[0]);
  var b = viewbuffer.subarray(0, RW * RH), h = 0;
  for (var i = 0; i < b.length; i++) h = (Math.imul(h, 31) + (b[i] >>> 0)) | 0;
  return JSON.stringify({h:h});
})()`));

if (boxOk) {
  // old-engine A/B on the sky box (pitch-0 identity of the sky pass)
  if (oldSrc) {
    const oldCtx = boot(oldSrc);
    oldCtx.__box = ctxNew.__box;
    const ho2 = skyBoxRender(oldCtx, 0);
    const hn2 = skyBoxRender(ctxNew, 0);
    check('sky box pitch-0 frame BYTE-IDENTICAL to pre-branch engine (clamp is a no-op at 0)',
      ho2.h === hn2.h, { old: ho2.h, new: hn2.h });
  }
  const sky = JSON.parse(run(ctxNew, `(function(){
    G.currentMapJson = JSON.parse(__box); G_InitNew(2, 1, 1);
    for (var i = 0; i < 5; i++) G_Ticker();     // settle viewz
    setRenderScale(1);
    R_SetViewPitch(0); R_SetViewSize(11, 0); R_ExecuteSetViewSize();
    R_RenderPlayerView(G.players[0]);
    var A = Uint32Array.from(viewbuffer.subarray(0, RW * RH));
    R_SetViewPitch(84); R_RenderPlayerView(G.players[0]);
    var B = Uint32Array.from(viewbuffer.subarray(0, RW * RH));
    var out = {rows: pitchRowsApplied, cols: []};
    var xs = [100, 160, 220];
    for (var k = 0; k < xs.length; k++) {
      var x = xs[k], run = 1;
      while (run < RH && B[run * RW + x] === B[x]) run++;
      out.cols.push({x: x, run: run, edgeEq: B[x] === A[x],
        top: B[x] >>> 0, top0: A[x] >>> 0});
    }
    R_SetViewPitch(0);
    return JSON.stringify(out);
  })()`));
  check('sky fixture: pitch folded to 84 rows', sky.rows === 84, sky);
  for (const c of sky.cols) {
    check(`sky @x=${c.x}: constant clamped run from y=0 (${c.run} rows; &127 wrap would break it at y=1)`,
      c.run >= 60, c);
    check(`sky @x=${c.x}: run color == true row-0 texel (edge replication == pitch-0 top row)`,
      c.edgeEq === true, c);
  }
}

// ---- 3d. WEAPON SWAY (DEVIATION): the pin correction eases toward the
// applied rows (R_UpdateSway, K=0.25/frame, snap <0.25 rows), so a flick
// leaves the gun trailing up to FREELOOK_SWAY_MAXLAG*SCALE rows and a held
// pitch settles to the EXACT pinned frame. Asserts: exact single-frame ease
// (0 -> 80 gives sway 20.0), monotone with no overshoot, exact settle, and
// the end-to-end droop: one frame after an 80-row jump the gun silhouette
// sits exactly maxLag (8, scale 1) rows BELOW its flat position; 30 frames
// later it is back on it. Without sway the first render would already be
// settled and the mid-flick check fails — that is the teeth.
{
  const sway = JSON.parse(run(ctxNew, `(function(){
    setRenderScale(1);
    var pl = G.players[0];
    for (var i = 0; i < 40; i++) G_Ticker();           // raise pistol (same fixture as 3b)
    var save = pl.psprites;
    function settle(n) { for (var k = 0; k < n; k++) R_SetupFrame(pl); }
    var out = {};
    R_SetViewPitch(0); R_SetViewSize(11, 0); R_ExecuteSetViewSize(); settle(30);
    out.rest = {sway: pitchSway, rows: pitchRowsApplied};
    R_SetViewPitch(80);
    R_SetupFrame(pl);                                   // fold rows=80; ease one frame
    out.step1 = pitchSway;                              // exactly 80*K == 20
    var mono = true, over = false, prev = pitchSway;
    for (var k2 = 0; k2 < 30; k2++) {
      R_SetupFrame(pl);
      if (pitchSway < prev) mono = false;
      if (pitchSway > 80) over = true;
      prev = pitchSway;
    }
    out.settled = pitchSway;                            // EXACTLY 80 (snap)
    out.monotone = mono; out.noOvershoot = !over;
    // end-to-end droop proof via the gun's drawn silhouette
    function gunTop() {
      pl.psprites = save;
      R_RenderPlayerView(pl);
      var w = Uint32Array.from(viewbuffer.subarray(0, RW * RH));
      pl.psprites = [];
      R_RenderPlayerView(pl);
      var n2 = Uint32Array.from(viewbuffer.subarray(0, RW * RH));
      pl.psprites = save;
      var y0 = 1e9;
      for (var i2 = 0; i2 < w.length; i2++) if (w[i2] !== n2[i2]) {
        var y = (i2 / RW) | 0; if (y < y0) y0 = y;
      }
      return y0;
    }
    R_SetViewPitch(0); settle(30);
    out.flatTop = gunTop();
    R_SetViewPitch(80); R_SetupFrame(pl);               // one frame of lag (gap 80 -> cap 8)
    out.midFlickTop = gunTop();
    settle(30);
    out.settledTop = gunTop();
    R_SetViewPitch(0); settle(30);
    return JSON.stringify(out);
  })()`));
  check('sway rest: sway==rows==0 exact', sway.rest.sway === 0 && sway.rest.rows === 0, sway.rest);
  check('sway single-frame ease 0->80 == 20 exactly (K=0.25)', sway.step1 === 20, sway);
  check('sway monotone, no overshoot past target', sway.monotone === true && sway.noOvershoot === true, sway);
  check('held pitch settles to EXACT applied rows (snap)', sway.settled === 80, sway);
  check(`mid-flick gun droops exactly maxLag rows (flat ${sway.flatTop} -> flick ${sway.midFlickTop})`,
    sway.midFlickTop === sway.flatTop + 8, sway);
  check('settled gun row == flat-pitch gun row (pin invariant intact at rest)',
    sway.settledTop === sway.flatTop, sway);
}
// ---- 4. anchors, clamps, NaN, scale-independence (no render needed)
const anchors = JSON.parse(run(ctxNew, `(function(){
  R_SetViewPitch(0); setRenderScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  var ys0 = Int32Array.from(yslope.subarray(0, viewheight));
  R_SetViewPitch(1e9); R_UpdatePitch();
  var hi = {vp: viewpitch, rows: pitchRowsApplied, centery: centery, lim: (viewheight/RENDER_SCALE/2)|0};
  R_SetViewPitch(-1e9); R_UpdatePitch();
  var lo = {vp: viewpitch, rows: pitchRowsApplied, centery: centery};
  viewpitch = NaN; R_UpdatePitch();
  var nan = {rows: pitchRowsApplied, centery: centery, base: centeryBase};
  R_SetViewPitch(40); R_UpdatePitch();
  var p40 = {centery: centery, rows: pitchRowsApplied,
    cfracOk: centeryfrac === (centery << FRACBITS)};
  var yshift = 0;
  for (var i = 40; i < viewheight; i++) if (yslope[i] !== ys0[i - 40]) yshift++;
  var horizonOk = yslope[(viewheight / 2 | 0) + 40] === ys0[viewheight / 2 | 0];
  return JSON.stringify({hi: hi, lo: lo, nan: nan, p40: p40, yshift: yshift, horizonOk: horizonOk});
})()`));
check('clamp hi: pitch=1e9 -> vp=100, rows=100, centery=viewheight (horizon at edge)',
  anchors.hi.vp === 100 && anchors.hi.rows === 100 && anchors.hi.centery === anchors.hi.lim * 2, anchors.hi);
check('clamp lo: pitch=-1e9 -> rows=-100, centery=0',
  anchors.lo.rows === -100 && anchors.lo.centery === 0, anchors.lo);
check('NaN pitch is safe (re-folds to rows=0, centery=base)',
  anchors.nan.rows === 0 && anchors.nan.centery === anchors.nan.base, anchors.nan);
check('pitch=40: centery=base+40, centeryfrac exact',
  anchors.p40.centery === 140 && anchors.p40.cfracOk, anchors.p40);
check('yslope table translates by exactly 40 rows (horizon fold)',
  anchors.yshift === 0 && anchors.horizonOk, anchors);

const sc2 = JSON.parse(run(ctxNew, `(function(){
  setRenderScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  R_SetViewPitch(40); R_UpdatePitch();
  return JSON.stringify({rows: pitchRowsApplied, centery: centery, base: centeryBase, vh: viewheight});
})()`));
check('scale 2: pitch 40 logical -> 80 PHYSICAL rows (same visual angle at any scale)',
  sc2.rows === 80 && sc2.centery === sc2.base + 80, sc2);

// geometry change re-folds against the new base (no drift accumulation)
const refold = JSON.parse(run(ctxNew, `(function(){
  setRenderScale(1); R_SetViewSize(7,0); R_ExecuteSetViewSize();   // windowed: vh=112
  R_SetViewPitch(40); R_UpdatePitch();
  var w = {rows: pitchRowsApplied, centery: centery, base: centeryBase, vh: viewheight};
  R_SetViewSize(11,0); R_ExecuteSetViewSize();                     // back to fullscreen
  R_SetViewPitch(0); R_UpdatePitch(); R_SetViewPitch(40); R_UpdatePitch();
  var f = {rows: pitchRowsApplied, centery: centery, base: centeryBase};
  return JSON.stringify({w: w, f: f});
})()`));
check('windowed (blocks=7): pitch folds against the windowed base',
  refold.w.base === 56 && refold.w.rows === 40 && refold.w.centery === 96, refold.w);
check('return to fullscreen: re-fold is exact (no drift)',
  refold.f.rows === 40 && refold.f.centery === refold.f.base + 40, refold.f);

try {
  run(ctxNew, `R_SetViewSize(7,0); R_ExecuteSetViewSize(); R_SetViewPitch(40); R_RenderPlayerView(G.players[0]);`);
  check('windowed render at pitch 40 survives', true);
} catch (e) { check('windowed render at pitch 40 survives', false, e.message); }

// ---- 5. loadMap re-centers (every level-load seam goes through loadMap)
const rst = JSON.parse(run(ctxNew, `(function(){
  R_SetViewPitch(50);
  var before = viewpitch;
  loadMap(G.currentMapJson);
  return JSON.stringify({before: before, after: viewpitch, rows: pitchRowsApplied});
})()`));
check('loadMap re-centers the horizon (pitch=0, fold stale)',
  rst.before === 50 && rst.after === 0 && rst.rows === null, rst);

// ---- 6. structural purity: demos/saves/RNG never see pitch
const gameSrc = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
check('game.js never references viewpitch (ticcmd/demo purity)', !gameSrc.includes('viewpitch'));
const saveSrc = fs.readFileSync(path.join(root, 'src/p_saveg.js'), 'utf8');
check('p_saveg.js never references viewpitch (saves untouched)', !saveSrc.includes('viewpitch'));
const mainSrc = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
check('main.js wires movementY through R_SetViewPitch',
  /R_SetViewPitch\(viewpitch - e\.movementY \* gain\)/.test(mainSrc));
check('main.js: freelook toggle flag + ch-freelook wiring + PITCH readout',
  /let freelookEnabled = true;/.test(mainSrc) && /ch-freelook/.test(mainSrc) && /PITCH:/.test(mainSrc));
check('main.js: keyboard pitch wiring (PageUp/Down held, dt-scaled, blur-safe, scroll-swallowed)',
  /keys\['PageUp'\]/.test(mainSrc) && /keys\['PageDown'\]/.test(mainSrc) &&
  /FREELOOK_KEY_PITCH_RATE \* dt/.test(mainSrc) &&
  /'PageUp','PageDown'\]\.includes/.test(mainSrc) &&
  /function releaseAllKeys\(\) \{[\s\S]{0,220}keyPitchAt = 0;/.test(mainSrc));
// Mousewalk: freelook branch MUST come first in the handler (that ordering
// IS the override), consumption double-gated and balance-zeroed every tic.
check('main.js: mousewalk wiring (freelook-first handler, gated consume, checkbox)',
  /let tradMouseY = false;/.test(mainSrc) &&
  /R_SetViewPitch\(viewpitch - e\.movementY \* gain\)[\s\S]{0,300}\} else if \(tradMouseY\) \{[\s\S]{0,340}mousey = Math\.trunc\(\(\(-e\.movementY\) << 2\) \* \(mouseSensitivity \+ 5\) \/ 10\);/.test(mainSrc) &&
  /if \(tradMouseY && !freelookEnabled\) fwd \+= mousey;\s*\n\s*mousey = 0;/.test(mainSrc) &&
  /ch-tradmousey/.test(mainSrc));
// Audit item 1 FIX: mouse aggregation must be the gospel EVENT-TIME model —
// per-event <<2 + *(sens+5)/10 trunc with ASSIGN (last-event-wins), the
// i_video.c:254 zero-motion filter, and direct consume (no per-tic rescale).
check('main.js: mouse model is event-time C pipeline (assign, zero-filter, direct consume)',
  /mousex = Math\.trunc\(\(e\.movementX << 2\) \* \(mouseSensitivity \+ 5\) \/ 10\);/.test(mainSrc) &&
  /if \(e\.movementX \|\| e\.movementY\) \{/.test(mainSrc) &&
  !/mousex \+= e\.movementX;/.test(mainSrc) &&
  !/mousey \+= e\.movementY;/.test(mainSrc) &&
  /turn -= mousex \* 8;/.test(mainSrc) &&
  /side \+= \(mousex \* 2\);/.test(mainSrc) &&
  !/Math\.trunc\(\(mousex << 2\)/.test(mainSrc) &&   // old per-tic rescale gone
  !/Math\.trunc\(\(mousey << 1\)/.test(mainSrc));    // old mousewalk <<1 tap gone
const htmlSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
check('index.html ships the FREELOOK checkbox (checked by default)',
  /id="ch-freelook" checked/.test(htmlSrc));
check('index.html ships the MOUSEWALK checkbox (unchecked by default)',
  /id="ch-tradmousey">MOUSEWALK<\/label>/.test(htmlSrc) && !/id="ch-tradmousey" checked/.test(htmlSrc));
check('engine sky pass uses the clamped column (R_DrawColumnSky)',
  /R_DrawColumnSky\(\);   \/\/ DEVIATION free-look: clamped sky rows/.test(newSrc));
check('engine: sway ease hooked into R_SetupFrame (every rendered frame)',
  /R_UpdatePitch\(\);[\s\S]{0,120}R_UpdateSway\(\);/.test(newSrc) &&
  /function R_UpdateSway\(\)/.test(newSrc));
check('DEVIATION tags present (engine + main)',
  newSrc.includes('DEVIATION (free-look') && mainSrc.includes('DEVIATION (free-look'));

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);