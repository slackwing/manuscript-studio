// Copy from a selection (web/js/copy-selection.js) in Node: the text the
// book reads with every suggestion applied, joined the way the push joins
// it. The real command, canonicalize and suggestion modules load into a vm;
// only the renderer is stubbed (its sentence map and the markers toggle).
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const web = path.join(__dirname, '..', 'web', 'js');
const ctx = { console, setTimeout, clearTimeout, CSS: { escape: (s) => s } };
ctx.window = ctx;
vm.createContext(ctx);
for (const f of ['text-markers.js', 'command.js', 'canonicalize.js', 'suggestions.js', 'copy-selection.js']) {
  vm.runInContext(fs.readFileSync(path.join(web, f), 'utf8'), ctx, { filename: f });
}
const C = ctx.WriteSysCopySelection;
const S = ctx.WriteSysSuggestions;

let failed = false;
const check = (name, got, want) => {
  const ok = got === want;
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) failed = true;
};
// A book: id → committed text; sug: id → the winning suggestion.
function book(texts, sug = {}, { markers = true } = {}) {
  ctx.WriteSysRenderer = { sentenceMap: texts, hiddenLayers: { markers: !markers } };
  S.viewer = 'me';
  S.rows = Object.entries(sug).map(([sentence_id, text]) => ({ sentence_id, user_id: 'me', text, review_status: null, stale: false }));
  S.rebuildMaps();
  return Object.keys(texts);
}

let ids = book({ a: 'One.', b: 'Two.', c: '\n\tA new paragraph.', d: '\n\nA new section.' });
check('sentences join with one space; breaks keep the manuscript\'s own', C.textFor(ids), 'One. Two.\n\tA new paragraph.\n\nA new section.');

ids = book({ a: 'He said—', b: 'and left.', c: 'Wait', d: '—no.' });
check('no space at an em-dash glue, either way', C.textFor(ids), 'He said—and left. Wait—no.');

ids = book({ a: 'The cat sat.', b: 'It purred.' }, { a: 'The dog sat down.' });
check('a suggestion is copied as the book shows it', C.textFor(ids), 'The dog sat down. It purred.');

ids = book({ a: 'Keep this.', b: '\n\tDrop this.', c: 'And this.' }, { b: '' });
check('a deleted paragraph opener is copied as gone; its paragraph stays (2026-12-04)', C.textFor(ids), 'Keep this.\n\tAnd this.');
ids = book({ a: 'Keep this.', b: 'Drop this.', c: 'And this.' }, { b: '' });
check('a mid-paragraph deletion is copied as gone, one space left', C.textFor(ids), 'Keep this. And this.');
ids = book({ a: 'Keep this.', b: '\n\tDrop this.', c: 'And this.', d: '\n\tNext.' }, { b: '', c: '' });
check('a wholly deleted paragraph is copied as gone', C.textFor(ids), 'Keep this.\n\tNext.');

ids = book({ a: 'It was &marker#x tonight.', b: 'A word &marker#y.' }, {}, { markers: false });
check('markers hidden: dropped, the space closed up', C.textFor(ids), 'It was tonight. A word.');
ids = book({ a: 'It was &marker#x tonight.' }, {}, { markers: true });
check('markers shown: kept', C.textFor(ids), 'It was &marker#x tonight.');

ids = book({ a: 'Too   many    spaces  here.' });
check('runs of spaces collapse', C.textFor(ids), 'Too many spaces here.');
check('a multi-paragraph suggestion keeps each line\'s leading tab', C.tidy('First  line.\n\tSecond   line. '), 'First line.\n\tSecond line.');

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
