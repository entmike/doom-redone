// do-panel-tabs.js — LIVE gate: tab switching works, CONTROL TO FIRE defaults
// off, and the attack semantics hold end-to-end:
//   (1) boot usergame; CONTROLS pane hidden, CHEATS visible, ctrlfire unchecked;
//   (2) hold Control 400ms with the option OFF -> ammo UNCHANGED (the default
//       kills the gospel Ctrl-attack — the user-requested behavior);
//   (3) switch to the CONTROLS tab, check CONTROL TO FIRE -> flag true;
//   (4) hold Control again -> ammo DROPS (BT_ATTACK engages);
//   (5) Space still fires with the option off path irrelevant (control:
//       Space hold drops ammo too — unconditional binding);
//   (6) back to CHEATS tab -> panes/classes flip; zero exceptions.
'use strict';
const http = require('http');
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
  const ev = async e => (await call('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value;
  const key = (type, code) => call('Input.dispatchKeyEvent', { type, key: code, code, windowsVirtualKeyCode: code === 'ControlLeft' ? 17 : 32, nativeVirtualKeyCode: code === 'ControlLeft' ? 17 : 32 });
  const ammo = () => ev(`(function(){ var pl = window.player && (window.player.player || window.player);
    return (pl && pl.ammo) ? pl.ammo.reduce(function(a,b){return a+b;},0) : -1; })()`);

  await call('Runtime.enable'); await call('Page.enable');
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&t=' + Date.now() });
  for (let k = 0; k < 60; k++) { if (await ev(`!!(window.player && window.player.mo && !window.isWiping())`)) break; await sleep(500); }
  ok('usergame boots (E1M1)', (await ev(`!!(window.player && window.player.mo)`)) === true);

  // (1) default chrome state
  const st0 = JSON.parse(await ev(`JSON.stringify({
    cheatsVis: getComputedStyle(document.getElementById('pane-cheats')).display !== 'none',
    controlsVis: getComputedStyle(document.getElementById('pane-controls')).display !== 'none',
    ctrlOn: document.getElementById('ch-ctrlfire').checked,
    flag: window.getCtrlFireEnabled(),
    freelook: document.getElementById('ch-freelook').checked,
    inControls: document.getElementById('pane-controls').contains(document.getElementById('ch-freelook'))
      && document.getElementById('pane-controls').contains(document.getElementById('ch-tradmousey'))
      && document.getElementById('pane-controls').contains(document.getElementById('ch-ctrlfire'))
  })`));
  ok('defaults: CHEATS pane visible, CONTROLS hidden, CONTROL TO FIRE unchecked',
    st0.cheatsVis && !st0.controlsVis && st0.ctrlOn === false && st0.flag === false, st0);
  ok('CONTROLS pane owns freelook + mousewalk + control-to-fire', st0.inControls === true, st0);

  // (2) Control OFF by default => no fire
  const a0 = await ammo();
  await key('keyDown', 'ControlLeft'); await sleep(450); await key('keyUp', 'ControlLeft'); await sleep(250);
  const a1 = await ammo();
  ok('option OFF: holding Control does NOT fire (ammo unchanged)', a0 === a1 && a0 > 0, { a0, a1 });

  // (3) switch tab, enable
  await ev(`document.getElementById('tab-controls').click(); 'x'`); await sleep(150);
  const st1 = JSON.parse(await ev(`JSON.stringify({
    cheatsVis: getComputedStyle(document.getElementById('pane-cheats')).display !== 'none',
    controlsVis: getComputedStyle(document.getElementById('pane-controls')).display !== 'none',
    activeK: document.getElementById('tab-controls').classList.contains('active')
  })`));
  ok('CONTROLS tab click flips panes + active class', !st1.cheatsVis && st1.controlsVis && st1.activeK, st1);
  await ev(`(function(){ var c = document.getElementById('ch-ctrlfire'); c.checked = true; c.onchange(); return window.getCtrlFireEnabled(); })()`);
  const on = await ev(`window.getCtrlFireEnabled()`);
  ok('checkbox enables the flag', on === true, { on });

  // (4) Control ON => fires
  const a2 = await ammo();
  await key('keyDown', 'ControlLeft'); await sleep(450); await key('keyUp', 'ControlLeft'); await sleep(400);
  const a3 = await ammo();
  ok('option ON: holding Control FIRES (ammo dropped)', a3 < a2, { a2, a3 });

  // (5) Space unconditional (it must fire regardless — gospel Space binding)
  await ev(`(function(){ var c = document.getElementById('ch-ctrlfire'); c.checked = false; c.onchange(); return 'x'; })()`);
  const a4 = await ammo();
  await key('keyDown', 'Space'); await sleep(450); await key('keyUp', 'Space'); await sleep(400);
  const a5 = await ammo();
  ok('Space fires with the option OFF (unconditional gospel binding)', a5 < a4, { a4, a5 });

  // (6) back to CHEATS
  await ev(`document.getElementById('tab-cheats').click(); 'x'`); await sleep(150);
  const st2 = JSON.parse(await ev(`JSON.stringify({
    cheatsVis: getComputedStyle(document.getElementById('pane-cheats')).display !== 'none',
    controlsVis: getComputedStyle(document.getElementById('pane-controls')).display !== 'none'
  })`));
  ok('CHEATS tab click flips back', st2.cheatsVis && !st2.controlsVis, st2);
  ok('zero page exceptions', errors.length === 0, errors.slice(0, 3));
  await call('Page.navigate', { url: 'about:blank' });
  console.log(fails ? '\nDO-PANEL-TABS: ' + fails + ' FAILURES' : '\nALL LIVE CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('PROBE FAIL:', e); process.exit(2); });
