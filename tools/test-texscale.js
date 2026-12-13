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
ck(S(`flatMips && flatMipStrides && flatMips.length === numflats &&
      flatMips.every(function(ch, i){ return ch[0] === flatpix[i]; }) &&
      flatMipStrides.every(function(st){ for (var k = 1; k < st.length; k++) if (st[k] !== ((st[k-1] >> 1) || 1)) return false; return true; })`),
  'flat chains per flat: L0 === flatpix (no copy), strides halve');
ck(S(`setTexScale(0); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumn && colfunc === R_DrawColumn`),
  'mode 0: wallcolfunc===R_DrawColumn (byte-identical default path)');

// --- 5. SMOOTH wall drawer unit (synthetic column; dc_iscale=0 => every pixel shares one frac)
// cm = table 16 — NON-ZERO: cm=0 makes (cm+idx)&0xff ≡ cm+idx and would hide
// LUT-index drift (this exact blind spot shipped the darkness bug once).
const U = JSON.parse(S(`(function(){
  R_InitData(); R_InitColormaps();
  setTexScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  var src = new Uint8Array(256);
  src[64] = 1; src[65] = 8;        // col 0 (off 0):   v=64 idx 1, v+1 idx 8
  src[192] = 2; src[193] = 4;      // col 1 (off 128): v=64 idx 2, v+1 idx 4
  dc_x = 5; dc_yl = 10; dc_yh = 13; dc_iscale = 0;
  dc_source = src; dc_srcoff = 0; dc_srcoff2 = 128;
  dc_colormap = 16 << 8; dc_translation = null;
  var px = [];
  function grab(){ px = []; for (var i = 0; i < 4; i++) px.push(viewbuffer[ylookup[10+i] + columnofs[5]] >>> 0); }
  dc_fu = 0;                        // v-only phase (fu==0 degenerates bilinear exactly)
  dc_texturemid = (64 << 16);              // w = 0: texel-aligned
  R_DrawColumnSmooth(); grab(); var smoothW0 = px.slice();
  R_DrawColumn(); grab(); var origW0 = px.slice();
  dc_texturemid = (64 << 16) | 0x8000;     // w = 0x8000: exact midpoint
  R_DrawColumnSmooth(); grab(); var smoothMid = px.slice();
  dc_texturemid = (64 << 16) | 0xffff;     // w ~ 1: nearly c1
  R_DrawColumnSmooth(); grab(); var smoothF = px.slice();
  dc_fu = 0x4000;                          // bilinear phase: 1/4 toward column 1
  dc_texturemid = (64 << 16);              // w = 0: pure horizontal blend
  R_DrawColumnSmooth(); grab(); var smoothFU = px.slice();
  dc_texturemid = (64 << 16) | 0x8000;     // full bilinear
  R_DrawColumnSmooth(); grab(); var smoothFW = px.slice();
  setTexScale(0);
  var CM = 16 << 8;
  return JSON.stringify({
    c0: PIX_LUT[CM + 1] >>> 0, c1: PIX_LUT[CM + 8] >>> 0,
    c01: PIX_LUT[CM + 2] >>> 0, c11: PIX_LUT[CM + 4] >>> 0,
    smoothW0: smoothW0, origW0: origW0, smoothMid: smoothMid, smoothF: smoothF,
    smoothFU: smoothFU, smoothFW: smoothFW });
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
  'fu=0,w=0: SMOOTH pixels IDENTICAL to vanilla drawer and plain c0 (texel-aligned exactness)');
ck(U.smoothMid.every(p => p === blend(U.c0, U.c1, 0x8000)),
  'fu=0,w=0x8000: exact rounded 50/50 blend of the two colormap-LUT colors');
ck(U.smoothF.every(p => [0, 8, 16].every(k => Math.abs(((p >> k) & 0xff) - ((U.c1 >> k) & 0xff)) <= 1)),
  'fu=0,w=0xffff: within 1/255 per channel of c1 (rounding)');
ck(U.smoothFU.every(p => p === blend(U.c0, U.c01, 0x4000)),
  'fu=0x4000,w=0: horizontal bilinear 1/4 blend of the col0/col1 LUT colors');
ck(U.smoothFW.every(p => p === blend(blend(U.c0, U.c01, 0x4000), blend(U.c1, U.c11, 0x4000), 0x8000)),
  'fu=0x4000,w=0x8000: full bilinear = per-row h-blend, then v-blend (hand-computed)');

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
  dc_colormap = 16 << 8; dc_translation = null;    // NON-ZERO cm (see section 5 note)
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

// --- 5b2. MIP robustness (user-reported: black walls after level loads) —
// loadMap() nulls the caches via R_InitData per transition; mode 1 must
// rebuild synchronously and NEVER skip a column (holes = black walls).
const RB = JSON.parse(S(`(function(){
  setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  var tid = -1;
  for (var t = 0; t < numtextures; t++) if (texturestride[t] >= 16) { tid = t; break; }
  dc_x = 5; dc_yl = 10; dc_yh = 13; dc_iscale = 0;
  dc_source = texturepix[tid]; dc_srcoff = 0; dc_texid = tid;
  dc_colormap = 16 << 8; dc_translation = null;
  dc_texturemid = 8 << 16;                       // iscale 0 => v = 8 every pixel
  function grab(){ var a = []; for (var i = 0; i < 4; i++) a.push(viewbuffer[ylookup[10+i] + columnofs[5]] >>> 0); return a; }
  R_DrawColumn(); var vanilla = grab();
  texMips = null;                                 // simulate mid-mode loadMap nulling
  R_DrawColumnMip(); var healed = grab();         // must self-heal to identical pixels
  var rebuilt = !!(texMips && texMips.length === numtextures);
  dc_texid = -1;                                  // unknown-texid path: vanilla fallback
  R_DrawColumnMip(); var fallback = grab();
  dc_texid = tid;
  var initRebuild = (function(){ texMips = null; R_InitData();
    var y = !!(texMips && texMips.length === numtextures && flatMips); setTexScale(0); return y; })();
  return JSON.stringify({ vanilla: vanilla, healed: healed, fallback: fallback,
    rebuilt: rebuilt, initRebuild: initRebuild });
})()`));
ck(RB.rebuilt === true, 'null cache self-heals inside the MIP drawer (drawn, not skipped)');
ck(RB.healed.every((p, i) => p === RB.vanilla[i]), 'self-healed MIP column === vanilla (no holes)');
ck(RB.fallback.every((p, i) => p === RB.vanilla[i]), 'dc_texid=-1 falls back to the vanilla column (never skips)');
ck(RB.initRebuild === true, 'R_InitData rebuilds wall+flat chains synchronously under mode 1 (loadMap transition: zero black frames)');

// --- 5c. SPAN drawers (floors/ceilings): flatHalf unit, bilinear hand-check,
// MIP lod-0 identity vs vanilla R_DrawSpan — all with non-zero cm (table 16).
const FH = S(`(function(){
  var p = new Uint8Array(16); for (var i = 0; i < 16; i++) p[i] = i;
  return Array.from(flatHalf(p, 4, 4)).join(',');
})()`);
ck(FH === '2,4,10,12', 'flatHalf 4x4 row-major gradient -> 2x2 box averages (got ' + FH + ')');
const SP = JSON.parse(S(`(function(){
  var f = -1;
  for (var i = 0; i < numflats; i++) if (flatpix[i] && flatpix[i].length === 4096) { f = i; break; }
  setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  ds_x1 = 10; ds_x2 = 12; ds_y = 20; ds_colormap = 16 << 8;
  ds_xstep = 0; ds_ystep = 0;                                   // zero steps => lod 0
  ds_xfrac = (10 << 16) | 0x4000; ds_yfrac = (12 << 16) | 0x8000;
  function grabRow(){ var a = []; for (var i = 0; i < 2; i++) a.push(viewbuffer[ylookup[20] + columnofs[10+i]] >>> 0); return a; }
  ds_flatid = f; ds_source = flatpix[f];
  R_DrawSpan(); var spOrig = grabRow();
  R_DrawSpanMip(); var spMip = grabRow();
  var src2 = new Uint8Array(4096);
  for (var y = 0; y < 64; y++) for (var x = 0; x < 64; x++) src2[y*64+x] = (x*7 + y*13) & 0xff;
  ds_source = src2;
  R_DrawSpanSmooth(); var spSmooth = grabRow();
  var CM = 16 << 8;
  return JSON.stringify({ f: f, spOrig: spOrig, spMip: spMip, spSmooth: spSmooth,
    lut: [PIX_LUT[CM + src2[12*64+10]] >>> 0, PIX_LUT[CM + src2[12*64+11]] >>> 0,
          PIX_LUT[CM + src2[13*64+10]] >>> 0, PIX_LUT[CM + src2[13*64+11]] >>> 0],
    strides: flatMipStrides[f].join(',') });
})()`));
ck(SP.f >= 0 && SP.spOrig.every((p, i) => p === SP.spMip[i]),
  'SPAN MIP lod-0 === vanilla R_DrawSpan (non-zero cm, texel-identical)');
ck(SP.strides === '64,32,16,8,4,2,1', 'flat chain strides 64->1 (got ' + SP.strides + ')');
ck(SP.spSmooth[0] === blend(blend(SP.lut[0], SP.lut[1], 0x4000), blend(SP.lut[2], SP.lut[3], 0x4000), 0x8000),
  'SPAN SMOOTH = hand-computed bilinear of the 4 flat taps (fu=1/4, fv=1/2)');

// --- 6. purity: sim/save layers never see the mode (browser-local render state)
for (const f of ['src/game.js', 'src/p_saveg.js']) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  ck(!/TEX_SCALE_MODE|wallcolfunc|R_DrawColumn|setTexScale|texMips|texBuildMips|SpanSmooth|SpanMip|flatHalf|texLerp/.test(src),
    f + ' purity (no texture-mode references)');
}

console.log(fail ? '\nTEXSCALE-GATE: ' + fail + ' FAILURES' : '\nTEXSCALE-GATE all passed');
process.exit(fail ? 1 : 0);
