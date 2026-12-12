// tools/test-physics.js — gospel physics revalidation gate (2026-10 audit)
// Pins the line-by-line audit fixes against reference/linuxdoom-1.10:
//  1. P_XYMovement (p_mobj.c:150-164): sub-step loop RE-READS mo->x/mo->y
//     every iteration — mom > MAXMOVE/2 travels its FULL momentum (pre-fix
//     the 2nd half-step re-ran from the pre-loop spot => half speed).
//  2. PIT_CheckThing (p_map.c:299-314): KNIGHT<->BRUISER count as same
//     species (explode, zero damage); shooter itself passes through.
//  3. P_ThingHeightClip (p_map.c:539-540): unconditional tmfloorz adopt.
//  4. P_ExplodeMissile (p_mobj.c:103-104): deathsound fires (was silent).
//  5. P_SpawnMissile (p_mobj.c:902-903): launch seesound on the missile.
//  6. PIT_RadiusAttack (p_map.c:1175-1177): MT_SPIDER/MT_CYBORG immune.
//  7. Cheat bits == d_player.h:71-75 (NOCLIP=1, GODMODE=2, NOMOMENTUM=4)
//     — saves carry raw cheats; gospel interop needs gospel values.
//  8. PTR_ShootTraverse/PTR_AimTraverse: gospel per-line aimslope tests;
//     source-level ban on the invented topslope/bottomslope window.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console, Buffer, window: {} });
ctx.window = ctx;                       // sound.js `window.Snd` lands on ctx
require('./wadboot-host')(ctx);
for (const f of ['src/tables.js', 'src/engine.js', 'src/game.js', 'src/sound.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('ok   -', name);
  else { failures++; console.log('FAIL -', name, extra === undefined ? '' : JSON.stringify(extra)); }
}
const run = (e) => vm.runInContext(e, ctx);

ctx.__map = JSON.parse(require('./wadboot-host').mapJSON(ctx, 'E1M1'));
run('Snd.S_Init();');
run(`G.currentMapName='E1M1'; G.currentMapJson=__map; G.onLevelExit=function(){}; G.G_InitNew(2,1,1);`);
run('G.P_CheckSight = function () { return true; };');   // radius test LOS stub

const FU = 65536;
const ps = run('({x: player.mo.x, y: player.mo.y})');  // fixed-point origin (playerstarts stores MAP units)
run('player.mo.flags &= ~MF_SOLID;');

// ---- 1. P_XYMovement full-momentum sub-steps ------------------------------
{
  const disp = run(`(function () {
    var mo = P_SpawnMobj(${ps.x}, ${ps.y}, -2147483648, 30 /*MT_BARREL*/);
    mo.momx = ${20 * FU}; mo.momy = 0;          // 20FU > MAXMOVE/2 (15FU)
    var x0 = mo.x;
    G.P_XYMovement(mo);
    var d = mo.x - x0;
    P_RemoveMobj(mo);
    return d;
  })()`);
  check('P_XYMovement: mom 20FU (>MAXMOVE/2) travels FULL momentum, not half',
    disp >= 19 * FU && disp <= 21 * FU, { units: disp / FU });
}

// ---- 1b. audit #5: half-step TRIAL uses C trunc division (/2); remainder keeps floor (>>=1) ----
// The branch condition is SIGNED (only axes above +MAXMOVE/2 halve themselves),
// so a large-NEGATIVE odd axis rides the positive axis's branch: C's trial used
// xmove/2 (trunc), the old port >>1 (floor) — one fixed unit past C per fired
// branch. MF_NOCLIP barrels: every P_TryMove succeeds unconditionally, so the
// final position is pure arithmetic — no map geometry in the assertion.
// C walk-through (p_mobj.c:150-158), case A momx=-(15FU+1)=-983041, momy=+(15FU+1):
//   iter1 (ymove > MAXMOVE/2=983040 fires): trial x+trunc(-983041/2) = x-491520,
//     y+491520; remainders xmove>>=1 -> -491521 (floor), ymove>>=1 -> 491520
//   iter2 (neither > 983040) → else-arm from the NEW pos:
//     dx = -491520 + -491521 = -983041  (odd: trunc+floor == the original),
//     dy = 491520 + 491520 = 983040     (old port: dx -983042 = floor+floor = the bug)
//   case B mirrors the axes: dx = 983040, dy = -983041.
{
  const r = run(`(function () {
    function probe(mx, my) {
      var mo = P_SpawnMobj(${ps.x}, ${ps.y}, -2147483648, 30 /*MT_BARREL*/);
      mo.flags |= 0x1000;                     // MF_NOCLIP: TryMove always true
      var x0 = mo.x, y0 = mo.y;
      mo.momx = mx; mo.momy = my;
      G.P_XYMovement(mo);
      var d = { dx: mo.x - x0, dy: mo.y - y0 };
      P_RemoveMobj(mo);
      return d;
    }
    var ODD = 15 * 65536 + 1;                 // 983041 = MAXMOVE/2 + 1, odd
    return { a: probe(-ODD, ODD), b: probe(ODD, -ODD) };
  })()`);
  check('audit #5: negative odd riding axis lands C-exact (dx -983041, dy +983040)',
    r.a.dx === -983041 && r.a.dy === 983040, r.a);
  check('audit #5: mirror case C-exact (dx +983040, dy -983041)',
    r.b.dx === 983040 && r.b.dy === -983041, r.b);
}

// ---- 2. PIT_CheckThing same-species incl. KNIGHT<->BRUISER ----------------
{
  const r = run(`(function () {
    var MISSILE = 16;                            // MT_BRUISERSHOT (baron/knight fireball)
    var missile = P_SpawnMobj(${ps.x}, ${ps.y}, -2147483648, MISSILE);
    // MT_BRUISERSHOT info already carries MF_MISSILE from spawn
    var knight  = P_SpawnMobj(${ps.x} + 200 * 65536, ${ps.y}, -2147483648, 17 /*MT_KNIGHT*/);
    var bruiser = P_SpawnMobj(${ps.x} + 201 * 65536, ${ps.y}, -2147483648, 15 /*MT_BRUISER*/);
    var zombie  = P_SpawnMobj(${ps.x} + 202 * 65536, ${ps.y}, -2147483648, 1 /*MT_POSSESSED*/);

    // (a) knight-fired missile vs baron: blocked, ZERO damage (species-equal pair)
    missile.target = knight;
    missile.x = bruiser.x; missile.y = bruiser.y;
    G.setTmthing(missile);
    var hp0 = bruiser.health;
    var resCross = G.PIT_CheckThing(bruiser);
    var crossBlocked = (resCross === false) && (bruiser.health === hp0);

    // (b) shooter itself passes through even while overlapping (bbox far first)
    missile.x = ${ps.x}; missile.y = ${ps.y};
    var resSelf = G.PIT_CheckThing(knight);      // far away: bbox early-out true
    missile.x = knight.x; missile.y = knight.y;  // now on top of the shooter
    resSelf = G.PIT_CheckThing(knight);

    // (c) baron-fired missile vs knight: SAME pair — also species-equal, no dmg
    missile.target = bruiser;
    var kh0 = knight.health;
    var resPair = G.PIT_CheckThing(knight);
    var pairBlocked = (resPair === false) && (knight.health === kh0);
    // (d) baron-fired missile vs zombie: normal species -> damage lands
    missile.target = bruiser;
    missile.x = zombie.x; missile.y = zombie.y;
    G.setTmthing(missile);
    var hz = zombie.health;
    var resDmg = G.PIT_CheckThing(zombie);
    var dmgLands = (resDmg === false) && (hz - zombie.health >= 5);

    P_RemoveMobj(missile); P_RemoveMobj(knight); P_RemoveMobj(bruiser);
    if (!(zombie.flags & 0x100000 /*MF_CORPSE*/)) P_RemoveMobj(zombie);
    return { crossBlocked: crossBlocked, resSelf: resSelf, pairBlocked: pairBlocked, dmgLands: dmgLands };
  })()`);
  check('PIT_CheckThing: knight-fired missile vs baron = explode NO damage', r.crossBlocked === true, r);
  check('PIT_CheckThing: missile passes through its own shooter (true)', r.resSelf === true, r);
  check('PIT_CheckThing: baron-fired missile vs knight = explode NO damage (pair is symmetric)', r.pairBlocked === true, r);
  check('PIT_CheckThing: baron-fired missile vs zombie still damages (guard is species-only)', r.dmgLands === true, r);
}

// ---- 3./8. source-level gospel bans ----------------------------------------
{
  const src = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  const thc = src.slice(src.indexOf('function P_ThingHeightClip'),
    src.indexOf('function P_ThingHeightClip') + 900);
  check('P_ThingHeightClip: unconditional tmfloorz adopt (no stale-floor branch)',
    /thing\.floorz = tmfloorz;\s*\n\s*thing\.ceilingz = tmceilingz;/.test(thc) && !/oldfloorz/.test(thc));
  const pst = src.slice(src.indexOf('function PTR_ShootTraverse'),
    src.indexOf('function PTR_ShootTraverse') + 3200);
  check('PTR_ShootTraverse: no invented topslope/bottomslope window; gospel per-line tests',
    !/[^g]bottomslope\s*=/.test(pst.replace(/thingbottomslope/g, 'TB')) &&
    !/(^|[^g])topslope\s*=/.test(pst.replace(/thingtopslope/g, 'TT')) &&
    /frontsector\.floorheight !== li\.backsector\.floorheight/.test(pst) &&
    /frontsector\.ceilingheight !== li\.backsector\.ceilingheight/.test(pst));
  const aim = src.slice(src.indexOf('function PTR_AimTraverse'),
    src.indexOf('function PTR_AimTraverse') + 1600);
  check('PTR_AimTraverse: gospel openbottom>=opentop stop + height-differ conditionals',
    /openbottom >= opentop/.test(aim) && /floorheight !== li\.backsector\.floorheight/.test(aim));
  const lin = src.slice(src.indexOf('function P_LineAttack'),
    src.indexOf('function P_LineAttack') + 900);
  check('P_LineAttack: no ±FU slope seeding (gospel sets nothing)',
    !/topslope = slope/.test(lin));
  const z = src.slice(src.indexOf('function PTR_ShootTraverse'),
    src.indexOf('function PTR_ShootTraverse') + 3200);
  check('PTR_ShootTraverse: sky checks are gospel (z>front ceiling + back-sky hack)',
    /z > li\.frontsector\.ceilingheight/.test(z) &&
    /li\.backsector && li\.backsector\.ceilingpic === G\.skyflatnum/.test(z));
}

// ---- 4. P_ExplodeMissile deathsound -----------------------------------------
{
  const r = run(`(function () {
    var log = [];
    var realS = window.Snd.S_StartSound;
    window.Snd.S_StartSound = function (o, id) { log.push(id); };
    var mo = P_SpawnMobj(${ps.x}, ${ps.y}, -2147483648, 33 /*MT_ROCKET*/);
    G.P_ExplodeMissile(mo);
    window.Snd.S_StartSound = realS;
    var ds = G.mobjinfo[33].deathsound;
    var ok = ds !== 0 && log.indexOf(ds) >= 0;
    P_RemoveMobj(mo);
    return { ok: ok, log: log, ds: ds };
  })()`);
  check('P_ExplodeMissile: deathsound fires (sfx ' + r.ds + ')', r.ok === true, r);
}

// ---- 5. P_SpawnMissile seesound ---------------------------------------------
{
  const r = run(`(function () {
    var log = [];
    var realS = window.Snd.S_StartSound;
    window.Snd.S_StartSound = function (o, id) { log.push(id); };
    var th = G.P_SpawnMissile(player.mo, player.mo, 33 /*MT_ROCKET*/);
    window.Snd.S_StartSound = realS;
    var ss = G.mobjinfo[33].seesound;
    var ok = ss !== 0 && log.indexOf(ss) >= 0;
    P_RemoveMobj(th);
    return { ok: ok, log: log, ss: ss };
  })()`);
  check('P_SpawnMissile: launch seesound fires on the missile (sfx ' + r.ss + ')', r.ok === true, r);
}

// ---- 6. PIT_RadiusAttack boss immunity --------------------------------------
{
  const r = run(`(function () {
    var spider = P_SpawnMobj(${ps.x} + 2 * 65536, ${ps.y}, -2147483648, 19 /*MT_SPIDER*/);
    var cyb = P_SpawnMobj(${ps.x} + 3 * 65536, ${ps.y}, -2147483648, 21 /*MT_CYBORG*/);
    var z = P_SpawnMobj(${ps.x} + 2 * 65536, ${ps.y} + 64 * 65536, -2147483648, 1 /*MT_POSSESSED*/);
    z.health = 40;                           // 128-dmg bomb must visibly hurt it
    var spot = P_SpawnMobj(${ps.x}, ${ps.y}, -2147483648, 37 /*MT_PUFF*/);
    G.setBombspot(spot, spot, 128);
    var hs = spider.health, hc = cyb.health, hz = z.health;
    G.PIT_RadiusAttack(spider); G.PIT_RadiusAttack(cyb); G.PIT_RadiusAttack(z);
    var immune = (spider.health === hs) && (cyb.health === hc);
    var otherHit = hz - z.health > 0;
    P_RemoveMobj(spider); P_RemoveMobj(cyb); P_RemoveMobj(spot);
    if (!(z.flags & 0x100000 /*MF_CORPSE*/)) P_RemoveMobj(z);
    return { immune: immune, otherHit: otherHit, hz: hz, z1: z.health };
  })()`);
  check('PIT_RadiusAttack: spider+cyborg take ZERO splash', r.immune === true, r);
  check('PIT_RadiusAttack: zombie in range still damaged (guard is boss-only)', r.otherHit === true, r);
}

// ---- 7. gospel cheat bit values ----------------------------------------------
{
  const g = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  const m = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  const h = fs.readFileSync(path.join(root, 'src/hud.js'), 'utf8');
  check('game.js: no NOMOMENTUM=64 / GODMODE=1 / NOCLIP=2 remnants',
    !/cheats & 64/.test(g) && !/& 1\) \/\*CF_GODMODE/.test(g) && !/& 2 \/\*CF_NOCLIP/.test(g));
  check('game.js: gospel bits present (NOCLIP&1, GODMODE&2, NOMOMENTUM&4)',
    /cheats & 1 \/\*CF_NOCLIP/.test(g) && /cheats & 2\) \/\*CF_GODMODE/.test(g) &&
    (/cheats & 4 \/\*CF_NOMOMENTUM/.test(g) || /cheats & 4\) \|\| !onground/.test(g)));
  check('main.js: CF_NOCLIP=1, CF_GODMODE=2 (d_player.h)',
    /CF_NOCLIP = 1, CF_GODMODE = 2/.test(m));
  check('hud.js: CF_GODMODE=2', /CF_GODMODE = 2/.test(h));
}

