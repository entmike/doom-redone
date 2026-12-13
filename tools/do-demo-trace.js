// tools/do-demo-trace.js — demo-playback verification through the REAL path
// (m_menu G_DoPlayDemo -> readDemoTiccmd -> G_Ticker), 2026-12-13.
//
// Answers "are we sure the demo playback and game tick state are correct?":
//   node tools/do-demo-trace.js                  synthetic self-test:
//     per-tic byte alignment, angle integration (Δangle == angleturn<<16),
//     imp-kill event timing, gametic/leveltime bookkeeping, and replay
//     determinism through the real reader chain.
//   node tools/do-demo-trace.js --file X.lmp [--from N] [--to M]
//     replays a real demo (header drives skill/ep/map, E1M1-E1M9 base) and
//     dumps the per-tic trace window + alignment report.
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');
let fails = 0;
function ok(name, cond, extra) {
  console.log((cond ? 'ok   - ' : 'FAIL - ') + name + (cond || extra === undefined ? '' : ' ' + JSON.stringify(extra)));
  if (!cond) fails++;
}

const HOOKS_SRC = `MEN.Init({
  state: () => {}, newGame: () => {}, playDemo: () => {},
  initNew: (sk, ep, map, reader) => {
    G.currentMapName = globalThis.__mapKey;
    G.currentMapJson = JSON.parse(globalThis.__maps[globalThis.__mapKey]);   // __maps holds JSON strings; loadLevel wants the object
    G.onLevelExit = function () {};
    G.G_InitNew(sk, ep, map);
    G.menuactive = false;
    globalThis.__reader = reader;
    G.demoplayback = true;                    // main.js:1029 sync
    globalThis.__usergame = false;
  },
  usergame: v => { if (v === undefined) return globalThis.__usergame; globalThis.__usergame = !!v; },
  unpause: () => { G.paused = false; },
  gameActionNothing: () => {}, gameactionIsNothing: () => true,
  isTitleOrDemo: () => false, playerLive: () => {}, quit: () => {},
  setViewSize: () => {}, setMouseSensitivity: () => {},
});`;

function boot() {
  const ctx = vm.createContext({ console, Buffer });
  ctx.window = ctx;
  require('./wadboot-host')(ctx);         // fills the vm's __maps registry (E1M1..E1M9)
  for (const f of ['src/tables.js', 'src/engine.js', 'src/game.js', 'src/m_menu.js'])
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  const run = e => vm.runInContext(e, ctx);
  run(`globalThis.global = globalThis;                  // m_menu src() reads global.TITLE
       globalThis.__reader = null;
       globalThis.TITLE = { patches: {}, demos: {} };`);
  vm.runInContext(HOOKS_SRC, ctx);
  return { ctx, run };
}

// Deterministic scripted demo: idle -> turn L -> turn R -> advance -> attack
// pulses every 12 tics. Imp (type 11, doomednum 3001) spawned along the
// player's facing at 48 units, health 30: it aggros on sight and fights back,
// but player (500hp) + 12 pulses = kill guaranteed inside the 180-tic window
// (pain interruptions can only delay it). Two full replays stay bit-identical.
function synthTics() {
  const t = [];
  for (let n = 0; n < 180; n++) {
    if (n < 20) t.push([0, 0, 0, 0]);
    else if (n < 25) t.push([0, 0, 256, 0]);
    else if (n < 30) t.push([0, 0, -256, 0]);
    else if (n < 40) t.push([40, 0, 0, 0]);
    else t.push([0, 0, 0, (n % 12 < 2) ? 1 : 0]);
  }
  return t;
}
function demoBuffer(skill, ep, map, tics) {
  const b = [109, skill, ep, map, 0, 0, 0, 0, 0, 0, 0, 0, 0];   // ver+sk/ep/map +5 +playeringame[4]
  for (const [f, s, a, btn] of tics) {
    b.push(f & 0xff, s & 0xff, ((a + 128) >> 8) & 0xff, btn & 0xff);  // G_WriteDemoTiccmd writer format
  }
  b.push(0x80);
  return b;
}
const s8 = v => (v > 127 ? v - 256 : v);

