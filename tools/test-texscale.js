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

// --- 4. dispatch: wall + span mode-aware; colfunc/basecolfunc (masked+sprite path) pristine
ck(S(`setTexScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumnSmooth && spanfunc === R_DrawSpanSmooth &&
      colfunc === R_DrawColumn && basecolfunc === R_DrawColumn`),
  'mode 2: wallcolfunc===Smooth, spanfunc===Smooth; colfunc/basecolfunc untouched');
ck(S(`setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumnMip && spanfunc === R_DrawSpanMip &&
      colfunc === R_DrawColumn && basecolfunc === R_DrawColumn`),
  'mode 1: wallcolfunc===Mip, spanfunc===Mip; colfunc/basecolfunc untouched');
ck(!/texMips|flatMips|texBuildMips|mipHalf|flatHalf|ds_flatid|MipStrides/.test(
    fs.readFileSync(path.join(root, 'src/engine.js'), 'utf8')),
  'engine: no mip-chain machinery (box filter is cache-free by design)');
ck(S(`setTexScale(0); R_SetViewSize(11,0); R_ExecuteSetViewSize();
      wallcolfunc === R_DrawColumn && spanfunc === R_DrawSpan && colfunc === R_DrawColumn`),
  'mode 0: wallcolfunc===R_DrawColumn, spanfunc===R_DrawSpan (byte-identical default)');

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

// --- 5b. MIPMAP box-filter units — hand-computed RGB area averages at
// cm = table 16 (NON-ZERO; see section 5 note). Wall box: synthetic 4x4
// texture (texturewidth/stride/pix temporarily overridden, restored after):
// column-major blob, col c rows 0..3 hold values 4c+1..4c+4.
const BX = JSON.parse(S(`(function(){
  var tid = -1;
  for (var t = 0; t < numtextures; t++) if (texturestride[t] >= 16) { tid = t; break; }
  var sv = { w: texturewidth[tid], s: texturestride[tid], p: texturepix[tid] };
  texturewidth[tid] = 4; texturestride[tid] = 4;
  var blob = new Uint8Array(16);
  for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) blob[c * 4 + r] = c * 4 + r + 1;
  texturepix[tid] = blob;
  setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  var cm = 16 << 8;
  function drawOne(iscale, vstart, texid, srcoff) {
    dc_x = 5; dc_yl = 10; dc_yh = 10;                 // single pixel
    dc_iscale = iscale; dc_texid = texid;
    dc_source = blob; dc_srcoff = srcoff; dc_colormap = cm; dc_translation = null;
    dc_texturemid = ((vstart << 16) + ((centery - 10) * iscale)) | 0;  // frac(yl) = vstart<<16
    R_DrawColumnMip();
    return viewbuffer[ylookup[10] + columnofs[5]] >>> 0;
  }
  function luts(arr) { return arr.map(function(i){ return PIX_LUT[cm + (i & 0xff)] >>> 0; }); }
  var out = {
    a: drawOne(3 * FRACUNIT, 1, tid, 0),               // 2x2 box: rows 1-2, cols 0-1
    b: drawOne(3 * FRACUNIT, 3, tid, 0),               // 2x2 with v-wrap (rows 3,0)
    c: drawOne(5 * FRACUNIT, 0, tid, 12),              // 4x4 with u-wrap (cols 3,0,1,2)
    d: drawOne(FRACUNIT, 0, tid, 0),                   // step<F: vanilla passthrough
    e: drawOne(9 * FRACUNIT, 0, tid, 0),               // step>=8F: vanilla passthrough
    f: drawOne(3 * FRACUNIT, 1, -1, 0)                 // dc_texid<0: vanilla fallback
  };
  out.lutA = luts([2, 3, 6, 7]);
  out.lutB = luts([4, 1, 8, 5]);
  out.lutC = luts([4, 1, 2, 3, 8, 5, 6, 7, 12, 9, 10, 11, 16, 13, 14, 15]);
  out.lutD = luts([1]);
  out.lutF = luts([2]);
  texturewidth[tid] = sv.w; texturestride[tid] = sv.s; texturepix[tid] = sv.p;
  setTexScale(0);
  return JSON.stringify(out);
})()`));
function rgbAvg(cols) {                 // independent re-implementation of the drawer's rounding average
  let r = 0, g = 0, b = 0;
  for (const c of cols) { r += c & 0xff; g += (c >> 8) & 0xff; b += (c >> 16) & 0xff; }
  const sh = cols.length === 4 ? 2 : 4, half = cols.length >> 1;
  return (0xff000000 | (((b + half) >> sh & 0xff) << 16) | (((g + half) >> sh & 0xff) << 8) | ((r + half) >> sh & 0xff)) >>> 0;
}
ck(BX.a === rgbAvg(BX.lutA), 'MIP wall 2x2 box = hand-computed RGB average of 4 LUT taps');
ck(BX.b === rgbAvg(BX.lutB), 'MIP wall 2x2 box wraps v at texturestride (rows 3,0)');
ck(BX.c === rgbAvg(BX.lutC), 'MIP wall 4x4 box wraps u at texturewidth (cols 3,0,1,2)');
ck(BX.d === BX.lutD[0] && BX.e === BX.lutD[0] && BX.f === BX.lutF[0],
  'MIP passbands (step<F, step>=8F) + dc_texid=-1 === vanilla column (never skips)');

