// TEXSCALE-GATE — texture-scaling experiment (DEVIATION): mode registry,
// wallcolfunc dispatch, SMOOTH drawer exactness, purity pins. The default
// (mode 0) must stay byte-identical — the rest of the suite pins that; this
// file pins only the NEW surface. Boots tables+engine headless on DOOM2.wad.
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
for (const f of ['src/tables.js', 'src/engine.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
const S = (c) => vm.runInContext(c, ctx);
S(`R_InitData(); R_InitColormaps(); setRenderScale(1); R_SetViewSize(11, 0); R_ExecuteSetViewSize();`);

// --- 1. UI ships the dropdown (original default + smooth; no dead mipmap yet)
const htmlSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
ck(/id="ch-texscale"/.test(htmlSrc), 'index.html ships ch-texscale select');
ck(/>tex: original</.test(htmlSrc) && />tex: mipmap</.test(htmlSrc) && />tex: smooth</.test(htmlSrc),
  'options: original + mipmap + smooth');

// --- 2. main.js wiring
const mainSrc = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
ck(/function applyTexScale\(m\)/.test(mainSrc) && /window\.applyTexScale/.test(mainSrc),
  'applyTexScale defined + exported');
ck(/doom-redone:texScale/.test(mainSrc), 'persistence key doom-redone:texScale');
const texCalls = (mainSrc.match(/initTexScale\(\);/g) || []).length;
ck(/function initTexScale\(\)/.test(mainSrc) && texCalls >= 2,
  'initTexScale defined AND called on BOTH boot paths (bootTitle + direct ?map=) — got ' + texCalls);
ck(/id="ch-texscale"[\s\S]{0,400}applyTexScale\(\+chTex\.value\)/.test(mainSrc) ||
  /applyTexScale\(\+chTex\.value\)/.test(mainSrc), 'dropdown listener wired');

// --- 3. engine mode semantics
ck(S(`setTexScale(1) === true && TEX_SCALE_MODE === 1 && setTexScale(1) === false`),
  'mode 1 (mipmap) accepted + no-change false');
ck(S(`setTexScale(7) === false && setTexScale(-2) === false && TEX_SCALE_MODE === 1`),
  'out-of-range / negative rejected');
ck(S(`setTexScale(2) === true && setTexScale(0) === true && TEX_SCALE_MODE === 0 && setTexScale(0) === false`),
  'modes 2/0 cycle cleanly');

// --- 4. dispatch: wall mode-aware; colfunc/basecolfunc (masked+sprite path) pristine
ck(S(`setTexScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumnSmooth && colfunc === R_DrawColumn && basecolfunc === R_DrawColumn`),
  'mode 2: wallcolfunc===Smooth; colfunc/basecolfunc untouched (masked/sprite stay unfiltered)');
ck(S(`setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumnMip && colfunc === R_DrawColumn && basecolfunc === R_DrawColumn`),
  'mode 1: wallcolfunc===Mip; colfunc/basecolfunc untouched');
ck(S(`texMips && texMipStrides && texMips.length === numtextures &&
      texMips.every(function(ch, i){ return ch[0] === texturepix[i]; }) &&
      texMipStrides.every(function(st){ for (var k = 1; k < st.length; k++) if (st[k] !== ((st[k-1] >> 1) || 1)) return false; return true; })`),
  'chain per texture: L0 === texturepix (no copy), strides halve with ||1 floor');
ck(S(`setTexScale(0); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumn && colfunc === R_DrawColumn`),
  'mode 0: wallcolfunc===R_DrawColumn (byte-identical default path)');

// --- 5. SMOOTH drawer unit (synthetic column; dc_iscale=0 => every pixel shares one frac)
const U = JSON.parse(S(`(function(){
  R_InitData(); R_InitColormaps();
  setTexScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  var src = new Uint8Array(256); src[64] = 1; src[65] = 8;   // texel idx at v=64 / v+1
  dc_x = 5; dc_yl = 10; dc_yh = 13; dc_iscale = 0;
  dc_source = src; dc_srcoff = 0; dc_colormap = 0; dc_translation = null;
  var px = [];
  function grab(){ px = []; for (var i = 0; i < 4; i++) px.push(viewbuffer[ylookup[10+i] + columnofs[5]] >>> 0); }
  dc_texturemid = (64 << 16);              // w = 0: texel-aligned
  R_DrawColumnSmooth(); grab(); var smoothW0 = px.slice();
  R_DrawColumn(); grab(); var origW0 = px.slice();
  dc_texturemid = (64 << 16) | 0x8000;     // w = 0x8000: exact midpoint
  R_DrawColumnSmooth(); grab(); var smoothMid = px.slice();
  dc_texturemid = (64 << 16) | 0xffff;     // w ~ 1: nearly c1
  R_DrawColumnSmooth(); grab(); var smoothF = px.slice();
  setTexScale(0);
  return JSON.stringify({ c0: PIX_LUT[1] >>> 0, c1: PIX_LUT[8] >>> 0,
    smoothW0: smoothW0, origW0: origW0, smoothMid: smoothMid, smoothF: smoothF });
})()`));
function blend(c0, c1, w) {                 // independent re-implementation of the expected pixels
  let out = 0xff000000;
  for (let k = 0; k < 24; k += 8) {
    const v0 = (c0 >> k) & 0xff, v1 = (c1 >> k) & 0xff;
    out |= ((v0 + (((v1 - v0) * w + 0x8000) >> 16)) & 0xff) << k;
  }
  return out >>> 0;
}
ck(U.smoothW0.every((p, i) => p === U.origW0[i] && p === (U.c0 >>> 0)),
  'w=0: SMOOTH pixels IDENTICAL to vanilla drawer and plain c0 (texel-aligned exactness)');
ck(U.smoothMid.every(p => p === blend(U.c0, U.c1, 0x8000)),
  'w=0x8000: exact rounded 50/50 blend of the two colormap-LUT colors');
ck(U.smoothF.every(p => [0, 8, 16].every(k => Math.abs(((p >> k) & 0xff) - ((U.c1 >> k) & 0xff)) <= 1)),
  'w=0xffff: within 1/255 per channel of c1 (rounding)');

// --- 5b. MIPMAP: pure box-average + lod-0 column identity vs the vanilla drawer
const HP = S(`(function(){
  var p = new Uint8Array(16); for (var i = 0; i < 16; i++) p[i] = i;
  return Array.from(mipHalf(p, 4, 4)).join(',');
})()`);
ck(HP === '2,4,10,12', 'mipHalf 4x4 gradient -> 2x2 box averages (got ' + HP + ')');
const M = JSON.parse(S(`(function(){
  var tid = -1;
  for (var t = 0; t < numtextures; t++) if (texturestride[t] >= 16) { tid = t; break; }
  setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  dc_x = 5; dc_yl = 10; dc_yh = 13; dc_iscale = FRACUNIT >> 2;   // < FRACUNIT => lod 0
  dc_texid = tid; dc_source = texturepix[tid]; dc_srcoff = 4 * texturestride[tid];
  dc_colormap = 0; dc_translation = null;
  dc_texturemid = ((8 << 16) + ((centery - 10) * (FRACUNIT >> 2))) | 0;  // v lands on 8
  var a = [], b = [];
  for (var i = 0; i < 4; i++) { R_DrawColumn(); a.push(viewbuffer[ylookup[10+i] + columnofs[5]] >>> 0); }
  for (var j = 0; j < 4; j++) { R_DrawColumnMip(); b.push(viewbuffer[ylookup[10+j] + columnofs[5]] >>> 0); }
  setTexScale(0);
  return JSON.stringify({ tid: tid, a: a, b: b, lv: (texMips && texMips[tid]) ? texMips[tid].length : 0 });
})()`));
ck(M.tid >= 0 && M.a.every(function(p, i) { return p === M.b[i]; }),
  'MIP drawer at lod 0 === vanilla drawer (column identity, tex ' + M.tid + ')');
ck(M.lv >= 1, 'chain has levels for the tested texture (' + M.lv + ')');

// --- 6. purity: sim/save layers never see the mode (browser-local render state)
for (const f of ['src/game.js', 'src/p_saveg.js']) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  ck(!/TEX_SCALE_MODE|wallcolfunc|R_DrawColumn|setTexScale|texMips|texBuildMips/.test(src),
    f + ' purity (no texture-mode references)');
}

console.log(fail ? '\nTEXSCALE-GATE: ' + fail + ' FAILURES' : '\nTEXSCALE-GATE all passed');
process.exit(fail ? 1 : 0);
