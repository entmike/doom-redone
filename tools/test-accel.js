// tools/test-accel.js — acceleration & floor-height-crossing review gate (2026-12-13)
//
// Static review (line-by-line vs reference/linuxdoom-1.10) found the whole
// acceleration chain faithful — this gate pins the behavior it reviewed:
//   P_Thrust (p_user.c:59)            thrust vector + int32 wrap
//   P_MovePlayer (p_user.c:148)       onground-gated thrust, walk-state gate
//   P_XYMovement (p_mobj.c:114)       MAXMOVE clamp, halving loop (trunc trial /
//                                     floor remainder — audit #5), slide-on-fail,
//                                     friction tail: NO friction airborne
//                                     (z > floorz), STOPSPEED band gated on
//                                     cmd==0, FRICTION multiply
//   P_ZMovement (p_mobj.c:246)        smooth step-up lead-in (viewheight dip +
//                                     deltaviewheight), unconditional floor snap,
//                                     gravity, OOF on hard landings
//   P_TryMove (p_map.c:451)           24*FU step-up cap (EXCLUSIVE) + dropoff cap
//   P_CheckPosition/PIT_CheckLine     floor/ceiling-height aggregation
//   P_CalcHeight (p_user.c:77)        viewheight easing convergence
//
// Fixtures are REAL MAP GEOMETRY from the generated debug map (gen_map.py):
// sec_plat (+16u floor), sec_pit (-128u floor), a two-sided 16-FU step line,
// and 24-FU-exact boundary lines. Probes teleport + call the functions
// directly (no tic loop) — fully deterministic, zero monster interference.
// Tested constants (pinned by section 6 source pins): STOPSPEED 0x1000,
// FRICTION 0xe800 (p_mobj.c:111-112), MAXSTEP 24*FU, MAXMOVE 30*FU,
// GRAVITY FU, VIEWHEIGHT 41*FU (read live at boot).
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { execSync } = require('child_process');
const root = path.join(__dirname, '..');

let failures = 0;
function check(name, ok, info) {
  if (ok) console.log('ok   - ' + name);
  else { failures++; console.log('FAIL - ' + name + (info !== undefined ? ' ' + JSON.stringify(info) : '')); }
}

