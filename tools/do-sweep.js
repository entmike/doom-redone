// do-sweep.js — load DOOM2.wad MAP01, rotate 360°, report errors.
// Usage: node tools/do-sweep.js [res]   (sets ?res= explicitly; default 2)
const http = require('http'), fs = require('fs');
const RES = process.argv[2] || '2';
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
  let booted = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const st = await ev(`(typeof player!=='undefined'&&player&&player.mo&&(window.isWiping?!isWiping():1))?'ready':'w'`);
    if (st === 'ready') { booted = true; break; }
  }
  console.log('booted:', booted, '| hud:', await ev(`document.getElementById('hud').style.display==='none'?'clear':document.getElementById('hud').textContent`));
  console.log('state:', await ev(`JSON.stringify({map:G.currentMapName,RW:RW,S:RENDER_SCALE,nsub:numsubsectors,ntex:numtextures})`));

  // Full 360-degree turn. Vanilla keyboard: angleturn=40 -> mo.angle += 40<<10
  // per tic (=40960 BAM, 0.003456 rev/tic) => 131072 tics?? no: 2^32/40960 =
  // 104857 tics ~ 50 min (that's the SLOW vanilla keyboard rate *? vanilla is
  // 40<<10 per tic => 2^32/(40*1024*35) = 2993 tics? recompute: 40960*35 =
  // 1.43M/s -> 4294.97M/1.43M = 2997 s? -> 85 s wall). Sweep fast: angleturn
  // 640 (16x keyboard, still under the char clamp? ticcmd is a SIGNED CHAR:
  // max 127!). So sweep at 127 and count tics for a full wrap.
  const sweep = await ev(`(function(){
    try {
      var start = player.mo.angle >>> 0, prev = start, total = 0, guard = 0, TURN = 127;
      while (guard < 1200) {
        G.G_Ticker({forwardmove:0, sidemove:0, angleturn:TURN, buttons:0});
        var a = player.mo.angle >>> 0, d = (a - prev) >>> 0;
        if (d > 2147483648) d -= 4294967296;
        total += d; prev = a; guard++;
        if (guard % 10 === 0) R_RenderPlayerView(player);   // render every 10th tic
        if (total >= 4294967296) break;                     // full wrap
      }
      R_RenderPlayerView(player);
      return JSON.stringify({tics:guard, sweptDeg:Math.round(total/4294967296*360),
        err:null});
    } catch (e) { return JSON.stringify({tics:guard, sweptDeg:0, err:e.message, stack:(e.stack||'').split('\\n').slice(0,3).join(' | ')}); }
  })()`);
  console.log('sweep:', typeof sweep === 'string' ? sweep.slice(0, 400) : sweep);
  await sleep(1500);
  console.log('hud after live loop:', await ev(`document.getElementById('hud').style.display==='none'?'clear':document.getElementById('hud').textContent`));
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('/tmp/doom2-sweep-res' + RES + '.png', Buffer.from(shot.result.data, 'base64'));
  console.log('exceptions:', errors.length, errors.slice(0, 3));
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
