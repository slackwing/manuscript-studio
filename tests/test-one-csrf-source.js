// One CSRF token getter (CLAUDE.md principle 1): only auth.js reads the
// stored token. Nine hand-rolled getters once disagreed on which store
// wins — one of them reversed — and every settings write 403'd after a
// re-login. No browser: a source scan.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'web');
const allowed = new Set(['js/auth.js']);
const offenders = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(root, p);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); continue; }
    if (!/\.(m?js|html)$/.test(e.name) || allowed.has(rel)) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      if (/getItem\(\s*['"]csrf_token['"]\s*\)/.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
};
walk(root);
if (offenders.length) {
  console.log('❌ the stored CSRF token is read outside auth.js getCSRFToken():');
  offenders.forEach((o) => console.log('   ' + o));
  process.exit(1);
}
console.log('✅ only auth.js reads the stored CSRF token');
console.log('\n✅ Test passed');