// ---- 9. audit #6: P_CalcHeight bob angle uses C's INT step (FINEANGLES/20=409) ----
// Old port: ((FINEANGLES/20)*leveltime) — float 409.6*L, truncated by & —
// drifted the bob sine phase ±1-2 indices off C's int 409*L (p_user.c:108).
// Probe: one settle tick grounds the player (P_MovePlayer sets onground BEFORE
// P_CalcHeight in the same P_PlayerThink), leveltime is then set to a
// discriminating L (old/new forms give different bob terms), 1FU momentum gives
// bob = 0x4000, and one measured tick yields viewz. P_Ticker increments
// leveltime AFTER P_CalcHeight, so L is exactly what the probe consumes.
{
  const L = run(`(function () {
    for (var l = 1; l < 400; l++) {
      var aNew = ((8192 / 20 | 0) * l) & 8191;          // C int form (fixed port)
      var aOld = (((8192 / 20) * l) & 8191);            // old float form
      if (G.finesine[aNew] !== G.finesine[aOld]) return l;
    }
    return -1;
  })()`);
  check('audit #6 discriminator: int vs float bob angle diverge at some leveltime',
    L !== -1, { L });
  const r = run(`(function () {
    var L = ${L};
    var pl = G.players[0], mo = pl.mo;
    // Sections 4/6 splash-damage the player at the spawn (their blast spot
    // sits at ps) — the bob probe needs a LIVE player; otherwise the settle
    // tick runs P_DeathThink (viewheight sink) instead of the live path.
    pl.playerstate = 2;                  // PST_LIVE
    pl.health = 100;
    pl.mo.reactiontime = 0;              // keep P_MovePlayer in the path
    G.G_Ticker({forwardmove:0, sidemove:0, angleturn:0, buttons:0});   // settle (grounded)
    G.leveltime = L;
    mo.momx = 65536; mo.momy = 0;              // 1FU → bob = (FM(1FU,1FU))>>2 = 0x4000
    var z0 = mo.z, vh0 = pl.viewheight;
    var sec = mo.subsector.sector;
    G.G_Ticker({forwardmove:0, sidemove:0, angleturn:0, buttons:0});   // measured
    var aNew = ((8192 / 20 | 0) * L) & 8191;
    var aOld = (((8192 / 20) * L) & 8191);
    var bobNew = FixedMul((0x4000 / 2 | 0), G.finesine[aNew]);
    var bobOld = FixedMul((0x4000 / 2 | 0), G.finesine[aOld]);
    var expNew = (z0 + vh0 + bobNew) | 0;
    return {
      vz: pl.viewz, expNew: expNew,
      expOld: (z0 + vh0 + bobOld) | 0,
      distinct: bobNew !== bobOld,
      belowCeil: expNew < (sec.ceilingheight - 4 * 65536)
    };
  })()`);
  check('audit #6 preconditions: bob terms differ at L, viewz below ceiling clamp',
    r.distinct === true && r.belowCeil === true, r);
  check('audit #6: viewz = z0 + viewheight + FM(bob/2, fsin[(409*L)&8191]) — C int angle',
    r.vz === r.expNew, r);
}

