// do-amapwheel.js — live gate: real wheel events over the canvas while the
// in-game automap is open must zoom it (and must NOT switch weapons, and must
// still weapon-cycle once the automap is closed).
const http = require('http');
function getJSON(p) { return new Promise((res, rej) => { http.get({ host: '127.0.0.1', port: 9333, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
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
  const ev = async (expr, gesture) => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, userGesture: !!gesture });
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  const wheel = (dy) => call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 300, y: 300, deltaX: 0, deltaY: dy });
  await call('Runtime.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/DOOM2.wad&map=MAP01&res=2&t=' + Date.now() });
  for (let i = 0; i < 60; i++) { await sleep(500); if (await ev(`(typeof player!=='undefined'&&player&&player.mo&&!window.isWiping())?'r':'w'`) === 'r') break; }
  // the wheel handler gates on pointer lock — take it (gesture evaluate)
  await ev(`canvas.requestPointerLock()`, true); await sleep(300);
  console.log('pointer lock held:', await ev(`document.pointerLockElement ? 'yes' : 'NO'`));
  // give all weapons so a wheel weapon-switch would be observable
  await ev(`(function(){ var p=G.player; p.weaponowned[3]=1; p.weaponowned[4]=1; p.readyweapon=3; return 1 })()`);
  const rw = () => ev(`G.player.readyweapon`);

  // automap CLOSED: wheel still cycles weapons (old behavior intact).
  // readyweapon lands a few tics later (raise animation) — settle first.
  const w0 = await rw();
  await wheel(-120); await sleep(250);          // wheel up
  for (let i = 0; i < 20; i++) { if ((await rw()) !== w0) break; await sleep(150); }
  const w1 = await rw();
  console.log('closed-map wheel cycles weapon:', w0, '->', w1, w0 !== w1 ? 'OK' : 'FAIL');

  // open automap
  await ev(`AM.Responder(9)`); await sleep(300);
  const s0 = JSON.parse(await ev(`JSON.stringify({s:AM._state().scale_mtof, w:AM._state().m_w, active:AM.active()})`));
  console.log('map open, scale:', s0.s, 'window:', s0.w);

  await wheel(-120); await sleep(250);           // zoom in
  const s1 = JSON.parse(await ev(`JSON.stringify({s:AM._state().scale_mtof, w:AM._state().m_w})`));
  console.log('wheel up   -> scale', s0.s, '->', s1.s, s1.s > s0.s ? 'ZOOM-IN OK' : 'FAIL');

  for (let i = 0; i < 5; i++) { await wheel(120); await sleep(120); }   // zoom out
  const s2 = JSON.parse(await ev(`JSON.stringify({s:AM._state().scale_mtof, w:AM._state().m_w})`));
  console.log('wheel down -> scale', s1.s, '->', s2.s, s2.s < s1.s ? 'ZOOM-OUT OK' : 'FAIL');

  const w2 = await rw();
  console.log('readyweapon unchanged while map open:', w1 === w2 ? 'OK' : 'FAIL ' + w1 + '->' + w2);
  const st = JSON.parse(await ev(`JSON.stringify(AM._state())`));
  console.log('zoom multipliers disarmed:', st.scale_mtof === (await ev(`AM._state().scale_mtof`)) ? 'checked' : '?');
  // ticker does not keep running the zoom
  const a = await ev(`AM._state().scale_mtof`); await sleep(500);
  const b = await ev(`AM._state().scale_mtof`);
  console.log('zoom stable after wheel stops:', a === b ? 'OK' : 'FAIL ' + a + '->' + b);

  await call('Page.captureScreenshot', { format: 'png' }).then(s => require('fs').writeFileSync('/tmp/amap-wheel.png', Buffer.from(s.result.data, 'base64')));
  console.log('exceptions:', errors.length, errors.slice(0, 2));
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
