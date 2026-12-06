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

// ---- the Zones tab: the same outline, zones for leaves ----
const zbuild = (texts, sug) => JSON.parse(JSON.stringify(O.buildOutline(texts.map((text, i) => ({ id: 's' + i, text })), sug || {}, cmd, 'zone')));
const ztree = (o) => ({
  parts: o.parts.map((p) => ({ [p.label]: { chapters: p.chapters.map((c) => ({ [c.label]: c.anchors.map((a) => a.description) })), zones: p.anchors.map((a) => a.description) } })),
  chapters: o.top_chapters.map((c) => ({ [c.label]: c.anchors.map((a) => a.description) })),
  zones: o.top_anchors.map((a) => a.description),
});

check('zones number in reading order and file under their chapters; anchors stay out',
  ztree(zbuild(['&chapter{One}', 'Prose.', '&zone{2,2,1}', 'Prose.', '&anchor{Here}', 'Prose.', '&zone{1,1,0}{notes}', 'Prose.', '&chapter{Two}', '\n\n&zone{3,3,1}', 'Prose.'])).chapters,
  [{ One: ['Zone 1', 'Zone 2'] }, { Two: ['Zone 3'] }]);

check('a zone right before a heading belongs to THAT heading, as its glyph does',
  ztree(zbuild(['&chapter{One}', 'Prose.', '&zone{2,2,1}', '&chapter{Two}', 'Prose.'])).chapters,
  [{ One: [] }, { Two: ['Zone 1'] }]);

check('an inline zone (mid-paragraph) lists like its own-line twin',
  ztree(zbuild(['&chapter{One}', 'Before. &zone{3,3,1} After.'])).chapters, [{ One: ['Zone 1'] }]);

check('parts, top-level chapters and zones before any heading',
  ztree(zbuild(['&zone{1}', 'Prose.', '&chapter{Prologue}', '&part{One}', '&zone{2}', 'Prose.', '&chapter{A}', '&zone{3}', 'Prose.'])),
  { parts: [{ One: { chapters: [{ A: ['Zone 3'] }], zones: ['Zone 2'] } }], chapters: [{ Prologue: [] }], zones: ['Zone 1'] });

check('a zone row carries its number, its scores and its sentence',
  zbuild(['&chapter{One}', '&zone{2,3,1}{the rhythm}', 'Prose.']).top_chapters[0].anchors,
  [{ description: 'Zone 1', zone: 1, args: ['2,3,1', 'the rhythm'], sentence_id: 's1' }]);

check('a suggested zone counts; a suggested removal drops it',
  ztree(zbuild(['&chapter{One}', 'Prose.', '&zone{1}', 'Prose.'], { s1: 'Prose. &zone{2} More.', s2: '' })).chapters, [{ One: ['Zone 1'] }]);

check('a zone alone on its line is not prose: an anchor before it still crosses the heading',
  tree(build(['&chapter{One}', 'Prose.', '&anchor{Night}', '&zone{2,2,1}', '&chapter{Two}', 'Prose.'])).chapters,
  [{ One: [] }, { Two: ['Night'] }]);

// ---- a zone row's colour: its tier's ink, the glyph's (quality.js) ----
ctx.escapeHTML = require(path.join(web, 'text-markers.js')).escapeHTML;
ctx.window.WriteSysQuality = require(path.join(web, 'quality.js'));
const zrow = (args) => { const items = []; O.pushAnchor(items, { description: 'Zone 1', zone: 1, args, sentence_id: 's1' }); return items[0]; };
check('a scored zone row wears its tier\'s ink',
  [['2,2,1'], ['1,1,1'], ['0']].map((a) => (zrow(a).match(/class="outline-item outline-zone zone-inked"[^>]* style="--zone-ink:([^"]+)"/) || [])[1]),
  ['rgb(40,150,60)', 'rgb(205,165,30)', 'rgb(180,45,42)']);
check('an unscored zone row stays grey', /zone-inked|--zone-ink/.test(zrow(['x'])), false);

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