// ---- 10. audit #5/#6 source pins ---------------------------------------------
{
  const g = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  const xy = g.slice(g.indexOf('function P_XYMovement'), g.indexOf('function P_XYMovement') + 2600);
  check('P_XYMovement: trial position uses C trunc division (/ 2 | 0); remainder keeps >>= 1',
    /\(xmove \/ 2 \| 0\)/.test(xy) && /\(ymove \/ 2 \| 0\)/.test(xy) &&
    /xmove >>= 1; ymove >>= 1;/.test(xy));
  const ch = g.slice(g.indexOf('function P_CalcHeight'), g.indexOf('function P_CalcHeight') + 2000);
  check('P_CalcHeight: bob angle pins the C int step ((FINEANGLES / 20) | 0)',
    /\(\(G\.FINEANGLES \/ 20\) \| 0\) \* G\.leveltime/.test(ch));
}

// ---- 11. demo-drift sweep gates (2026-12-13, commit 14f310c + follow-ups) ----
// P_DamageMobj (p_inter.c:905-908) retarget truth table: BOTH VILE clauses —
// a VILE target re-acquires even with threshold set; a VILE SOURCE never
// re-targets its victims. Pre-fix: target clause commented out, source clause
// missing entirely (undocumented; found in the demo-drift sweep).
{
  const g = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  const dm = g.slice(g.indexOf('function P_DamageMobj'), g.indexOf('function P_DamageMobj') + 4200);
  check('P_DamageMobj: both VILE clauses present (p_inter.c:905-908)',
    /\(!target\.threshold \|\| target\.type === MT_VILE\)/.test(dm) &&
    /source\.type !== MT_VILE/.test(dm));

  run(`G.currentMapName='E1M1'; G.currentMapJson=__map; G.onLevelExit=function(){}; G.G_InitNew(2,1,1);`);
  const r = run(`(function () {
    var mo = G.players[0].mo;
    function spawn(type, dx, dy) {
      return P_SpawnMobj(mo.x + dx * 65536, mo.y + dy * 65536, -2147483648, type);
    }
    // (a) non-vile source -> victim acquires (target=source, threshold=100)
    var k1 = spawn(17, 64, 0);                              // MT_KNIGHT
    G.P_DamageMobj(k1, mo, mo, 3);
    var a = { tgt: k1.target === mo, thr: k1.threshold };
    // (b) VILE source -> victim does NOT acquire
    var v = spawn(3, -64, 0);                               // MT_VILE
    var k2 = spawn(17, 0, 64);
    G.P_DamageMobj(k2, v, v, 3);
    var b = { tgt: k2.target, thr: k2.threshold };
    // (c) VILE target with preset threshold, non-vile source -> STILL re-acquires
    v.threshold = 50; v.target = null;
    G.P_DamageMobj(v, mo, mo, 3);
    var c = { tgt: v.target === mo, thr: v.threshold };
    // (d) non-vile target with preset threshold -> skips (threshold intact)
    var k3 = spawn(17, 0, -64);
    k3.threshold = 50; k3.target = null;
    G.P_DamageMobj(k3, mo, mo, 3);
    var d = { tgt: k3.target, thr: k3.threshold };
    return { a: a, b: b, c: c, d: d };
  })()`);
  check('damage retarget: non-vile source acquires (target set; threshold 100 minus one A_Chase entry tick)',
    r.a.tgt === true && r.a.thr === 99, r);
  check('damage retarget: VILE source never re-targets victims (p_inter.c:908)',
    r.b.tgt === null && r.b.thr === 0, r);
  // NOTE: 99 not 100 — C's P_SetMobjState FIRES the state action on entry
  // (p_mobj.c: st->action.acp1(mobj) inside the do/while, port-identical at
  // game.js:2237-2252), so the seestate's A_Chase runs synchronously and
  // `actor.threshold--` decrements the just-set BASETHRESHOLD once. Observed
  // identically for the VILE-target path.
  check('damage retarget: VILE target re-acquires despite preset threshold (p_inter.c:905)',
    r.c.tgt === true && r.c.thr === 99, r);
  check('damage retarget: non-vile target keeps its threshold (no re-acquire)',
    r.d.tgt === null && r.d.thr === 50, r);
}
// T_VerticalDoor case 1 (UP): C handles ONLY pastdest (p_doors.c:157-203) —
// a blocked rising door is retried next tic (crush damage comes from
// T_MovePlane/P_ChangeSector). The port once grew a non-gospel crushed arm
// (freeze+wait for normal/blazeRaise, thinker removal otherwise). Negative
// control: the DOWN case (case -1) legitimately handles crushed.
{
  const g = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  const tv = g.slice(g.indexOf('function T_VerticalDoor'), g.indexOf('G.T_VerticalDoor'));
  const up = tv.slice(tv.indexOf('case 1:'));
  check('T_VerticalDoor UP: no `res === crushed` branch (C case 1 = pastdest only)',
    !/res === crushed/.test(up));
  check('T_VerticalDoor DOWN: crushed branch retained (negative control)',
    tv.slice(tv.indexOf('case -1:'), tv.indexOf('case 1:')).indexOf('res === crushed') !== -1 &&
    /else if \(res === crushed\)/.test(tv));
}