// One tic through the real chain: reader fills cmd, snapshot, G_Ticker, snapshot.
function tic(ctx, run, withMonsters) {
  return JSON.parse(run(`(function () {
    var c = {forwardmove:0, sidemove:0, angleturn:0, buttons:0};
    globalThis.__reader(c);
    var pl = G.players[0], mo = pl.mo;
    var pre = {x:mo.x, y:mo.y, a:mo.angle>>>0, h:mo.health};
    G.G_Ticker(c);
    var post = {x:mo.x, y:mo.y, a:mo.angle>>>0, h:mo.health};
    var out = {c:c, pre:pre, post:post, lt:G.leveltime, gt:G.gametic,
               kd:pl.killcount, amm:pl.ammo.join(','), wp:pl.readyweapon, sh:pl.ammo[2],
               pw: pl.psprites[0].state ? pl.psprites[0].state.num : -1,
               my: globalThis.__myImp ? globalThis.__myImp.health : null};
    ${withMonsters ? `out.m = G.liveThinkers().filter(function(t){return t.type===11;}).map(function(t){return [t.x,t.y,t.health,t.state?t.state.num:-1];});` : ''}
    return JSON.stringify(out);
  })()`));
}

function runFlags() {
  const argv = process.argv.slice(2);
  const f = { file: null, from: 0, to: 1e9 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--file') f.file = argv[++i];
    else if (argv[i] === '--from') f.from = +argv[++i];
    else if (argv[i] === '--to') f.to = +argv[++i];
  }
  return f;
}

function impSpawn(run) {
  return run(`(function () {
    var mo = G.players[0].mo;
    mo.health = 500;                                             // survive the whole window
    var imp = P_SpawnMobj(mo.x + 48 * 65536, mo.y, -2147483648, 11);
    if (!imp) return false;
    imp.target = mo;
    imp.health = 30;                                             // 3-4 pistol hits
    imp.reactiontime = 1000;                                     // moot: sight resets it (game.js:4639) — 500hp covers the fightback
    mo.angle = G.R_PointToAngle2(mo.x, mo.y, imp.x, imp.y);      // face it: hitscan pulses land
    globalThis.__myImp = imp;                                    // track OUR imp (E1M1 has far idle ones too)
    return true;
  })()`);
}