const ctx = vm.createContext({ console, Buffer });
require('./wadboot-host')(ctx);   // WAD-derived bundles (real doom1.wad data)
for (const f of ['src/tables.js', 'src/engine.js', 'src/game.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });

// Fixture: generated debug map with real floor-height topology.
const mapPath = '/tmp/accel-gen-map.json';
execSync(`python3 ${JSON.stringify(path.join(root, 'tools/gen_map.py'))} ${JSON.stringify(mapPath)}`, { stdio: 'pipe' });
ctx.__genmap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
const run = (e) => vm.runInContext(e, ctx);
run(`G.currentMapName='ACCEL'; G.currentMapJson=__genmap; G.onLevelExit=function(){}; G.G_InitNew(2,1,1);`);

const FU = 65536, MAXSTEP = 24 * FU;

// ---- 1. fixture preconditions: PLAT (+16u) and PIT (-128u) centroids -------
{
  const r = run(`(function () {
    var mo = G.players[0].mo;
    G.P_TeleportMove(mo, 320 * 65536, -192 * 65536);      // PLAT centroid (gen_map design)
    var plat = { floorz: mo.floorz, z: mo.z };
    G.P_TeleportMove(mo, -384 * 65536, 192 * 65536);       // PIT centroid
    var pit = { floorz: mo.floorz, z: mo.z };
    return { plat: plat, pit: pit, VH: G.players[0].viewheight };
  })()`);
  check('fixture: PLAT centroid floor is +16u (1048576)', r.plat.floorz === 16 * FU, r.plat);
  check('fixture: PIT centroid floor is -128u (-8388608)', r.pit.floorz === -128 * FU, r.pit);
  const VH = r.VH;

  // ---- 2. find a two-sided 16-FU step line + classify low/high approach points ----
  const b = run(`(function () {
    var m = G.mapdata, mo = G.players[0].mo;
    var offs = [32, 48, 64, 96];
    for (var j = 0; j < m.linedefs.length; j++) {
      try {
        var L = m.linedefs[j];
        if (!L.backsector || !L.frontsector) continue;
        var dd = L.backsector.floorheight - L.frontsector.floorheight;
        if (dd !== 16 * 65536 && dd !== -16 * 65536) continue;   // either orientation
        var mx = ((L.v1.x + L.v2.x) / 2) | 0, my = ((L.v1.y + L.v2.y) / 2) | 0;
        var len = G.R_PointToDist(L.dx, L.dy);
        if (!len) continue;
        var nx = Math.trunc((-L.dy) * 65536 / len), ny = Math.trunc((L.dx) * 65536 / len);
        var lo = Math.min(L.frontsector.floorheight, L.backsector.floorheight);
        var hi = Math.max(L.frontsector.floorheight, L.backsector.floorheight);
        for (var oi = 0; oi < offs.length; oi++) for (var sg = 1; sg >= -1; sg -= 2) {
          var o = offs[oi] * 65536 * sg;
          var px = (mx + Math.trunc(nx * o / 65536)) | 0, py = (my + Math.trunc(ny * o / 65536)) | 0;
          var qx = (mx - Math.trunc(nx * o / 65536)) | 0, qy = (my - Math.trunc(ny * o / 65536)) | 0;
          var s1 = G.R_PointInSubsector(px, py); if (typeof s1 === 'number') s1 = m.subsectors[s1];
          var s2 = G.R_PointInSubsector(qx, qy); if (typeof s2 === 'number') s2 = m.subsectors[s2];
          if (!s1 || !s1.sector || !s2 || !s2.sector) continue;
          var c1 = s1.sector.floorheight === lo ? 0 : (s1.sector.floorheight === hi ? 1 : -1);
          var c2 = s2.sector.floorheight === lo ? 0 : (s2.sector.floorheight === hi ? 1 : -1);
          if (c1 < 0 || c2 < 0 || c1 === c2) continue;
          var low = c1 === 0 ? { x: px, y: py } : { x: qx, y: qy };
          var high = c1 === 0 ? { x: qx, y: qy } : { x: px, y: py };
          if (!G.P_CheckPosition(mo, low.x, low.y) || !G.P_CheckPosition(mo, high.x, high.y)) continue;
          return { num: j, low: low, high: high, lowF: lo, highF: hi };
        }
      } catch (e) { continue; }                            // a bad line never kills the scan
    }
    return null;
  })()`);
  check('boundary: two-sided 16-FU step line found + approach points classified',
    b && !b.err && b.low && b.high, b);
  if (b && b.low && b.high) {
    const LOW = JSON.stringify(b.low), HIGH = JSON.stringify(b.high);

    // ---- 3. exclusive 24-FU step cap on real geometry + step-up suite ----
    const s = run(`(function () {
      var pl = G.players[0], mo = pl.mo;
      var low = ${LOW}, high = ${HIGH};
      // reset into a clean step-up state
      G.P_TeleportMove(mo, low.x, low.y);
      mo.z = mo.floorz; mo.momx = 10 * 65536; mo.momy = 0; mo.momz = 0;
      pl.viewheight = ${VH}; pl.deltaviewheight = 0;
      // cap-BAD: one fixed unit past the exclusive cap → blocked
      mo.z = ${b.highF} - 24 * 65536 - 1;
      var rBad = G.P_TryMove(mo, high.x, high.y);
      // cap-EXACT: exactly 24-FU rise → allowed (cap is > MAXSTEP, exclusive)
      mo.z = ${b.highF} - 24 * 65536;
      var rExact = G.P_TryMove(mo, high.x, high.y);
      var floorAfterExact = mo.floorz;
      // clean suite: 16-FU step with momentum — acceleration must survive
      G.P_TeleportMove(mo, low.x, low.y);
      mo.z = mo.floorz; mo.momx = 10 * 65536; mo.momz = 0;
      pl.viewheight = ${VH}; pl.deltaviewheight = 0;
      var rUp = G.P_TryMove(mo, high.x, high.y);
      var zPending = mo.z, floorUp = mo.floorz;
      G.P_ZMovement(mo);
      var vhAfter = pl.viewheight, dvhAfter = pl.deltaviewheight;
      var snapZ = mo.z, momKept = mo.momx;
      // viewheight easing convergence (P_CalcHeight, leveltime 0 → bob term 0)
      for (var i = 0; i < 8; i++) {
        pl.cmd = { forwardmove: 0, sidemove: 0, angleturn: 0, buttons: 0 };
        G.P_MovePlayer(pl); G.P_CalcHeight(pl);
      }
      return { rBad: rBad, rExact: rExact, floorAfterExact: floorAfterExact,
        rUp: rUp, zPending: zPending, floorUp: floorUp, vhAfter: vhAfter,
        dvhAfter: dvhAfter, snapZ: snapZ, momKept: momKept,
        vhFinal: pl.viewheight, dvhFinal: pl.deltaviewheight, vz: pl.viewz,
        // The bob term is NOT zero at leveltime 0 — the verbatim table has
        // finesine[0] = 25 (max ±65535). Recompute from the live (MAXBOB-
        // clamped) bob instead of assuming.
        vzExp: (${b.highF} + ${VH} + G.FixedMul((pl.bob / 2) | 0, G.finesine[0])) | 0,
        VH: ${VH}, lowF: ${b.lowF}, highF: ${b.highF} };
    })()`);
    check('cap: rise of 24-FU+1 across a real boundary is BLOCKED', s.rBad === false, s.rBad);
    check('cap: rise of exactly 24-FU is ALLOWED (exclusive cap)', s.rExact === true && s.floorAfterExact === s.highF, { rExact: s.rExact, f: s.floorAfterExact });
    check('step-up: TryMove across boundary adopts higher floorz, z stays low', s.rUp === true && s.floorUp === s.highF && s.zPending === s.lowF, { r: s.rUp, f: s.floorUp, z: s.zPending });
    check('step-up: P_ZMovement dips viewheight by the rise, dvh = rise>>3, z snaps up',
      s.vhAfter === s.VH - (s.highF - s.lowF) && s.dvhAfter === ((s.highF - s.lowF) >> 3) && s.snapZ === s.highF,
      { vh: s.vhAfter, dvh: s.dvhAfter, z: s.snapZ });
    check('step-up: horizontal momentum SURVIVES the floor-height change (accel preserved)',
      s.momKept === 10 * FU, s.momKept);
    check('easing: viewheight converges to VIEWHEIGHT, dvh to 0, viewz = z+vh+bobterm (finesine[0]=25 verbatim)',
      s.vhFinal === s.VH && s.dvhFinal === 0 && s.vz === s.vzExp,
      { vh: s.vhFinal, dvh: s.dvhFinal, vz: s.vz, exp: s.vzExp });

    // ---- 4. PIT drop: airborne friction skip + gravity + exact OOF landing ----
    // Fall math (GRAVITY=FU): call k enters with momz=-k*G, cumulative drop
    // G*(k(k+1)/2 - 1); 128u floor → lands on call 16 (135u ≥ 128u, 15 calls
    // give only 119u) with momz=-16*G < -8*G → OOF: dvh = momz>>3 = -2*G.
    const d = run(`(function () {
      var pl = G.players[0], mo = pl.mo;
      G.P_TeleportMove(mo, -384 * 65536, 192 * 65536);
      mo.z = 0; mo.momx = 10 * 65536; mo.momy = 0; mo.momz = 0;
      pl.viewheight = ${VH}; pl.deltaviewheight = 0;
      var floorz = mo.floorz;
      // friction skip while airborne (z > floorz): momentum untouched
      mo.flags |= 0x1000;                                  // MF_NOCLIP: geometry-independent
      G.P_XYMovement(mo);
      var momAfterXy = mo.momx;
      mo.flags &= ~0x1000;
      var landed = 0, k;
      for (k = 1; k <= 64; k++) {
        G.P_ZMovement(mo);
        if (mo.z === mo.floorz) { landed = k; break; }
      }
      var dvhLand = pl.deltaviewheight, momzLand = mo.momz, zLand = mo.z;
      // landing squat: next P_CalcHeight sinks viewheight by dvh
      pl.cmd = { forwardmove: 0, sidemove: 0, angleturn: 0, buttons: 0 };
      G.P_MovePlayer(pl); G.P_CalcHeight(pl);
      return { floorz: floorz, momAfterXy: momAfterXy, landed: landed,
        dvhLand: dvhLand, momzLand: momzLand, zLand: zLand, vh: pl.viewheight, vz: pl.viewz };
    })()`);
    check('drop: PIT floor adopted, airborne XY movement applies NO friction (mom untouched)',
      d.floorz === -128 * FU && d.momAfterXy === 10 * FU, { f: d.floorz, m: d.momAfterXy });
    check('drop: gravity lands on call 16 with momz=-16*G (135u ≥ 128u; call 15 only 119u)',
      d.landed === 16, d.landed);
    check('drop: hard landing (momz < -8*G) → OOF branch: dvh = momz>>3 = -2*G, momz zeroed, z= floorz',
      d.dvhLand === -2 * FU && d.momzLand === 0 && d.zLand === d.floorz,
      { dvh: d.dvhLand, mz: d.momzLand, z: d.zLand });
    check('drop: landing squat — viewheight sinks by dvh (P_CalcHeight)',
      d.vh === VH - 2 * FU, d.vh);
  }
}

// ---- 5. mechanics at the start room: thrust, friction tail, clamp, wrap ----
{
  const m = run(`(function () {
    var pl = G.players[0], mo = pl.mo;
    G.P_TeleportMove(mo, -512 * 65536, -576 * 65536);      // player-1 start (START room, floor 0)
    mo.z = mo.floorz; mo.momx = 0; mo.momy = 0; mo.momz = 0;
    var fc = G.finecosine || G.finesine;
    var out = {};
    // E1: forward thrust — exact table math, walk-state gate S_PLAY→S_PLAY_RUN1
    mo.z = mo.floorz;
    pl.cmd = { forwardmove: 50, sidemove: 0, angleturn: 0, buttons: 0 };
    var a = (mo.angle >>> 0) >>> 19;
    var expX = G.FixedMul(50 * 2048, fc[a]) | 0, expY = G.FixedMul(50 * 2048, G.finesine[a]) | 0;
    var stBefore = mo.state.num;
    G.P_MovePlayer(pl);
    out.e1 = { momx: mo.momx, momy: mo.momy, expX: expX, expY: expY,
      stBefore: stBefore, stAfter: mo.state.num,
      play: G.statenames.S_PLAY, run1: G.statenames.S_PLAY_RUN1 };
    // E2: side thrust at angle-ANG90
    mo.momx = 0; mo.momy = 0;
    pl.cmd = { forwardmove: 0, sidemove: 50, angleturn: 0, buttons: 0 };
    var a2 = ((mo.angle >>> 0) - 0x40000000) >>> 19;
    out.e2 = { momx: G.FixedMul(50 * 2048, fc[a2]) | 0, momy: G.FixedMul(50 * 2048, G.finesine[a2]) | 0,
      gotX: 0, gotY: 0 };
    G.P_MovePlayer(pl);
    out.e2.gotX = mo.momx; out.e2.gotY = mo.momy;
    // E3: STOPSPEED band + keys released → zero + snap to idle state
    mo.momx = 3000; mo.momy = 0;
    pl.cmd = { forwardmove: 0, sidemove: 0, angleturn: 0, buttons: 0 };
    G.P_XYMovement(mo);
    out.e3 = { momx: mo.momx, momy: mo.momy, state: mo.state.num };
    // E4: band boundary — 4095 zeroes, 4096 (== STOPSPEED) takes FRICTION
    mo.momx = 4095; G.P_XYMovement(mo);
    out.e4a = mo.momx;
    mo.momx = 4096; G.P_XYMovement(mo);
    out.e4b = mo.momx; out.e4bExp = (4096 * 59392 / 65536) | 0;
    // E5: keys HELD → band bypassed even below STOPSPEED (friction decay only)
    mo.momx = 3000;
    pl.cmd = { forwardmove: 50, sidemove: 0, angleturn: 0, buttons: 0 };
    G.P_XYMovement(mo);
    out.e5 = mo.momx; out.e5Exp = (3000 * 59392 / 65536) | 0;
    pl.cmd = { forwardmove: 0, sidemove: 0, angleturn: 0, buttons: 0 };
    // E7: MAXMOVE clamp + halving sum on a NOCLIP barrel (pure arithmetic)
    var bar = P_SpawnMobj(384 * 65536, -384 * 65536, -2147483648, 30 /*MT_BARREL*/);
    bar.z = bar.floorz;                                   // grounded: friction tail applies
    bar.flags |= 0x1000;                                  // MF_NOCLIP
    var x0 = bar.x;
    bar.momx = 64 * 65536; bar.momy = 0;                  // 2x MAXMOVE in
    G.P_XYMovement(bar);
    out.e7 = { dx: bar.x - x0, dxExp: 30 * 65536,         // clamp + (15+15)FU halving
      momx: bar.momx, momxExp: (30 * 65536 * 59392 / 65536) | 0 };  // friction on clamped value
    P_RemoveMobj(bar);
    // E8: thrust int32 wrap (C fixed_t overflow semantics == |0). NOTE: the
    // verbatim finesine table is used as-is (finesine[0] = 25 in this extract,
    // NOT 0) — every expectation below is table-driven, never assumed.
    mo.momx = 2147483632;                                  // 0x7FFFFFF0
    G.P_Thrust(pl, 0, 102400);
    out.e8 = { momx: mo.momx, momxExp: (2147483632 + G.FixedMul(102400, fc[0])) | 0,
      momy: mo.momy, momyExp: G.FixedMul(102400, G.finesine[0]) | 0 };
    mo.momx = 0; mo.momy = 0;
    // E9: airborne → no thrust (onground gate)
    mo.z = mo.floorz + 1;
    pl.cmd = { forwardmove: 50, sidemove: 0, angleturn: 0, buttons: 0 };
    G.P_MovePlayer(pl);
    out.e9 = { momx: mo.momx, momy: mo.momy };
    mo.z = mo.floorz;
    pl.cmd = { forwardmove: 0, sidemove: 0, angleturn: 0, buttons: 0 };
    return out;
  })()`);
  check('thrust: forwardmove 50 adds exactly FM(102400, tables) at the player angle',
    m.e1.momx === m.e1.expX && m.e1.momy === m.e1.expY && m.e1.expX !== 0, m.e1);
  check('thrust: walk-state gate flips S_PLAY → S_PLAY_RUN1',
    m.e1.stBefore === m.e1.play && m.e1.stAfter === m.e1.run1, { before: m.e1.stBefore, after: m.e1.stAfter });
  check('thrust: sidemove 50 adds FM(102400, tables) at angle-ANG90',
    m.e2.gotX === m.e2.momx && m.e2.gotY === m.e2.momy && m.e2.momx !== 0, m.e2);
  check('STOPSPEED: |mom| < 0x1000 with keys released → zeroed + snap to idle state',
    m.e3.momx === 0 && m.e3.momy === 0 && m.e3.state === m.e1.play, m.e3);
  check('STOPSPEED boundary: 4095 zeroes, 4096 (== STOPSPEED) takes FRICTION (strict <)',
    m.e4a === 0 && m.e4b === m.e4bExp && m.e4bExp === 3712, { a: m.e4a, b: m.e4b, exp: m.e4bExp });
  check('STOPSPEED band bypassed while a move key is HELD (friction decay only)',
    m.e5 === m.e5Exp && m.e5Exp === 2718 && m.e5 !== 0, { got: m.e5, exp: m.e5Exp });
  check('MAXMOVE clamp + halving: 64-FU in → 30-FU traveled exactly, friction on clamped value',
    m.e7.dx === m.e7.dxExp && m.e7.momx === m.e7.momxExp, m.e7);
  check('thrust int32 wrap: 0x7FFFFFF0 + FM(102400,·) wraps negative like C fixed_t',
    m.e8.momx === m.e8.momxExp && m.e8.momx < 0 && m.e8.momy === m.e8.momyExp, m.e8);
  check('airborne: thrust gated off (onground = z <= floorz)',
    m.e9.momx === 0 && m.e9.momy === 0, m.e9);
}

// ---- 6. source pins for the reviewed lines ----------------------------------
{
  const g = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  check('pins: constants STOPSPEED 0x1000 / FRICTION 0xe800 / MAXSTEP 24*FU / MAXMOVE 30*FU',
    /STOPSPEED = 0x1000, FRICTION = 0xe800/.test(g) &&
    /var MAXSTEP = 24 \* FU;/.test(g) &&
    /MAXMOVE = 30 \* FU/.test(g));
  check('pins: P_TryMove step + dropoff caps (tmfloorz - thing.z / tmfloorz - tmdropoffz > MAXSTEP)',
    /tmfloorz - thing\.z > MAXSTEP\) return false/.test(g) &&
    /tmfloorz - tmdropoffz > MAXSTEP\) return false/.test(g));
  check('pins: P_ZMovement smooth step-up lead-in + unconditional floor snap',
    /mobj\.player && mobj\.z < mobj\.floorz/.test(g) &&
    /viewheight -= mobj\.floorz - mobj\.z;/.test(g) &&
    /mobj\.z = mobj\.floorz;/.test(g));
  check('pins: P_XYMovement friction tail — airborne skip, STOPSPEED cmd gate, FRICTION multiply',
    /if \(mo\.z > mo\.floorz\) return;/.test(g) &&
    /player\.cmd\.forwardmove === 0 && player\.cmd\.sidemove === 0/.test(g) &&
    /FixedMul\(mo\.momx, FRICTION\)/.test(g));
  check('pins: P_MovePlayer onground-gated thrust',
    /cmd\.forwardmove && onground\)/.test(g) && /cmd\.sidemove && onground\)/.test(g) &&
    /onground = \(player\.mo\.z <= player\.mo\.floorz\)/.test(g));
}

console.log(failures ? 'ACCEL-GATE: ' + failures + ' FAILURES' : 'ACCEL-GATE all passed');
process.exitCode = failures ? 1 : 0;