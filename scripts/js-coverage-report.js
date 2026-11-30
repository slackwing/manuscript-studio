#!/usr/bin/env node
// Merge the V8 coverage files written by tests/pw-shared.js
// (MS_JS_COVERAGE_DIR) into a per-file function-coverage report.
//
//   node scripts/js-coverage-report.js <coverage-dir> [--uncovered] [--json out.json]
//
// A function counts as covered when any test executed it. Byte coverage is
// the share of source bytes whose innermost V8 range ran. Files under web/
// that no test ever loaded are listed at 0%.
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir) { console.error('usage: js-coverage-report.js <coverage-dir> [--uncovered] [--json out.json]'); process.exit(2); }
const showUncovered = process.argv.includes('--uncovered');
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;
const WEB = path.join(__dirname, '..', 'web');

// url → web-relative path ("js/renderer.js"); strips origin, base path, ?v=.
const relOf = (url) => {
  const p = new URL(url).pathname;
  for (const root of ['js/', 'notes/', 'scratchpad/']) {
    const i = p.indexOf('/' + root);
    if (i >= 0) return p.slice(i + 1);
  }
  return null;
};

// file → Map(key "name@start-end" → {name, start, end, count}), and byte counts.
const files = new Map();
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
  let entries;
  try { entries = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { continue; }
  for (const e of entries) {
    const rel = relOf(e.url);
    if (!rel) continue;
    let rec = files.get(rel);
    if (!rec) { rec = { fns: new Map(), ranges: [] }; files.set(rel, rec); }
    for (const fn of e.functions) {
      const r0 = fn.ranges[0];
      const key = `${fn.functionName}@${r0.startOffset}-${r0.endOffset}`;
      const prev = rec.fns.get(key);
      const count = (prev ? prev.count : 0) + r0.count;
      rec.fns.set(key, { name: fn.functionName || '(anonymous)', start: r0.startOffset, end: r0.endOffset, count });
      for (const r of fn.ranges) rec.ranges.push(r);
    }
  }
}

const lineOf = (src, offset) => src.slice(0, offset).split('\n').length;
const rows = [];
const walk = (d, out = []) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) { if (n !== 'vendor') walk(p, out); } else if (/\.m?js$/.test(n)) out.push(p); } return out; };
const all = ['js', 'notes', 'scratchpad'].flatMap((r) => walk(path.join(WEB, r))).map((p) => path.relative(WEB, p)).filter((r) => !/prosemirror|\.bundle\.|\.min\./.test(r));

for (const rel of all.sort()) {
  const src = fs.readFileSync(path.join(WEB, rel), 'utf8');
  const rec = files.get(rel);
  if (!rec) { rows.push({ file: rel, loaded: false, fns: 0, covered: 0, bytesPct: 0, uncovered: [] }); continue; }
  // The top-level script "function" spans the whole file — not a real function.
  const fns = [...rec.fns.values()].filter((f) => !(f.start === 0 && f.end >= src.length - 1));
  const covered = fns.filter((f) => f.count > 0);
  // Byte coverage: a byte is covered if the SMALLEST range containing it ran
  // in any test (ranges from different tests are merged by max count).
  const merged = new Map();
  for (const r of rec.ranges) { const k = `${r.startOffset}-${r.endOffset}`; merged.set(k, Math.max(merged.get(k) || 0, r.count)); }
  const ranges = [...merged.entries()].map(([k, c]) => { const [s, e] = k.split('-').map(Number); return { s, e, c }; }).sort((a, b) => (b.e - b.s) - (a.e - a.s));
  const hit = new Uint8Array(src.length);
  for (const r of ranges) hit.fill(r.c > 0 ? 1 : 0, r.s, Math.min(r.e, src.length));
  let bytes = 0; for (let i = 0; i < hit.length; i++) bytes += hit[i];
  rows.push({
    file: rel, loaded: true, fns: fns.length, covered: covered.length,
    bytesPct: src.length ? Math.round((bytes / src.length) * 100) : 0,
    uncovered: fns.filter((f) => f.count === 0).map((f) => `${f.name}:${lineOf(src, f.start)}`),
  });
}

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
console.log('file'.padEnd(42), 'functions'.padStart(12), 'fn%'.padStart(5), 'byte%'.padStart(6));
for (const r of rows) {
  console.log(r.file.padEnd(42), (r.loaded ? `${r.covered}/${r.fns}` : 'NOT LOADED').padStart(12), String(r.loaded ? pct(r.covered, r.fns) : 0).padStart(5), String(r.bytesPct).padStart(6));
  if (showUncovered && r.uncovered.length) console.log('    uncovered: ' + r.uncovered.join(', '));
}
const tf = rows.reduce((a, r) => a + r.fns, 0), tc = rows.reduce((a, r) => a + r.covered, 0);
console.log('-'.repeat(68));
console.log('TOTAL'.padEnd(42), `${tc}/${tf}`.padStart(12), String(pct(tc, tf)).padStart(5));
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(rows, null, 1));