(async () => {
  const flags = runFlags();
  let buf, label;
  if (flags.file) {
    buf = [...fs.readFileSync(flags.file)];
    label = path.basename(flags.file);
    if (buf[0] !== 109) { console.log(`WARN: version byte ${buf[0]} != 109 — m_menu would reject this demo`); }
  } else {
    buf = demoBuffer(2, 1, 1, synthTics());
    label = 'SYNTHETIC';
  }
  const skill = buf[1], ep = buf[2], map = buf[3];
  const mapKey = `E${ep}M${map}`;
  const { ctx, run } = boot();
  if (!ctx.__maps[mapKey]) { console.log(`FAIL: no map for header ${mapKey} (shareware doom1.wad covers E1M1-E1M9 only)`); process.exit(1); }
  run(`globalThis.__mapKey = '${mapKey}';`);

  function play(demoName, ntics, trace) {
    run(`global.TITLE.demos['${demoName}'] = '${Buffer.from(buf).toString('base64')}';
         globalThis.__reader = null;`);
    run(`MEN.G_DoPlayDemo('${demoName}')`);
    if (!run(`globalThis.__reader !== null`)) throw new Error('G_DoPlayDemo did not arm the reader (version rejected?)');
    if (!flags.file) impSpawn(run);   // synthetic punching_bag only — NEVER spawn into a real
                                      // recording: an extra thinker shifts P_Random consumption
                                      // and every later damage/pain roll would desync from the demo
    const snaps = [];
    let p = 13, mismatch = 0;
    for (let t = 0; t < ntics; t++) {
      if (buf[p] === 0x80) break;                       // DEMOMARKER
      const s = tic(ctx, run, true);
      // byte alignment: applied cmd must equal the demo bytes at p
      const ef = s8(buf[p]), es = s8(buf[p + 1]), ea = buf[p + 2] << 8, eb = buf[p + 3];
      if (s.c.forwardmove !== ef || s.c.sidemove !== es || s.c.angleturn !== ea || s.c.buttons !== eb) {
        mismatch++;
        if (mismatch < 4) console.log(`  MISALIGN t=${t} p=${p}: got ${JSON.stringify(s.c)} want f=${ef} s=${es} a=${ea} b=${eb}`);
      }
      if (trace && t >= flags.from && t <= flags.to) {
        const line = `t=${t} p=${p} cmd=(${s.c.forwardmove},${s.c.sidemove},${s.c.angleturn},${s.c.buttons}) ` +
          `pos=(${s.pre.x >> 16},${s.pre.y >> 16}) ang=${(s.post.a * 360 / 4294967296).toFixed(1)} ` +
          `hp=${s.pre.h} kd=${s.kd} amm=${s.amm} wp=${s.wp} pw=${s.pw} gt=${s.gt} lt=${s.lt} ` +
          `imps=${JSON.stringify(s.m)}`;
        console.log(trace ? line : `  ${line}`);
      }
      p += 4;
      snaps.push(s);
    }
    return { snaps, mismatch, endP: p, done: buf[p] === 0x80 };
  }

  if (flags.file) {
    const r = play('TRACEUSER', 100000, true);
    ok('no cmd/byte misalignment', r.mismatch === 0, { mismatch: r.mismatch });
    ok('demo ran to DEMOMARKER', r.done, { endP: r.endP, len: buf.length });
    console.log(`TRACE ${label}: skill=${skill} ep=${ep} map=${mapKey} tics=${r.snaps.length}`);
  } else {
    // ---- synthetic self-test ----
    const r1 = play('TRACEDEMO', 180, false);
    ok('every tic cmd matches demo bytes exactly', r1.mismatch === 0, { mismatch: r1.mismatch, tics: r1.snaps.length });
    ok('demo ran to its DEMOMARKER in 180 tics', r1.done && r1.snaps.length === 180, { n: r1.snaps.length, endP: r1.endP });

    // angle integration: per-tic delta == (angleturn << 16), mod 2^32
    let badAngle = 0, turnTics = 0;
    for (const s of r1.snaps) {
      if (s.c.angleturn === 0) continue;
      turnTics++;
      const want = ((s.c.angleturn << 16) >>> 0);
      const got = ((s.post.a - s.pre.a) >>> 0);
      if (got !== want) badAngle++;
    }
    ok(`angle integrates cmds exactly (${turnTics} turn tics)`, badAngle === 0, { badAngle });

    // bookkeeping
    const last = r1.snaps[r1.snaps.length - 1];
    ok('gametic/leveltime bookkeeping (180 anchored tics)', last.gt === 180 && last.lt === 180, { gt: last.gt, lt: last.lt });

    // imp kill event — track OUR spawned imp by reference (E1M1 has far idle ones too)
    const deathTic = r1.snaps.findIndex((s, i) => i > 0 && s.my != null && r1.snaps[i - 1].my != null && s.my <= 0 && r1.snaps[i - 1].my > 0);
    ok('imp (3001/MT_TROOP) engaged and DIED under fire', deathTic > 0 && last.kd >= 1,
      { deathTic, kd: last.kd, impFinalHp: last.my });
    const ammoDrops = r1.snaps.filter((s, i) => i > 0 && s.ammo < r1.snaps[i - 1].ammo).length;
    ok('pistol shots consumed (attack pulses fired)', ammoDrops >= 4, { ammoDrops });

    // replay determinism through the REAL chain (same ctx, re-InitNew re-anchors)
    const r2 = play('TRACEDEMO', 180, false);
    const f1 = r1.snaps[r1.snaps.length - 1], f2 = r2.snaps[r2.snaps.length - 1];
    const same = ['x', 'y', 'a', 'h'].every(k => f1.post[k] === f2.post[k]) &&
      f1.kd === f2.kd && JSON.stringify(f1.m) === JSON.stringify(f2.m) && r2.mismatch === 0;
    ok('replay #2 bit-identical to replay #1 (real reader chain)', same,
      { r1: { x: f1.post.x, y: f1.post.y, a: f1.post.a, kd: f1.kd }, r2: { x: f2.post.x, y: f2.post.y, a: f2.post.a, kd: f2.kd } });
  }
  console.log(fails ? 'DEMO-TRACE: ' + fails + ' FAILURES' : 'DEMO-TRACE all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });