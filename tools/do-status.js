// do-status.js — quick peek at whatever page state CDP sees right now.
const http = require('http');
function getJSON(p) { return new Promise((res, rej) => { http.get({ host: '127.0.0.1', port: 9333, path: p }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej); }); }
(async () => {
  const list = await getJSON('/json');
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const j = JSON.parse(e.data); if (j.id && pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); } };
  const call = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  const ev = async expr => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return 'EXC ' + (((r.result.exceptionDetails.exception || {}).description) || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  console.log('url:', await ev('location.href'));
  console.log('booting?', await ev(`(typeof loadProgress!=='undefined'&&loadProgress)?JSON.stringify(loadProgress):'null'`));
  console.log('hud:', await ev(`document.getElementById('hud').style.display+' | '+document.getElementById('hud').textContent`));
  console.log('state:', await ev(`JSON.stringify({
    gs: (typeof gamestate!=='undefined'?gamestate:'?'),
    map: (typeof G!=='undefined'&&G&&G.currentMapName)||null,
    mo: !!(typeof player!=='undefined'&&player&&player.mo),
    RW: (typeof RW!=='undefined'?RW:0), S: (typeof RENDER_SCALE!=='undefined'?RENDER_SCALE:0),
    nsub: (typeof numsubsectors!=='undefined'?numsubsectors:0),
    ntex: (typeof numtextures!=='undefined'?numtextures:0),
    wipe: (window.isWiping?isWiping():false),
    tic: (window.simTic?simTic():-1)
  })`));
  process.exit(0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
