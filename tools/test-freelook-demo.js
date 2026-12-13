// test-freelook-demo.js — STATIC gate: freelook must not leak into demo playback.
// Demo playback renders the VANILLA view (bit-exact demo faithfulness), so:
//   1. both freelook input paths (mouse nudges, PageUp/PageDown impulses) are
//      gated by !G.demoplayback;
//   2. loadMap clears viewpitchTarget along with viewpitch — a stale eased
//      target would glide the old tilt back into the fresh level within
//      seconds (R_UpdatePitch), leaking freelook into demos/warps;
//   3. the gate references the real seams (R_NudgeViewPitch/R_SetViewPitch)
//      and the demo flag is still wired to the demoReader sync.
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let fails = 0;
function ck(cond, name) { console.log((cond ? 'ok   - ' : 'FAIL - ') + name); if (!cond) fails++; }

const mainSrc = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const engSrc = fs.readFileSync(path.join(root, 'src/engine.js'), 'utf8');

const gates = mainSrc.match(/freelookEnabled && !G\.demoplayback/g) || [];
ck(gates.length === 2, `mouse + keyboard freelook handlers gated by !G.demoplayback (found ${gates.length})`);

ck(/viewpitch = 0;\s*\n\s*viewpitchTarget = 0;/.test(engSrc),
  'loadMap clears viewpitchTarget too (no glide-back of a stale tilt)');

ck(/function R_NudgeViewPitch/.test(engSrc) && /function R_SetViewPitch/.test(engSrc),
  'pitch seams present (gates reference real functions)');

ck(/G\.demoplayback = !!reader;/.test(mainSrc),
  'demo flag wired to the demoReader seam (single source of truth)');

console.log(fails ? `\nFREELook-DEMO: ${fails} FAILURES` : '\nFREELook-DEMO all passed');
process.exit(fails ? 1 : 0);
