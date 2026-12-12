// tools/do-demo-repro.js — demo-replay determinism probe (2026-12-13)
//
// Mechanism under test: A_Tracer (revenant tracer trails, p_enemy.c:1021)
// gates on `gametic & 3` and burns 6 RNG rolls per ALIGNED tic (puff 4 +
// smoke 2). G.gametic is not counted during title/menu gaps (the port runs
// no G_Ticker there), so with an unanchored counter a replay starts at a
// different phase than the recording → puff/smoke spawn tics shift → the
// roll stream interleaves differently with monster AI → the run is perfect
// until the first tracer flight, then drifts. The G_InitNew anchor (marked
// DEVIATION in game.js — C's absolute phase is session/timing-dependent and
// not reproducible even by C) must make all runs bit-identical.
//
// Usage: node tools/do-demo-repro.js   (exit 0 = all runs identical)
// Pre-fix this tool exits 1 with the first divergence tick — that output is
// the demonstration; post-fix it must pass.
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');

function bootCtx() {
  const ctx = vm.createContext({ console, Buffer });
  require('./wadboot-host')(ctx);
  for (const f of ['src/tables.js', 'src/engine.js', 'src/game.js'])
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  ctx.__map = JSON.parse(require('./wadboot-host').mapJSON(ctx, 'E1M1'));
  const run = (e) => vm.runInContext(e, ctx);
  run(`G.currentMapName='E1M1'; G.currentMapJson=__map; G.onLevelExit=function(){}; G.G_InitNew(2,1,1);`);
  return { ctx, run };
}

// Deterministic pseudo-input: 301 tics of movement + an attack pulse every
// 23 tics (BT_ATTACK=1). Pistol ammo start (50 clips) covers ~13 shots.
function scriptTics(n) {
  const cmds = [];
  let s = 12345;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let t = 0; t < n; t++) {
    cmds.push({
      forwardmove: [0, 60, -40, 90, 30][Math.floor(rnd() * 5)],
      sidemove: [0, 30, -30, 0][Math.floor(rnd() * 4)],
  angleturn: [0, 64, -64, 200, -200, 0, 0][Math.floor(rnd() * 7)],
      buttons: (t % 23 < 2) ? 1 : 0,
    });
  }
  return cmds;
}

const TICS = 901;

function setupScenario(run) {
  // Skeleton type 5 (MT_UNDEAD slot — S_SKEL_MISS3 -> A_SkelMissile ->
  // MT_TRACER). Placed on the first open offset; target locked manually so
  // injected A_SkelMissile calls are deterministic regardless of AI timing.
  return run(`(function () {
    var mo = G.players[0].mo;
    var offs = [[0,-224],[224,0],[0,224],[-224,0],[160,-160],[-160,160],[224,-224]];
    for (var i = 0; i < offs.length; i++) {
      var x = mo.x + offs[i][0] * 65536, y = mo.y + offs[i][1] * 65536;
      var cand = P_SpawnMobj(x, y, -2147483648, 5);
      if (!cand) continue;
      if (G.P_CheckPosition(cand, x, y)) { cand.target = mo; return { type: cand.type, off: i }; }
      P_RemoveMobj(cand);
    }
    return null;
  })()`);
}

function snapshot(run) {
  return run(`(function () {
    var pl = G.players[0], mo = pl.mo;
    var parts = ['P', mo.x, mo.y, mo.z, mo.angle, mo.momx, mo.momy, mo.momz,
      mo.state ? mo.state.num : -1, pl.health, pl.playerstate, pl.viewheight,
      'W', pl.readyweapon, pl.powers.join(''), pl.ammo.join(','),
      pl.cards.join(''), pl.armorpoints,
      'G', G.gametic, G.leveltime,
      'R', (typeof prndindex !== 'undefined' ? prndindex : -1)];
    var th = G.liveThinkers(), tracers = 0;
    parts.push('N' + th.length);
    for (var i = 0; i < th.length; i++) {
      var t = th[i];
      if (t.type === 6) tracers++;
      parts.push([t.type, t.x, t.y, t.z, t.state ? t.state.num : -1, t.tics,
        t.health, t.momx, t.momy, t.momz].join(','));
    }
    parts.push('T' + tracers);
    return parts.join('|');
  })()`);
}

