// tools/test-automap.js — headless test for am_map.js (in-game automap).
// Boots WAD+tables+engine+game, loads E1M1 from the binary WAD,
// starts the map, renders, and asserts vanilla am_map.c behavior:
//   - Tab enters/exits; automapactive mirrors G.automapactive
//   - scale init: FD(min, .7) clamped by max (AM_LevelInit)
//   - window centered on player; follow mode tracks the player
//   - walls drawn: red WALLCOLORS pixels appear once lines are ML_MAPPED
//   - allmap (powerup 4) draws GRAYS+3 for unmapped lines
//   - zoom clamps at min/max scale; '0' go-big saves/restores
//   - marks: 'm' stores center point, 'c' clears; message strings gospel
//   - grid 'g' toggles; follow 'f' toggles with AMSTR messages
//   - cheat seq idkfa-like amap 'iddqd'-adjacent: b2 26 26 2e = "idfa"? no —
//     AM cheat is IDDT (0xb2 0x26 0x26 0x2e scrambled 'i','d','d','t')
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console, Buffer, performance: { now: () => 0 } });

require('./wadboot-host')(ctx);   // WAD-derived bundles (replaces deleted assets/*.js)
for (const f of ['src/tables.js', 'src/engine.js', 'src/game.js', 'src/am_map.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });

ctx.__map = JSON.parse(require('./wadboot-host').mapJSON(ctx, 'E1M1'));
const G = new Proxy({}, { get: (_, k) => ctx[k], set: (_, k, v) => { ctx[k] = v; return true; } });

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('ok   -', name);
  else { failures++; console.log('FAIL -', name, extra === undefined ? '' : JSON.stringify(extra)); }
}
const run = e => vm.runInContext(e, ctx);
const AM = run('AM');

// ---- boot a level (same as test-game.js: G_InitNew loads the level) --------
G.currentMapJson = ctx.__map;
G.onLevelExit = () => {};
run('G_InitNew(2)');                    // sk_medium
check('player mo exists', !!(G.player && G.player.mo));

const FU = 65536;
// seed framebuffer
ctx.viewbuffer = new Uint32Array(320 * 200);

// ---- enter map with Tab (9) --------------------------------------------------
check('Tab enters automap', AM.Responder(9) === true && AM.active() && G.automapactive === true);
const st0 = AM._state();
check('bar refresh queued on enter', AM.takeBarRefresh() === true);
// AM_LevelInit: scale = FD(min, .7*FU) unless > max → min
const FD = (a, b) => run(`FixedDiv(${a},${b})`);
const expect = Math.min(FD(st0.min_scale_mtof, Math.floor(0.7 * FU)), st0.max_scale_mtof) === st0.min_scale_mtof
  ? st0.min_scale_mtof : FD(st0.min_scale_mtof, Math.floor(0.7 * FU));
// C clamps: if (scale > max) scale = min
check('initial scale matches AM_LevelInit',
  st0.scale_mtof === (FD(st0.min_scale_mtof, Math.floor(0.7 * FU)) > st0.max_scale_mtof ? st0.min_scale_mtof : FD(st0.min_scale_mtof, Math.floor(0.7 * FU))),
  { scale: st0.scale_mtof, min: st0.min_scale_mtof, max: st0.max_scale_mtof });
check('followplayer default', st0.follow === 1);
// window must be centered on the player: player map coords map to fb center
{
  const p = G.player.mo;
  const cx = run(`(function(){var s=AM._state();return ${0} + ((FixedMul(${p.x} - s.m_x, s.scale_mtof) >> 16))})()`);
  const cy = run(`(function(){var s=AM._state();return 168 - ((FixedMul(${p.y} - s.m_y, s.scale_mtof) >> 16))})()`);
  check('player centered in window (CXMTOF/CYMTOF)', Math.abs(cx - 160) <= 2 && Math.abs(cy - 84) <= 2, { cx, cy });
}

// ---- ticker + drawer paint ----------------------------------------------------
AM.Ticker();
AM.Drawer();
// count nonblack pixels (map must paint SOMETHING — player arrow alone is >30 px)
function countPix(pred) {
  const vb = ctx.viewbuffer; let n = 0;
  for (let y = 0; y < 168; y++) for (let x = 0; x < 320; x++)
    if (pred(vb[y * 320 + x])) n++;
  return n;
}
const redIdx = 256 - 5 * 16, whiteIdx = 256 - 47, gray3 = 6 * 16 + 3;
// PIX_LUT is Int32Array; viewbuffer Uint32Array — wrap unsigned
const redRGB = ctx.PIX_LUT[redIdx] >>> 0, whiteRGB = ctx.PIX_LUT[whiteIdx] >>> 0, gray3RGB = ctx.PIX_LUT[gray3] >>> 0;
check('drawer painted non-black', countPix(p => p !== 0xff000000) > 5, countPix(p => p !== 0xff000000));
// at full-map-entry zoom (~0.085x) the 32-unit arrow is ~3 px — gospel tiny
check('player arrow white pixels', countPix(p => p === whiteRGB) >= 3, countPix(p => p === whiteRGB));

// unmapped walls: E1M1 fresh level — mapped lines are only those the player
// shot at (P_LoadLineDefs doesn't pre-map). allmap off + nothing mapped →
// red wall pixels may be ZERO. That's gospel: check GRAYS+3 also zero, then
// force pw_allmap and expect non-gray3 zero.
let reds = countPix(p => p === redRGB);
run('G.players[0].powers[4] = 1');    // pw_allmap
AM.Drawer();
let gray3s = countPix(p => p === gray3RGB);
check('allmap draws GRAYS+3 wall pixels', gray3s > 100, { reds, gray3s });

// ML_MAPPED lines draw WALLCOLORS red
run(`linedefs[0].flags |= 256; linedefs[1].flags |= 256; linedefs[2].flags |= 256`);
AM.Drawer();
check('ML_MAPPED draws red walls', countPix(p => p === redRGB) > 0, countPix(p => p === redRGB));
run('G.players[0].powers[4] = 0');

// ---- audit #3: MAP-artifact persistence + C-literal power counter semantics ----
// P_PlayerThink's power counters used to be a sweeping loop whose else branch
// decremented the allmap power (index 4) — the MAP artifact died in ONE tic,
// starving the GRAYS+3 consumer above (am_map.js, gospel am_map.c:1160). C
// (p_user.c:336-356) is per-power ifs: strength counts up; invulnerability /
// invisibility / infrared / ironfeet count down; the allmap power is NEVER
// decremented (it persists the whole level).
{
  // Baseline the existing check's comment promised but never asserted:
  // allmap OFF + unmapped lines on a fresh level => zero GRAYS+3 pixels.
  AM.Drawer();
  check('allmap OFF + unmapped: zero GRAYS+3 pixels (non-vacuous baseline)',
    countPix(p => p === gray3RGB) === 0);

  // Persistence through real sim tics (the decay bug zeroed it in one).
  run('G.players[0].powers[4] = 1');
  run(`(function () { for (var i = 0; i < 60; i++)
    G.G_Ticker({forwardmove:0, sidemove:0, angleturn:0, buttons:0}); })()`);
  check('MAP artifact survives 60 tics (C never decrements the allmap power)',
    run('G.players[0].powers[4]') === 1);

  // Consumer alive end-to-end: the persisted power draws unmapped GRAYS+3.
  AM.Drawer();
  check('persisted allmap draws GRAYS+3 (artifact functional end-to-end)',
    countPix(p => p === gray3RGB) > 100);
  run('G.players[0].powers[4] = 0');

  // C-literal counter semantics (p_user.c:339-352). Port power indices:
  // strength 0, invisibility 1, invulnerability 2, ironfeet 3, allmap 4, infrared 5.
  const ctr = run(`(function () {
    var pl = G.players[0];
    pl.powers[0] = 5; pl.powers[2] = 5; pl.powers[5] = 5; pl.powers[3] = 5;
    for (var i = 0; i < 3; i++) G.G_Ticker({forwardmove:0,sidemove:0,angleturn:0,buttons:0});
    return [pl.powers[0], pl.powers[2], pl.powers[5], pl.powers[3]];
  })()`);
  check('counters: strength 5->8 UP; invuln/infrared/ironfeet 5->2 DOWN after 3 tics',
    ctr.join() === '8,2,2,2', ctr);

  // Invisibility clears MF_SHADOW on the tic it hits 0 (p_user.c:345-347).
  // The mask comes from P_GivePower's own flag write — MF_SHADOW is
  // module-local in game.js and not visible to vm evals.
  const sh = run(`(function () {
    var pl = G.players[0];
    pl.powers[0] = 0; pl.powers[1] = 0; pl.powers[2] = 0; pl.powers[3] = 0; pl.powers[5] = 0;
    var f0 = pl.mo.flags;
    G.P_GivePower(pl, 1);                       // pw_invisibility: MF_SHADOW + powers[1]=1
    var shadowMask = pl.mo.flags & ~f0;         // the bits the give set
    var gave = pl.powers[1];
    G.G_Ticker({forwardmove:0,sidemove:0,angleturn:0,buttons:0});
    return { gave: gave, cleared: (pl.mo.flags & shadowMask) === 0, left: pl.powers[1] };
  })()`);
  check('invisibility: granted=1, hits 0 after one tic, MF_SHADOW cleared',
    sh.gave === 1 && sh.cleared && sh.left === 0, sh);

  // Source pin: sweeping loop gone, C-literal ifs present, no allmap decrement.
  const gsrc = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  const pts = gsrc.slice(gsrc.indexOf('function P_PlayerThink'));
  check('P_PlayerThink source pin: C-literal power ifs, no allmap decrement, loop gone',
    !/for \(var i = 1; i < 6/.test(pts.slice(0, 3000)) &&
    /if \(player\.powers\[pw_strength\]\) player\.powers\[pw_strength\]\+\+;/.test(pts.slice(0, 3000)) &&
    !/powers\[pw_allmap\]/.test(pts.slice(0, 3000)) &&
    /--player\.powers\[pw_invisibility\]/.test(pts.slice(0, 3000)) &&
    /flags &= ~MF_SHADOW/.test(pts.slice(0, 3000)));
}

// ---- follow mode tracks player -------------------------------------------------
const s1 = AM._state();
const px = G.player.mo.x, py = G.player.mo.y;
// player center should be at screen center: CXMTOF(px)≈160, CYMTOF(py)≈84
// recompute inline
const cx = run(`(function(){var s=AM._state();return null})()`);
// simplest: move player far, tick, expect window center follows
G.player.mo.x = px + 10 * FU; G.player.mo.y = py + 10 * FU;
AM.Ticker();
const s2 = AM._state();
check('follow moves window', s2.m_x !== s1.m_x || s2.m_y !== s1.m_y);
G.player.mo.x = px; G.player.mo.y = py;

// ---- zoom clamps ----------------------------------------------------------------
AM.Responder(0x3d);                    // '=' zoom in
for (let i = 0; i < 400; i++) AM.Ticker();
const sIn = AM._state();
check('zoom-in clamps at max_scale_mtof', sIn.scale_mtof <= sIn.max_scale_mtof * 1.001, sIn.scale_mtof);
AM.OnKeyUp(0x3d);
AM.Responder(0x2d);                    // '-' zoom out
for (let i = 0; i < 600; i++) AM.Ticker();
const sOut = AM._state();
check('zoom-out clamps at min-scale path', sOut.scale_mtof >= sOut.min_scale_mtof ||
      sOut.scale_mtof === sOut.min_scale_mtof, sOut.scale_mtof);
AM.OnKeyUp(0x2d);

// ---- '0' go-big save/restore ------------------------------------------------------
const sPre = AM._state();
AM.Responder(48);                       // bigstate on → minOutWindowScale
const sBig = AM._state();
// C: minOutWindowScale sets scale = min_scale_mtof — BUT AM_activateNewScale
// then re-derives nothing (scale stays); clamp check allows either the exact
// min OR the clamped min path result (identical): assert equals min.
check('0 go-big zooms to min scale', sBig.scale_mtof === sBig.min_scale_mtof && sBig.big === 1, sBig.scale_mtof);
AM.Responder(48);                       // restore
const sRest = AM._state();
check('0 restores saved scale', sRest.scale_mtof === sPre.scale_mtof, sRest.scale_mtof);

// ---- follow/grid/mark messages -----------------------------------------------------
AM.Responder(102);                      // 'f'
check('f toggles follow OFF + msg', AM._state().follow === 0 && G.player.message === 'Follow Mode OFF');
AM.Ticker();                            // consume into HU? message read directly
AM.Responder(102);
check('f back ON + msg', AM._state().follow === 1 && G.player.message === 'Follow Mode ON');
AM.Responder(103);                      // 'g'
check('g grid + msg', AM._state().grid === 1 && G.player.message === 'Grid ON');
AM.Responder(99);                       // 'c' clear marks first
AM.Responder(109);                      // 'm' mark
check('m marks spot ' + 0 + ' + msg', AM._state().marks === 1 && /^Marked Spot \d+$/.test(G.player.message));
AM.Responder(99);                       // 'c'
check('c clears marks + msg', AM._state().marks === 0 && G.player.message === 'All Marks Cleared');

// mark renders AMMNUM patch pixels at the window center (follow on → center
// is the player, so the mark digits sit at fb center like vanilla)
AM.Responder(109);                      // 'm'
AM.Drawer();
const markPix = countPix(p => p !== 0xff000000 && p !== whiteRGB);
check('mark digit patches painted', markPix > 0, markPix);
AM.Responder(99);

// ---- cheat seq iddt toggles cheating (3-cycle) --------------------------------------
for (const c of 'iddt') AM.Responder(c.charCodeAt(0));
check('iddt cheat cycles cheating', AM._state().cheating === 1);
for (const c of 'iddt') AM.Responder(c.charCodeAt(0));
check('iddt twice = 2 (things visible)', AM._state().cheating === 2);
for (const c of 'iddt') AM.Responder(c.charCodeAt(0));
check('iddt thrice = 0', AM._state().cheating === 0);

// ---- Tab exits ----------------------------------------------------------------------
check('Tab exits automap', AM.Responder(9) === true && !AM.active() && G.automapactive === false);
check('bar refresh queued on exit', AM.takeBarRefresh() === true);
check('Responder ignores keys when inactive', AM.Responder(102) === false);

// ---- re-entry per level: AM_Start re-inits after G_InitNew changed gamemap ----------
G.gamemap = 2;
AM.Responder(9);
const sL2 = AM._state();
check('re-entry works on new map', AM.active() && sL2.m_w > 0);
AM.Stop();

// ---- WHEEL ZOOM (DEVIATION gate): AM.WheelZoom rides vanilla zoom math ---
AM.Responder(9);                        // make sure automap is active
{
  const s = AM._state();
  const sc0 = s.scale_mtof, w0 = s.m_w;
  check('WheelZoom returns true while automap active', AM.WheelZoom(true) === true);
  const s1 = AM._state();
  check('wheel-in raises scale_mtof and shrinks window',
    s1.scale_mtof > sc0 && s1.m_w < w0, { s0: sc0, s1: s1.scale_mtof, w0: w0, w1: s1.m_w });
  // exactly 8 vanilla zoom tics: scale_mtof == FM-chain of M_ZOOMIN x8
  const FU = 65536, M_ZOOMIN = Math.floor(1.02 * FU);
  let expect = sc0; for (let i = 0; i < 8; i++) expect = run(`FixedMul(${expect},${M_ZOOMIN})`);
  check('wheel-in == 8 vanilla M_ZOOMIN tics (below clamp)', s1.scale_mtof === expect,
    { got: s1.scale_mtof, want: expect });
  // ticker must NOT keep zooming (multipliers re-armed/disarmed cleanly)
  run('AM.Ticker()');
  check('ticker does not continue wheel zoom after call',
    AM._state().scale_mtof === s1.scale_mtof, { after: AM._state().scale_mtof });
  // zoom all the way out: clamps at min_scale_mtof, never below
  for (let i = 0; i < 40; i++) AM.WheelZoom(false);
  const smin = AM._state();
  check('wheel-out clamps at min_scale_mtof', smin.scale_mtof === smin.min_scale_mtof,
    { got: smin.scale_mtof, min: smin.min_scale_mtof });
  // and in clamps at max: zoom in hard, then one more — stays at max path
  for (let i = 0; i < 60; i++) AM.WheelZoom(true);
  const smax = AM._state();
  check('wheel-in clamps at max_scale_mtof', smax.scale_mtof === smax.max_scale_mtof,
    { got: smax.scale_mtof, max: smax.max_scale_mtof });
  // inactive automap: no-op
  AM.Stop();
  check('WheelZoom no-op when automap closed', AM.WheelZoom(true) === false);
}

// ---- HIGH-RES: automap rasterizes natively into the PHYSICAL raster -------
// Geometry (pan/zoom/window) must stay identical; only raster density changes.
const geoBefore = AM._state();
run('setRenderScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();');
check('engine reallocated to 640x400', run('RW') === 640 && run('RH') === 400 && run('viewbuffer.length') >= 640 * 400);
AM.Responder(9);                        // (re)enter automap at 2x
const geoAfter = AM._state();
check('window/scale state unchanged by render scale',
  geoAfter.m_w === geoBefore.m_w && geoAfter.scale_mtof === geoBefore.scale_mtof,
  { w: [geoBefore.m_w, geoAfter.m_w], s: [geoBefore.scale_mtof, geoAfter.scale_mtof] });
AM.Drawer();
{
  const fbv = ctx.viewbuffer, W = 640;
  const at = (x, y) => fbv[y * W + x];
  // background fill spans the PHYSICAL frame (640 x 336 = 168*2 rows)
  // census: the fill color at three frame corners + below-frame untouched
  let filled = [[1, 1], [638, 1], [1, 334], [638, 334]].every(([x, y]) => at(x, y) !== 0);
  check('2x automap clears full physical frame', filled,
    [[1, 1], [638, 1], [1, 334], [638, 334]].map(([x, y]) => at(x, y).toString(16)));
  // below the frame (statusbar rows) must be untouched by AM
  check('2x automap leaves bar rows untouched',
    at(10, 340) === 0 && at(10, 399) === 0, [at(10, 340), at(10, 399)]);
  // crosshair: logical (160,84) -> physical (320,168) 2x2 block
  const white = AM._state().xhairRGB;
  check('2x crosshair lands at physical center block',
    at(320, 168) === white && at(321, 169) === white && at(322, 168) !== white,
    [at(320, 168).toString(16), at(321, 169).toString(16)]);
  // player arrow (WHITE line character) drawn somewhere: pixels that are
  // neither untouched-0 nor the background fill
  const bgv = at(1, 1);
  let nw = 0;
  for (let i = 0; i < 640 * 336; i++) if (fbv[i] !== 0 && fbv[i] !== bgv) nw++;
  check('2x automap draws geometry (arrow/walls)', nw > 100, { other: nw });
}
// scale-1 crosshair formula regression: exact vanilla index
run('setRenderScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();');
ctx.viewbuffer = new Uint32Array(320 * 200);
AM.Drawer();
check('scale-1 crosshair at vanilla index (f_w*(f_h+1))>>1',
  ctx.viewbuffer[(320 * 169) >> 1] === AM._state().xhairRGB,
  ctx.viewbuffer[(320 * 169) >> 1].toString(16));
AM.Stop();

console.log(failures ? `${failures} FAILURES` : 'ALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
