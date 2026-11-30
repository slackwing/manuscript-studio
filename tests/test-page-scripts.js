// Page scripts run in ONE order: deferred (CLAUDE.md principle 15). On a page
// that loads scripts, every <script src> is `defer` or a module and every
// inline script is a module — deferred scripts and modules run together in
// document order once the page is parsed, so a file can become an ES module
// where it stands without reordering against its neighbours. The one
// exception is `data-early`: what must happen while the page is parsed —
// PagedConfig (read by the Paged.js polyfill as it loads), shell.js and
// chrome.js (the top bar and the cloth colour, painted before anything else
// so nothing flashes). Early scripts come BEFORE every deferred one, so the
// order they run in is the order they are written in. Start-up code
// waits for DOMContentLoaded (`readyState !== 'complete'`), which fires
// after every deferred script. No browser: a source scan.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'web');
const offenders = [];
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html'));
for (const page of pages) {
  const html = fs.readFileSync(path.join(root, page), 'utf8');
  const tags = [...html.matchAll(/<script\b([^>]*)>/g)];
  if (!tags.some((m) => /\ssrc=/.test(m[1]))) continue; // a standalone page (login)
  let deferredSeen = false;
  for (const m of tags) {
    const attrs = m[1];
    const line = html.slice(0, m.index).split('\n').length;
    const isModule = /\stype="module"/.test(attrs);
    if (/\sdata-early\b/.test(attrs)) {
      if (deferredSeen) offenders.push(`${page}:${line}: data-early <script${attrs}> after a deferred one — move it up`);
      continue;
    }
    deferredSeen = true;
    if (/\ssrc=/.test(attrs)) {
      if (!isModule && !/\sdefer\b/.test(attrs)) offenders.push(`${page}:${line}: <script${attrs}> — add defer`);
    } else if (!isModule) {
      offenders.push(`${page}:${line}: inline <script${attrs}> — make it type="module" (or data-early)`);
    }
  }
}
// Start-up code must not run on `readyState === 'loading'` alone: a
// deferred script sees 'interactive' and would run before its neighbours.
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); continue; }
    if (!/\.m?js$/.test(e.name)) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => {
      if (/readyState\s*===\s*'loading'/.test(l)) offenders.push(`${path.relative(root, p)}:${i + 1}: readyState === 'loading' — use !== 'complete'`);
    });
  }
};
walk(root);
if (offenders.length) {
  console.log('❌ page scripts outside the deferred order:');
  offenders.forEach((o) => console.log('   ' + o));
  process.exit(1);
}
console.log(`✅ ${pages.length} pages: every script deferred or a module; start-up waits for DOMContentLoaded`);
console.log('\n✅ Test passed');
