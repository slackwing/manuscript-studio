// One transport (CLAUDE.md principle 4): every API call in web/ goes
// through WriteSysHttp (auth.js). Seven ways to call the server once lived
// side by side, and the call sites that had to check response.ok themselves
// often didn't. No browser: a source scan.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'web');
// auth.js IS the transport; session-guard.js wraps fetch and logs in from
// its own modal; login.html has no session to send.
// release-notes.html is public and has no session: it reads one static
// file (release-notes/stats.json), no API.
const allowed = new Set(['js/auth.js', 'js/session-guard.js', 'login.html', 'release-notes.html']);
const offenders = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const rel = path.relative(root, p);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); continue; }
    if (!/\.(m?js|html)$/.test(e.name) || allowed.has(rel)) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      if (/(^|[^\w.$])(fetch|fetchJSON|authenticatedFetch)\s*\(|window\.fetch\s*\(/.test(line) && !/^\s*(\/\/|\*)/.test(line)) {
        offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      }
    });
  }
};
walk(root);
if (offenders.length) {
  console.log('❌ API calls outside WriteSysHttp (web/js/auth.js):');
  offenders.forEach((o) => console.log('   ' + o));
  process.exit(1);
}
console.log('✅ every API call goes through WriteSysHttp');
console.log('\n✅ Test passed');
