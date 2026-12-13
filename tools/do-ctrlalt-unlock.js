// do-ctrlalt-unlock.js — LIVE gate: Ctrl+Alt releases the cursor WITHOUT
// opening the menu; a bare (post-window) user release still opens it
// (release-as-Esc control). Real pointer lock is unreliable in headless, so
// the page stubs pointerLockElement + exitPointerLock and drives the REAL
// handlers with synthetic events (KeyboardEvent carries ctrlKey/altKey).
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
  await call('Runtime.enable'); await call('Page.enable');
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&t=' + Date.now() });
  for (let k = 0; k < 60; k++) { if (await ev(`!!(window.player && window.player.mo && !window.isWiping())`)) break; await sleep(500); }
  ok('usergame boots (E1M1)', (await ev(`!!(window.player && window.player.mo)`)) === true);

  // stub pointer-lock primitives (instance overrides; prototype survives)
  await ev(`(function(){
    var cv = document.querySelector('canvas');
    window.__fake = { locked: false };
    window.__unlockCalls = 0;
    Object.defineProperty(document, 'pointerLockElement', { configurable: true,
      get: function(){ return window.__fake.locked ? cv : null; } });
    document.exitPointerLock = function(){ window.__unlockCalls++; window.__fake.locked = false; };
    return 'ok';
  })()`);
  await ev(`window.__fake.locked = true; 'armed'`);
  // positive: Ctrl+Alt (the Alt keydown of the sequence carries both flags)
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, altKey: true, code: 'AltLeft', key: 'Alt', bubbles: true })); 'x'`);
  const rel = JSON.parse(await ev(`JSON.stringify({calls: window.__unlockCalls, locked: window.__fake.locked})`));
  ok('Ctrl+Alt keydown -> exitPointerLock called once, lock released', rel.calls === 1 && rel.locked === false, rel);
  await ev(`window.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft', bubbles: true })); 'x'`);
  // negative: plain key does nothing extra
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', key: 'a', bubbles: true })); 'x'`);
  const neg = JSON.parse(await ev(`JSON.stringify({calls: window.__unlockCalls})`));
  ok('plain keydown (no modifiers): no release', neg.calls === 1, neg);
  // suppression: pointerlockchange right after the Ctrl+Alt release -> NO menu
  await ev(`document.dispatchEvent(new PointerEvent('pointerlockchange')); 'x'`);
  await sleep(500);
  const m1 = JSON.parse(await ev(`JSON.stringify({menu: !!(window.MEN && MEN.menuactive)})`));
  ok('post-Ctrl+Alt pointerlockchange: menu stays CLOSED (suppresses release-as-Esc)', m1.menu === false, m1);
  // control: past the 500ms window, a bare release DOES open the menu (Esc path intact)
  await sleep(300);
  await ev(`document.dispatchEvent(new PointerEvent('pointerlockchange')); 'x'`);
  await sleep(500);
  const m2 = JSON.parse(await ev(`JSON.stringify({menu: !!(window.MEN && MEN.menuactive)})`));
  ok('control: bare pointerlockchange after window -> menu OPENS (Esc path intact)', m2.menu === true, m2);
  // cleanup: close menu, drop stubs (delete instance overrides -> prototype getters return)
  await ev(`(function(){
    if (window.MEN && MEN.M_ClearMenus) MEN.M_ClearMenus();
    delete document.exitPointerLock;
    delete document.pointerLockElement;
    return 'ok';
  })()`);
  ok('zero page exceptions', errors.length === 0, errors.slice(0, 3));
  await call('Page.navigate', { url: 'about:blank' });
  console.log(fails ? '\nDO-CTRLALT-UNLOCK: ' + fails + ' FAILURES' : '\nALL LIVE CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('PROBE FAIL:', e); process.exit(2); });
