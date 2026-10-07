// cdp-highres.js — live HIGH-RES gate.
// Boots ?res=2 on the dev server, asserts canvas/engine raster = 640x400 and
// the level renders, then flips the resolution dropdown 2->1->3 live (mid
// level), asserting re-render each time and zero JS exceptions. Screenshots
// of each scale land in /tmp/hr-<s>.png for pixel/visual QC.
const http = require('http');
function getJSON(path) { return new Promise((res, rej) => { http.get({ host: '127.0.0.1', port: 9333, path }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const list = await getJSON('/json');
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  let id = 0; const pend = new Map(); const errors = [];
  ws.onmessage = e => { const j = JSON.parse(e.data);
    if (j.id && pend.has(j.id)) { pend.get(j.id)(j); pend.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown')
      errors.push(((j.params.exceptionDetails.exception || {}).description) || j.params.exceptionDetails.text);
  };
  const call = (m, p = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p })); });
  const ev = async expr => {
    const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return 'EXC ' + JSON.stringify((r.result.exceptionDetails.exception || {}).description || r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : 'NOVAL';
  };
  await call('Runtime.enable'); await call('Network.enable');
  await call('Network.setCacheDisabled', { cacheDisabled: true });
  await call('Page.navigate', { url: 'http://127.0.0.1:8791/index.html?wad=wads/doom1.wad&map=E1M1&res=2&t=' + Date.now() });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const ready = await ev(`(typeof player !== 'undefined' && player && player.mo && !window.isWiping()) ? 'ready' : 'w'`);
    if (ready === 'ready') break;
  }
  const probe = async () => JSON.parse(await ev(`JSON.stringify({
    cw: canvas.width, ch: canvas.height, RW: RW, RH: RH, S: RENDER_SCALE,
    vw: viewwidth, vh: viewheight, blocks: MEN.screenblocks,
    tic: (window.simTic ? simTic() : -1)
  })`));
  const nonblack = () => ev(`(function(){var b=viewbuffer.subarray(0,RW*RH),n=0;
    for(var i=0;i<b.length;i+=17) if(b[i]!==0xff000000)n++; return n;})()`);
  const st = await probe();
  console.log('boot@2:', JSON.stringify(st));
  let fails = 0;
  const ok = (name, cond, x) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + name, x === undefined ? '' : JSON.stringify(x)); if (!cond) fails++; };
  ok('canvas resized to 640x400', st.cw === 640 && st.ch === 400, st);
  ok('engine raster 640x400', st.RW === 640 && st.RH === 400, st);
  ok('nb@2 view painting', (await nonblack()) > 1000);

  // let the sim run: ticks must advance (no deadlock from the resize seam)
  const t0 = st.tic; await sleep(1000); const t1 = (await probe()).tic;
  ok('sim clock advancing after res boot', t1 > t0 + 20, { t0, t1 });

  // screenshot at 2x
  let shot = await call('Page.captureScreenshot', { format: 'png' });
  require('fs').writeFileSync('/tmp/hr-2.png', Buffer.from(shot.result.data, 'base64'));

  // live switch 2 -> 1 (dropdown-driven path)
  await ev(`applyResolution(1); document.getElementById('ch-res').value='1'`);
  await sleep(700);
  const s1 = await probe();
  ok('switch to 1x: canvas+raster 320x200', s1.cw === 320 && s1.ch === 200 && s1.RW === 320 && s1.RH === 200, s1);
  ok('switch to 1x: view still painting', (await nonblack()) > 500);

  // live switch 1 -> 3
  await ev(`applyResolution(3); document.getElementById('ch-res').value='3'`);
  await sleep(900);
  const s3 = await probe();
  ok('switch to 3x: canvas+raster 960x600', s3.cw === 960 && s3.ch === 600 && s3.RW === 960, s3);
  ok('switch to 3x: view still painting', (await nonblack()) > 1500);
  const t2 = (await probe()).tic; await sleep(800);
  ok('sim clock still advancing at 3x', (await probe()).tic > t2 + 15);
  shot = await call('Page.captureScreenshot', { format: 'png' });
  require('fs').writeFileSync('/tmp/hr-3.png', Buffer.from(shot.result.data, 'base64'));

  // automap overlay at 3x (in-game Tab path draws AM over the view in logical space)
  await ev(`AM.Start()`); await sleep(500);
  ok('automap at 3x composites (no throw)', errors.length === 0, errors.slice(0, 2));
  await ev(`AM.Stop()`); await sleep(300);

  // title path at 2x (menu/title pages go through the overlay compositor)
  await ev(`applyResolution(2)`); await sleep(500);
  ok('no JS exceptions across the whole session', errors.length === 0, errors.slice(0, 3));
  console.log(fails ? `\n${fails} FAILURE(S)` : '\nLIVE HIGH-RES OK');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
