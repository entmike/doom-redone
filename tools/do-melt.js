// do-melt.js — time the real melt wipe through the live driver at ?res=N.
const http = require('http');
const RES = process.argv[2] || '4';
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
  const ev = async expr => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'EXC ' + (((r.result.exceptionDetails.exception || {}).description) || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  await call('Runtime.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: `http://127.0.0.1:8791/index.html?wad=wads/DOOM2.wad&map=MAP01&res=${RES}&t=` + Date.now() });
  for (let i = 0; i < 60; i++) { await sleep(500); if (await ev(`(typeof player!=='undefined'&&player&&player.mo&&!window.isWiping())?'r':'w'`) === 'r') break; }
  // force the wipe; wait for the driver to arm it (one rAF late), then time
  // how long isWiping() stays true (wall clock)
  const ms = await ev(`(async function(){
    window.forceWipe();
    var t0 = performance.now();
    while (!window.isWiping() && performance.now() - t0 < 3000)
      await new Promise(r => requestAnimationFrame(r));
    if (!window.isWiping()) return -1;
    var t1 = performance.now();
    while (window.isWiping() && performance.now() - t1 < 15000)
      await new Promise(r => requestAnimationFrame(r));
    return Math.round(performance.now() - t1);
  })()`);
  const hud = await ev(`document.getElementById('hud').style.display==='none'?'clear':document.getElementById('hud').textContent`);
  console.log(`res=${RES} melt wall time: ${ms} ms | hud: ${hud} | exceptions: ${errors.length}`, errors.slice(0, 2));
  process.exit(errors.length || typeof ms !== 'number' || ms > 3000 ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