function combatRun(run, setupNote) {
  const setup = setupScenario(run);
  if (!setup) throw new Error('no open offset for scenario skeleton');
  const cmds = scriptTics(TICS);
  const snaps = [];
  let injects = 0;
  for (let t = 0; t < TICS; t++) {
    // Deterministic tracer guarantee: fire A_SkelMissile at fixed tics while
    // the skeleton lives (organic AI attacks only ADD rolls, identically in
    // both runs — the injection pins the phase-sensitive traffic).
    if (t === 600) {
      // imp contact scenario (Mike's ~tic-810 divergence report): spawn a
      // MT_TROOP imp next to the player; organic chase -> contact ->
      // A_TroopAttack punch/fireball cycles for the remaining ~300 tics.
      run(`(function () {
        var mo = G.players[0].mo;
        var offs = [[48,0],[-48,0],[0,48],[0,-48],[48,48],[-48,-48]];
        for (var i = 0; i < offs.length; i++) {
          var x = mo.x + offs[i][0] * 65536, y = mo.y + offs[i][1] * 65536;
          var imp = P_SpawnMobj(x, y, -2147483648, 11);
          if (imp && G.P_CheckPosition(imp, x, y)) { imp.target = mo; return 1; }
          if (imp) P_RemoveMobj(imp);
        }
        return 0;
      })()`);
    }
    if (t === 40 || t === 90 || t === 140 || t === 300 || t === 500 || t === 700) {
      const fired = run(`(function () {
        var th = G.liveThinkers();
        for (var i = 0; i < th.length; i++)
          if (th[i].type === 5 && th[i].health > 0) { G.ACTIONS.A_SkelMissile(th[i]); return 1; }
        return 0;
      })()`);
      injects += fired;
    }
    run(`G.G_Ticker(${JSON.stringify(cmds[t])})`);
    snaps.push(snapshot(run));
  }
  return { snaps, setup, injects, note: setupNote };
}

function firstDiff(a, b) {
  // The raw gametic COUNTER is excluded: pre-anchor it legitimately differs
  // between a fresh run and a carry-over replay (that offset IS the bug);
  // simulation-state fields below it are what must stay identical.
  const fields = (s) => s.split('|');
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const fa = fields(a[i]), fb = fields(b[i]);
    const gi = fa.indexOf('G');
    for (let j = 0; j < Math.max(fa.length, fb.length); j++) {
      if (gi >= 0 && j === gi + 1) continue;               // raw counter: informational
      if (fa[j] !== fb[j]) return { tick: i, field: j, a: fa[j], b: fb[j], rawA: a[i].slice(0, 140), rawB: b[i].slice(0, 140) };
    }
  }
  return a.length !== b.length ? { tick: -1, field: -1, a: 'len ' + a.length, b: 'len ' + b.length } : null;
}

// Run A: fresh boot, fresh level (gametic phase 0 at combat start).
const A = bootCtx();
const ra = combatRun(A.run, 'fresh A');
// Run B: identical fresh boot — determinism sanity.
const B = bootCtx();
const rb = combatRun(B.run, 'fresh B');
// Run C (the user's scenario): "record" the level, let 137 tics pass (phase
// shifts by 137 mod 4 = 1), start a "replay" (second G_InitNew + the SAME
// combat script). Pre-anchor, gametic carries over and the replay drifts;
// post-anchor, G_InitNew re-anchors the phase and the replay matches.
const C = bootCtx();
{
  const dummy = { forwardmove: 50, sidemove: 0, angleturn: 0, buttons: 0 };
  for (let t = 0; t < 137; t++) C.run(`G.G_Ticker(${JSON.stringify(dummy)})`);
  C.run(`G.currentMapName='E1M1'; G.currentMapJson=__map; G.onLevelExit=function(){}; G.G_InitNew(2,1,1);`);
}
const rc = combatRun(C.run, 'carry-over replay (137-tic phase shift)');

const tracerCounts = [ra, rb, rc].map(r => r.snaps[r.snaps.length - 1].split('|').pop());
const tracerFlight = [ra, rb, rc].map(r =>
  r.snaps.filter(s => { const t = s.split('|').pop(); return t !== 'T0'; }).length);
const smokeSpawns = [ra, rb, rc].map(r =>
  r.snaps.reduce((n, s) => n + (s.split('|').filter(f => f.startsWith('7,')).length), 0));
console.log(`scenario: skeleton=${JSON.stringify(ra.setup)} injects=${ra.injects}/${rb.injects}/${rc.injects}`);
console.log(`traffic: ticks-with-tracers-alive=${tracerFlight.join('/')} ticks-with-smoke=${smokeSpawns.join('/')} tracersAtEnd=${tracerCounts.map(s => s.replace('T', '')).join('/')}`);

const dAB = firstDiff(ra.snaps, rb.snaps);
const dAC = firstDiff(ra.snaps, rc.snaps);
let ok = true;
if (dAB) {
  ok = false;
  console.log(`FAIL: fresh runs diverge at tic ${dAB.tick} field ${dAB.field}: A=${dAB.a} B=${dAB.b}`);
} else console.log(`ok   - fresh runs bit-identical (${TICS} tics, combat + tracers)`);

if (dAC) {
  ok = false;
  console.log(`FAIL: carry-over replay diverges from fresh run at tic ${dAC.tick} field ${dAC.field}:`);
  console.log(`      fresh=${dAC.a}`);
  console.log(`      carry=${dAC.b}`);
  console.log('      (pre-anchor signature: A_Tracer phase shift re-timing puff/smoke rolls)');
} else console.log('ok   - carry-over replay bit-identical to fresh run (gametic anchor holds)');

console.log(ok ? 'DEMO-REPRO: all runs identical' : 'DEMO-REPRO: DIVERGENCE DEMONSTRATED');
process.exitCode = ok ? 0 : 1;