// Sector special 10/14 door spawners (p_doors.c:505-565): dedicated helpers —
// CLOSE-30 = normal type / direction 0 / 30*35 countdown (sits still, then
// closes and unlinks); 5MIN = direction 2 / topheight FindLowestCeiling−4FU /
// 5*60*35 countdown. Both clear sector->special. Pre-fix both routed through
// EV_DoDoor with the wrong type (close30ThenOpen: down→wait→up→vanish) and
// raw ceilingheight for topheight.
{
  const g = fs.readFileSync(path.join(root, 'src/game.js'), 'utf8');
  check('P_SpawnSpecials cases 10/14 wired to dedicated C helpers',
    /case 10: P_SpawnDoorCloseIn30\(sector\)/.test(g) &&
    /case 14: P_SpawnDoorRaiseIn5Mins\(sector\)/.test(g));
  run(`G.currentMapName='E1M1'; G.currentMapJson=__map; G.onLevelExit=function(){}; G.G_InitNew(2,1,1);`);
  const r = run(`(function () {
    function pick(special) {
      for (var i = 0; i < G.sectors.length; i++) {
        var s = G.sectors[i];
        if (!s.specialdata && !s.special && s.floorheight < s.ceilingheight) { s.special = special; return s; }
      }
      return null;
    }
    var s14 = pick(14); G.P_SpawnSpecials();
    var d = s14.specialdata;
    var out = { t: d.type, dir: d.direction, tc: d.topcountdown,
      thIsCeil: d.topheight === s14.ceilingheight, sp: s14.special, sd: !!d };
    var s10 = pick(10); G.P_SpawnSpecials();
    var d2 = s10.specialdata;
    out.c30 = { t: d2.type, dir: d2.direction, tc: d2.topcountdown, sp: s10.special, sd: !!d2 };
    return out;
  })()`);
  check('sector special 14 -> raiseIn5Mins door: dir 2, countdown 5*60*35, topheight != own ceiling, special cleared',
    r.t === 2 && r.dir === 2 && r.tc === 5 * 60 * 35 && r.thIsCeil === false && r.sp === 0 && r.sd === true, r);
  check('sector special 10 -> close30 normal-type door: dir 0, countdown 30*35, special cleared',
    r.c30.t === 0 && r.c30.dir === 0 && r.c30.tc === 30 * 35 && r.c30.sp === 0 && r.c30.sd === true, r);
}

console.log(failures ? 'PHYSICS-GATE: ' + failures + ' FAILURES' : 'PHYSICS-GATE all passed');
process.exit(failures ? 1 : 0);