// Span box: synthetic 4096 gradient flat, hand-computed taps, &63 wraps,
// and the >=8F vanilla identity (grazing-horizon solid-band regression).
const SB = JSON.parse(S(`(function(){
  setTexScale(1); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  var src2 = new Uint8Array(4096);
  for (var y = 0; y < 64; y++) for (var x = 0; x < 64; x++) src2[y*64+x] = (x*7 + y*13) & 0xff;
  var cm = 16 << 8, out = { lut1: [], lut1w: [], lut16: [], v: {} };
  function drawSpan(xfrac, yfrac, xstep, ystep, fn) {
    ds_x1 = 10; ds_x2 = 11; ds_y = 20; ds_colormap = cm;
    ds_xfrac = xfrac; ds_yfrac = yfrac; ds_xstep = xstep; ds_ystep = ystep;
    ds_source = src2;
    fn();
    return viewbuffer[ylookup[20] + columnofs[10]] >>> 0;
  }
  out.v.l1 = drawSpan(10 << 16, 12 << 16, 3 * FRACUNIT, 3 * FRACUNIT, R_DrawSpanMip);
  out.lut1 = [src2[12*64+10], src2[12*64+11], src2[13*64+10], src2[13*64+11]]
    .map(function(i){ return PIX_LUT[cm + (i & 0xff)] >>> 0; });
  out.v.l1w = drawSpan(63 << 16, 63 << 16, 3 * FRACUNIT, 3 * FRACUNIT, R_DrawSpanMip);
  out.lut1w = [src2[63*64+63], src2[63*64+0], src2[0*64+63], src2[0*64+0]]
    .map(function(i){ return PIX_LUT[cm + (i & 0xff)] >>> 0; });
  out.v.l2 = drawSpan(10 << 16, 12 << 16, 5 * FRACUNIT, 5 * FRACUNIT, R_DrawSpanMip);
  var idx16 = [];
  for (var dy = 0; dy < 4; dy++) for (var dx = 0; dx < 4; dx++) idx16.push(src2[(12+dy)*64 + (10+dx)]);
  out.lut16 = idx16.map(function(i){ return PIX_LUT[cm + (i & 0xff)] >>> 0; });
  out.v.deep = drawSpan(10 << 16, 12 << 16, 9 * FRACUNIT, 9 * FRACUNIT, R_DrawSpanMip);
  out.v.deepVanilla = drawSpan(10 << 16, 12 << 16, 9 * FRACUNIT, 9 * FRACUNIT, R_DrawSpan);
  setTexScale(0);
  return JSON.stringify(out);
})()`));
ck(SB.v.l1 === rgbAvg(SB.lut1), 'MIP span 2x2 box = hand-computed RGB average of 4 flat taps');
ck(SB.v.l1w === rgbAvg(SB.lut1w), 'MIP span box wraps at 64 both axes (&63)');
ck(SB.v.l2 === rgbAvg(SB.lut16), 'MIP span 4x4 box = hand-computed RGB average of 16 flat taps');
ck(SB.v.deep === SB.v.deepVanilla, 'MIP span step>=8F === vanilla R_DrawSpan (grazing horizon: never solid bands)');

// --- 5c. SPAN SMOOTH drawer: hand-computed bilinear (unchanged semantics),
// cm = table 16 (NON-ZERO — see section 5 note)
const SP = JSON.parse(S(`(function(){
  setTexScale(2); R_SetViewSize(11,0); R_ExecuteSetViewSize();
  ds_x1 = 10; ds_x2 = 11; ds_y = 20; ds_colormap = 16 << 8;
  ds_xstep = 0; ds_ystep = 0;
  ds_xfrac = (10 << 16) | 0x4000; ds_yfrac = (12 << 16) | 0x8000;
  var src2 = new Uint8Array(4096);
  for (var y = 0; y < 64; y++) for (var x = 0; x < 64; x++) src2[y*64+x] = (x*7 + y*13) & 0xff;
  ds_source = src2;
  R_DrawSpanSmooth();
  var spSmooth = viewbuffer[ylookup[20] + columnofs[10]] >>> 0;
  var CM = 16 << 8;
  return JSON.stringify({ spSmooth: spSmooth,
    lut: [PIX_LUT[CM + src2[12*64+10]] >>> 0, PIX_LUT[CM + src2[12*64+11]] >>> 0,
          PIX_LUT[CM + src2[13*64+10]] >>> 0, PIX_LUT[CM + src2[13*64+11]] >>> 0] });
})()`));
ck(SP.spSmooth === blend(blend(SP.lut[0], SP.lut[1], 0x4000), blend(SP.lut[2], SP.lut[3], 0x4000), 0x8000),
  'SPAN SMOOTH = hand-computed bilinear of the 4 flat taps (fu=1/4, fv=1/2)');

// --- 6. purity: sim/save layers never see the mode (browser-local render state)
for (const f of ['src/game.js', 'src/p_saveg.js']) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  ck(!/TEX_SCALE_MODE|wallcolfunc|R_DrawColumn|setTexScale|texMips|texBuildMips|SpanSmooth|SpanMip|flatHalf|texLerp/.test(src),
    f + ' purity (no texture-mode references)');
}

console.log(fail ? '\nTEXSCALE-GATE: ' + fail + ' FAILURES' : '\nTEXSCALE-GATE all passed');
process.exit(fail ? 1 : 0);
