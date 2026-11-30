// One HTML escaper (principle 1): escapeHTML in web/js/text-markers.js.
// Nine files had their own copy, seven of them weaker (no '). A new copy —
// any `.replace(/&/g, …)` or an '&' → '&amp;' table — fails here.
const fs = require('fs');
const path = require('path');

const web = path.join(__dirname, '..', 'web');
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); }
    else if (/\.(m?js|html)$/.test(e.name)) files.push(p);
  }
})(web);
const copies = [];
for (const f of files) {
  const rel = path.relative(web, f);
  if (rel === path.join('js', 'text-markers.js')) continue;
  const src = fs.readFileSync(f, 'utf8');
  if (/\.replace\(\/&\/g\s*,\s*'&amp;'\)/.test(src) || /'&'\s*:\s*'&amp;'/.test(src)) copies.push(rel);
}
console.log(copies.length ? `❌ an HTML escaper outside text-markers.js: ${copies.join(', ')}` : `✅ one HTML escaper (${files.length} files scanned)`);
console.log(copies.length ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(copies.length ? 1 : 0);
