// do-shrink.js — boot at res, press '-' N times (vanilla view shrink),
// then advance/observe: error strip, exceptions, sim clock.
const http = require('http'), fs = require('fs');
const RES = process.argv[2] || '2';
const N = +(process.argv[3] || 3);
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
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return 'EXC ' + (((r.result.exceptionDetails.exception || {}).description) || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  await call('Runtime.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: `http://127.0.0.1:8791/index.html?wad=wads/DOOM2.wad&map=MAP01&res=${RES}&t=` + Date.now() });
  for (let i = 0; i < 60; i++) { await sleep(500); if (await ev(`(typeof player!=='undefined'&&player&&player.mo&&!window.isWiping())?'r':'w'`) === 'r') break; }
  console.log('state:', await ev(`JSON.stringify({sb:MEN.screenblocks,RW:RW,vw:viewwidth,vh:viewheight,vx:viewwindowx,vy:viewwindowy})`));
  for (let k = 0; k < N; k++) {
    // real key events into the page (code 'Minus' -> CH map -> keyQueue)
    await call('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Minus', key: '-', windowsVirtualKeyCode: 189, nativeVirtualKeyCode: 189 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Minus', key: '-', windowsVirtualKeyCode: 189, nativeVirtualKeyCode: 189 });
    await sleep(350);
    console.log(`after '-':`, await ev(`JSON.stringify({sb:MEN.screenblocks,vw:viewwidth,vh:viewheight,vx:viewwindowx,vy:viewwindowy,err:document.getElementById('hud').style.display==='none'?null:document.getElementById('hud').textContent})`));
  }
  await sleep(2000);
  const t1 = await ev(`window.simTic()`); await sleep(600); const t2 = await ev(`window.simTic()`);
  console.log('sim advancing:', t2 > t1, `(${t1} -> ${t2})`);
  console.log('hud:', await ev(`document.getElementById('hud').style.display==='none'?'clear':document.getElementById('hud').textContent`));
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`/tmp/shrink-res${RES}-${N}.png`, Buffer.from(shot.result.data, 'base64'));
  console.log('exceptions:', errors.length, errors.slice(0, 3));
  process.exit(0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
