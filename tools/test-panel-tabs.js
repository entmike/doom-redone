// test-panel-tabs.js — STATIC gate: PANEL splits into CHEATS/CONTROLS tabs;
// freelook + mousewalk (+ new control-to-fire) live in CONTROLS; the new
// CONTROL TO FIRE checkbox defaults OFF and gates only the Ctrl half of
// BT_ATTACK (Space/mouse firing unconditional; release-as-Esc untouched).
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let fails = 0;
function ck(cond, name) { console.log((cond ? 'ok   - ' : 'FAIL - ') + name); if (!cond) fails++; }

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

// structure
ck(/<div class="cap">PANEL<\/div>/.test(html) && /id="tab-cheats"/.test(html) && /id="tab-controls"/.test(html),
  'PANEL caption + CHEATS/CONTROLS tab bar present');
ck(/class="tabbtn active" id="tab-cheats"/.test(html) && /id="pane-controls" style="display:none"/.test(html),
  'defaults: CHEATS tab active, CONTROLS pane hidden');
const iControls = html.indexOf('id="pane-controls"'), iFree = html.indexOf('id="ch-freelook"'),
      iMouse = html.indexOf('id="ch-tradmousey"'), iCtrl = html.indexOf('id="ch-ctrlfire"'),
      iGod = html.indexOf('id="ch-god"'), iWarp = html.indexOf('id="ch-warp"');
ck(iControls > 0 && iControls < iFree && iFree < iMouse && iMouse < iCtrl,
  'CONTROLS pane contains freelook -> mousewalk -> control-to-fire, in order');
ck(iGod > 0 && iGod < iControls && iWarp > 0 && iWarp < iControls,
  'cheat buttons + tools (GO) stay in the CHEATS pane');
ck(/<input type="checkbox" id="ch-ctrlfire">/.test(html) && !/id="ch-ctrlfire"[^>]*checked/.test(html),
  'CONTROL TO FIRE checkbox exists and defaults UNCHECKED');
ck(/#cheatpanel \.tabbtn \{/.test(html) && /#cheatpanel \.tabbtn\.active/.test(html),
  'tab CSS present (base look inherited from panel buttons)');

// main.js wiring + gate
ck(/let ctrlFireEnabled = false;/.test(main), 'ctrlFireEnabled flag declared false');
ck(/cfBox\.checked = ctrlFireEnabled;/.test(main) && /cfBox\.onchange = \(\) => \{ ctrlFireEnabled = cfBox\.checked; \};/.test(main),
  'checkbox wiring (checked sync + onchange)');
ck(/window\.getCtrlFireEnabled = \(\) => ctrlFireEnabled;/.test(main), 'probe seam exposed');
ck(/tabC\.onclick = \(\) => showTab\(false\);/.test(main) && /tabK\.onclick = \(\) => showTab\(true\);/.test(main),
  'tab click wiring');
ck(/\(ctrlFireEnabled && \(keys\['ControlLeft'\] \|\| keys\['ControlRight'\]\)\) \|\| keys\['Space'\] \|\| keys\['__mouse0'\]\) b \|= 1;/.test(main),
  'BT_ATTACK gate: Ctrl half conditional, Space/mouse unconditional');
ck(/keyQueue\.push\(27\)/.test(main) && /if \(now - ctrlAltReleaseAt < 500\) return;/.test(main),
  'release-as-Esc + Ctrl+Alt suppression guards intact');
ck(/keys\['ControlLeft'\] = keys\['ControlRight'\] = false;[\s\S]{0,120}strafeOn = false;/.test(main),
  'Ctrl+Alt release clears modifier key state (no stuck strafe/attack)');

console.log(fails ? `\nPANEL-TABS: ${fails} FAILURES` : '\nPANEL-TABS all passed');
process.exit(fails ? 1 : 0);
