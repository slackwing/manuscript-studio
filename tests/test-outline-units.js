// The outline (web/js/outline.js buildOutline), in Node: how the margin's
// Part → Chapter → anchor tree is built from the book as you see it — the
// real command grammar (command.js) and canonical form (canonicalize.js),
// no browser.
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const web = path.join(__dirname, '..', 'web', 'js');
const cmd = require(path.join(web, 'command.js'));

const ctx = { window: { WriteSysCanonicalize: require(path.join(web, 'canonicalize.js')) }, console };
ctx.window.window = ctx.window;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(web, 'outline.js'), 'utf-8'), ctx, { filename: 'outline.js' });
const O = ctx.window.WriteSysOutline;

let failed = false;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) failed = true;
};
// A book: sentence texts in order, ids s0, s1, …; sug = suggestions by id.
const build = (texts, sug) => JSON.parse(JSON.stringify(O.buildOutline(texts.map((text, i) => ({ id: 's' + i, text })), sug || {}, cmd)));
const tree = (o) => ({
  title: o.title && o.title.name,
  parts: o.parts.map((p) => ({ [p.label]: { chapters: p.chapters.map((c) => ({ [c.label]: c.anchors.map((a) => a.description) })), anchors: p.anchors.map((a) => a.description) } })),
  chapters: o.top_chapters.map((c) => ({ [c.label]: c.anchors.map((a) => a.description) })),
  anchors: o.top_anchors.map((a) => a.description),
});

check('title, parts and their chapters nest; a chapter before any part is top-level',
  tree(build(['&title{The Book}', '&chapter{Prologue}', 'Some prose.', '&part{One}', '&chapter{A}', 'Prose.', '&chapter{B}', '&part{Two}', '&chapter{C}'])),
  { title: 'The Book', parts: [{ One: { chapters: [{ A: [] }, { B: [] }], anchors: [] } }, { Two: { chapters: [{ C: [] }], anchors: [] } }], chapters: [{ Prologue: [] }], anchors: [] });

check('an anchor files under the chapter it sits in, once prose follows it',
  tree(build(['&chapter{One}', 'Prose.', '&anchor{Here}', 'More prose.', '&chapter{Two}'])).chapters,
  [{ One: ['Here'] }, { Two: [] }]);

check('an anchor right before a heading belongs to THAT heading (2026-11-28)',
  tree(build(['&chapter{One}', 'Prose.', '&anchor{The cobalt night}', '&chapter{Two}', 'Prose.'])).chapters,
  [{ One: [] }, { Two: ['The cobalt night'] }]);

check('nothing after an anchor: it stays where it was',
  tree(build(['&chapter{One}', 'Prose.', '&anchor{Last}'])).chapters, [{ One: ['Last'] }]);

check('an inline anchor with a label lists — no slug needed',
  tree(build(['&chapter{One}', 'Before. &anchor{Inline label} After.'])).chapters, [{ One: ['Inline label'] }]);

check('no label, no entry (anchors and placeholders alike)',
  tree(build(['&chapter{One}', '&anchor#quiet{}', 'Prose.', '&placeholder{paragraphs}'])).chapters, [{ One: [] }]);

check('a placeholder lists by its label; a mis-syntaxed one stays out',
  tree(build(['&chapter{One}', '&placeholder{paragraphs}{l}{The chase}', '&placeholder{paragraphs}{l}{x}{a fourth arg}', 'Prose.'])).chapters,
  [{ One: ['The chase'] }]);

check('&end closes a region; it never reaches the outline',
  tree(build(['&anchor#kegparty{The keg party}', '&end#kegparty'])).anchors, ['The keg party']);

check('anchors before any heading are top-level',
  tree(build(['&anchor{Opening}', 'Prose.'])).anchors, ['Opening']);

const two = build(['&chapter{III}{The airport}\n\n&chapter{V}']);
check('one sentence carrying two headings: each row knows which heading it is',
  two.top_chapters.map((c) => [c.label, c.description, c.sentence_id, c.head]), [['III', 'The airport', 's0', 0], ['V', '', 's0', 1]]);

check('the outline is of the book as you see it: a suggestion replaces its sentence',
  tree(build(['&chapter{Old}', 'Prose.'], { s0: '&chapter{New}' })).chapters, [{ New: [] }]);

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
