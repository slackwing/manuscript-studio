// One way to reach the shell (shell review F15): a page asks WriteSysShell
// (web/js/shell.js), never window.top / window.parent itself — fourteen
// hand-rolled reach-throughs in nine files each had their own try/catch and
// fallback, and one hand-built the shell's tab keys. No browser: a scan.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'web');
const allowed = new Set(['js/shell.js']);
const offenders = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(root, p);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); continue; }
    if (!/\.(m?js|html)$/.test(e.name) || allowed.has(rel)) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // a comment may name it
      if (/\bwindow\.(top|parent)\b|\btop\.WriteSys|\bparent\.WriteSys/.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
};
walk(root);
if (offenders.length) {
  console.log('❌ reaching the shell outside WriteSysShell (web/js/shell.js):');
  offenders.forEach((o) => console.log('   ' + o));
  process.exit(1);
}
console.log('✅ every page reaches the shell through WriteSysShell');
console.log('\n✅ Test passed');
