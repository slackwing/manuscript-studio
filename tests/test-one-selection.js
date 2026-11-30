// The book's click-selected sentence has one writer (reader review F9):
// WriteSysRenderer.select / clearSelection set the id and the grey
// together. Nine writers in six files had let them drift (the re-click
// guard in renderer.js still checks both). A new assignment to
// currentSelectedSentenceId outside select() fails here.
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
const bad = [];
for (const f of files) {
  fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    if (!/currentSelectedSentenceId\s*=[^=]/.test(line)) return;
    if (path.relative(web, f) === path.join('js', 'renderer.js') && /this\.currentSelectedSentenceId = sentenceId \|\| null;/.test(line)) return; // select() itself
    if (/^\s*(\/\/|\*)/.test(line)) return;
    bad.push(`${path.relative(web, f)}:${i + 1}`);
  });
}
console.log(bad.length ? `❌ the selection written outside WriteSysRenderer.select: ${bad.join(', ')}` : `✅ one writer of the selection (${files.length} files scanned)`);
console.log(bad.length ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(bad.length ? 1 : 0);
