// CRUSH-GATE — gospel PIT_ChangeSector/P_ChangeSector (p_map.c:1364-1444)
// plus two demo-arc pins: P_SpawnMobj movedir zero-init and the removed
// P_ShootSpecialLine case-2 arm. The old port version lacked the
// corpse-crunch and dropped-item branches, damaged corpses (!MF_SHOOTABLE
// gate missing), and derived mover veto from callback false-returns instead
// of the nofit global — reverting movers the tree continues and leaving
// DEMO1's tic-1910 zombie corpse as XDIE9 instead of tree S_GIBS (st 895).
// The shoot arm made real-WAD special-2 lines open when shot (DEMO2/E1M3
// door group fired at tic 2405 vs the recording's USE at 2440).
// Boots engine+game+sound headless on DOOM2 MAP01; never ticks (leveltime=0).
// MT_*/MF_* live in the game.js closure (not exported) — resolved via a
// typeof-guarded table; type indices are self-validated through doomednum.
const vm = require('vm'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const boot = require('./wadboot-host.js');
let fail = 0;
const ck = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };

const ctx = { console, Buffer, Math, JSON, Date,
  btoa: s => Buffer.from(s, 'binary').toString('base64'),
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  window: {}, localStorage: { m: new Map(), get length(){return this.m.size;}, key(i){return [...this.m.keys()][i];}, getItem(k){return this.m.has(k)?this.m.get(k):null;}, setItem(k,v){this.m.set(k,String(v));}, removeItem(k){this.m.delete(k);} } };
ctx.window = ctx;
vm.createContext(ctx);
boot(ctx, 'DOOM2.wad');
for (const f of ['src/engine.js', 'src/game.js', 'src/sound.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
const S = (c) => vm.runInContext(c, ctx);
S(`Snd.S_Init();`);
S(`G.currentMapJson = WAD.mapJson(__wad, "MAP01"); G.G_InitNew(3, 0, 1);`);

// constants: prefer live globals if exposed, else gospel doomdef/info.h values
S(`globalThis.K = {
  MF_SOLID:    (typeof MF_SOLID    !== 'undefined') ? MF_SOLID    : 1,        // doomdef.h
  MF_DROPPED:  (typeof MF_DROPPED  !== 'undefined') ? MF_DROPPED  : 0x20000, // doomdef.h
  MT_POSSESSED:(typeof MT_POSSESSED!== 'undefined') ? MT_POSSESSED: 1,       // info.h order
  MT_TROOP:    (typeof MT_TROOP    !== 'undefined') ? MT_TROOP    : 11,
  MT_CLIP:     (typeof MT_CLIP     !== 'undefined') ? MT_CLIP     : 63,
  MT_BLOOD:    (typeof MT_BLOOD    !== 'undefined') ? MT_BLOOD    : 38,
  GIBS: G.statenames.S_GIBS
};`);

// type-index self-validation (gospel doomednums per user profile / info.c)
const T = JSON.parse(S(`(function(){
  var pl = G.players[0].mo;
  var a = G.P_SpawnMobj(pl.x, pl.y + 256*65536, pl.z, K.MT_POSSESSED);
  var b = G.P_SpawnMobj(pl.x, pl.y - 256*65536, pl.z, K.MT_TROOP);
  return JSON.stringify([a.info.doomednum, b.info.doomednum]);
})()`));
ck(T[0] === 3004 && T[1] === 3001, 'type-index sanity: K.MT_POSSESSED->3004, K.MT_TROOP->3001 (got ' + T + ')');

// ---- A: clipped corpse (health<=0) crunches to S_GIBS, never vetoes -------
const A = JSON.parse(S(`(function(){
  var pl = G.players[0].mo;
  var z = G.P_SpawnMobj(pl.x, pl.y, pl.z, K.MT_POSSESSED);
  var sec = z.subsector.sector;
  z.health = -1;
  z.height = (sec.ceilingheight - sec.floorheight) + 4*65536; // force clip-fail
  var ret = G.P_ChangeSector(sec, false);
  return JSON.stringify({ ret: ret, st: z.state.num, gib: K.GIBS,
    solid: !!(z.flags & K.MF_SOLID), h: z.height, r: z.radius });
})()`));
ck(A.ret === false, 'A: corpse crunch does not veto the mover (nofit stays false, p_map.c:1444)');
ck(A.st === A.gib, 'A: clipped corpse (health<=0) -> S_GIBS');
ck(!A.solid && A.h === 0 && A.r === 0, 'A: gibbed corpse clears MF_SOLID, height=0, radius=0');

// ---- B: clipped MF_DROPPED item is removed, never vetoes -------------------
const B = JSON.parse(S(`(function(){
  var pl = G.players[0].mo;
  var c = G.P_SpawnMobj(pl.x, pl.y, pl.z, K.MT_CLIP);
  var sec = c.subsector.sector;
  c.flags |= K.MF_DROPPED;
  c.height = (sec.ceilingheight - sec.floorheight) + 4*65536;
  var ret = G.P_ChangeSector(sec, false);
  var gone = G.liveThinkers().indexOf(c) < 0;
  return JSON.stringify({ ret: ret, gone: gone });
})()`));
ck(B.gone === true, 'B: clipped MF_DROPPED item -> P_RemoveMobj');
ck(B.ret === false, 'B: dropped-item removal does not veto the mover');

// ---- C: shootable non-fit sets nofit -> mover VETOED (polarity pin) --------
const C = JSON.parse(S(`(function(){
  var pl = G.players[0].mo;
  var m = G.P_SpawnMobj(pl.x, pl.y, pl.z, K.MT_TROOP);
  var sec = m.subsector.sector;
  m.height = (sec.ceilingheight - sec.floorheight) + 4*65536;
  var hp0 = m.health, st0 = m.state.num;
  var ret = G.P_ChangeSector(sec, false);   // crushchange=false -> no damage
  var out = { ret: ret, hpSame: m.health === hp0, stSame: m.state.num === st0 };
  G.P_RemoveMobj(m);   // isolate: a clip-failing imp would leak into scenario D
  return JSON.stringify(out);
})()`));
ck(C.ret === true, 'C: shootable non-fit sets nofit -> P_ChangeSector true -> mover reverts (polarity pin)');
ck(C.hpSame && C.stSame, 'C: no damage/state change without crushchange');

// ---- D: crushchange + leveltime%4==0 -> P_DamageMobj(10) + blood spray -----
const D = JSON.parse(S(`(function(){
  G.leveltime = 0;
  var pl = G.players[0].mo;
  var m = G.P_SpawnMobj(pl.x, pl.y, pl.z, K.MT_TROOP);
  var sec = m.subsector.sector;
  m.height = (sec.ceilingheight - sec.floorheight) + 4*65536;
  var hp0 = m.health;
  var bB = G.liveThinkers().filter(function(t){ return t.type === K.MT_BLOOD; }).length;
  var ret = G.P_ChangeSector(sec, true);
  var bA = G.liveThinkers().filter(function(t){ return t.type === K.MT_BLOOD; }).length;
  return JSON.stringify({ ret: ret, dmg: hp0 - m.health, blood: bA - bB });
})()`));
ck(D.dmg === 10, 'D: crushchange + leveltime%4==0 -> P_DamageMobj(thing, 10)');
ck(D.blood === 1, 'D: exactly one blood mobj sprayed (damage BEFORE blood: tree RNG order)');
ck(D.ret === true, 'D: veto (nofit) still set under crush');

// ---- E: demo-arc pin — P_SpawnMobj leaves movedir at zero-init 0 -----------
const E = JSON.parse(S(`(function(){
  var pl = G.players[0].mo;
  var a = G.P_SpawnMobj(pl.x + 64*65536, pl.y, pl.z, K.MT_POSSESSED);
  var b = G.P_SpawnMobj(pl.x - 64*65536, pl.y, pl.z, K.MT_TROOP);
  return JSON.stringify([a.movedir, b.movedir]);
})()`));
ck(E[0] === 0 && E[1] === 0, 'E: spawned monsters have movedir 0 (DI_EAST) — tree never assigns (p_mobj.c); DEMO3 tic-1412 pin');

// ---- F: demo-arc pin — P_ShootSpecialLine ignores special 2 ----------------
const F = JSON.parse(S(`(function(){
  var mo = G.players[0].mo;
  var isPlayerBranch = !!mo.player;   // precondition: else the pin is vacuous
  var fake = { special: 2, tag: 11, flags: 0,
    v1: { x: 0, y: 0 }, v2: { x: -4194304, y: 0 }, dx: -4194304, dy: 0 };
  G.P_ShootSpecialLine(mo, fake);
  return JSON.stringify({ isPlayerBranch: isPlayerBranch, sp: fake.special });
})()`));
ck(F.isPlayerBranch === true, 'F(precondition): player mo takes the full switch branch');
ck(F.sp === 2, 'F: special 2 is NOT a shoot reaction (dev arm removed; tree p_spec.c only 24/46/47); DEMO2 tic-2405 pin');

console.log(fail ? '\nCRUSH-GATE: ' + fail + ' FAILURES' : '\nCRUSH-GATE all passed');
process.exit(fail ? 1 : 0);
