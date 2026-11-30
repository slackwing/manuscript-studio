// Principle 12: tests never sleep on a timer — they wait for the response
// or the DOM state they mean (waitForResponse, waitForSelector,
// waitForFunction with polling: 100). 307 fixed page.waitForTimeout calls
// (157 s serial) predate the rule; this ratchet keeps the number falling:
// a file's count may only go down, and a new file has none.
//   node tests/test-no-new-sleeps.js           check
//   node tests/test-no-new-sleeps.js --update  lower the baseline after
//                                              converting a file
const fs = require('fs');
const path = require('path');

const dir = __dirname;
const baselinePath = path.join(dir, 'fixtures', 'sleep-baseline.json');
const count = (f) => (fs.readFileSync(path.join(dir, f), 'utf8').match(/\.waitForTimeout\(/g) || []).length;
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== path.basename(__filename));
const now = Object.fromEntries(files.map((f) => [f, count(f)]).filter(([, n]) => n > 0));
const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).files;

if (process.argv.includes('--update')) {
  const lowered = Object.fromEntries(Object.entries(now).map(([f, n]) => [f, Math.min(n, base[f] ?? 0)]).filter(([, n]) => n > 0));
  fs.writeFileSync(baselinePath, JSON.stringify({ _about: JSON.parse(fs.readFileSync(baselinePath, 'utf8'))._about, files: lowered }, null, 1) + '\n');
  console.log(`baseline: ${Object.values(lowered).reduce((a, b) => a + b, 0)} sleeps in ${Object.keys(lowered).length} files`);
  process.exit(0);
}

let failed = false;
for (const [f, n] of Object.entries(now)) {
  const was = base[f] ?? 0;
  if (n > was) { failed = true; console.log(`❌ ${f}: ${n} page.waitForTimeout (baseline ${was}) — wait for the response or the DOM state instead`); }
}
const total = Object.values(now).reduce((a, b) => a + b, 0);
const baseTotal = Object.values(base).reduce((a, b) => a + b, 0);
const lower = Object.entries(base).filter(([f, n]) => (now[f] ?? 0) < n).map(([f]) => f);
if (lower.length) console.log(`ℹ️  fewer sleeps than the baseline in ${lower.length} file(s) — run with --update to lock it in`);
console.log(`${failed ? '❌' : '✅'} ${total} fixed sleeps (baseline ${baseTotal})`);
console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
