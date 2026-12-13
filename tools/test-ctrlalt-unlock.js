// test-ctrlalt-unlock.js — STATIC gate: Ctrl+Alt releases the pointer lock
// without opening the menu (release-as-Esc suppressed for this source only;
// the plain-Esc release-as-menu path stays intact).
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let fails = 0;
function ck(cond, name) { console.log((cond ? 'ok   - ' : 'FAIL - ') + name); if (!cond) fails++; }

const mainSrc = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

ck(/if \(e\.ctrlKey && e\.altKey && document\.pointerLockElement\) \{\s*\n\s*ctrlAltReleaseAt = performance\.now\(\);[\s\S]{0,500}?document\.exitPointerLock\(\);/.test(mainSrc),
  'Ctrl+Alt keydown listener exits pointer lock (with release timestamp)');
ck((mainSrc.match(/ctrlAltReleaseAt/g) || []).length >= 3,
  'release timestamp: declared + set + guarded');
ck(/if \(now - ctrlAltReleaseAt < 500\) return;/.test(mainSrc),
  'pointerlockchange suppresses release-as-Esc for the Ctrl+Alt source');
ck(/keyQueue\.push\(27\)/.test(mainSrc),
  'plain-release Esc path unchanged (keyQueue 27 still present)');
// listener must sit BEFORE the change handler it feeds, and both after relockCanvas
const lIdx = mainSrc.indexOf('ctrlAltReleaseAt = -1e9');
const cIdx = mainSrc.indexOf("addEventListener('pointerlockchange'");
const gIdx = mainSrc.indexOf('if (now - ctrlAltReleaseAt < 500)');
ck(lIdx > 0 && cIdx > lIdx && gIdx > cIdx, 'source order: listener -> change handler -> suppression guard');

console.log(fails ? `\nCTRLALT-UNLOCK: ${fails} FAILURES` : '\nCTRLALT-UNLOCK all passed');
process.exit(fails ? 1 : 0);
