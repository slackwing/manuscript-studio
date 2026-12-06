// Zones (web/js/quality.js) in Node: the &zone parse, tiers, the band's
// edge, the seams between zones, the wavy path, and what the fragment
// renderer makes of a zone (margin glyph like an anchor, gated by
// see-attention). The page-level behaviour is tests/test-quality.js.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const web = path.join(__dirname, '..', 'web');
const document = { querySelectorAll: () => [], readyState: 'complete', addEventListener() {} };
const ctx = { window: {}, document, console };
ctx.window.window = ctx.window;
vm.createContext(ctx);
for (const f of ['js/text-markers.js', 'js/icons.js', 'js/command.js', 'js/canonicalize.js',
  'js/placeholder.js', 'js/marker-symbols.js', 'js/vendor/diff-match-patch.js',
  'js/suggestion-diff.js', 'js/attention.js', 'js/quality.js', 'js/render-html.js']) {
  vm.runInContext(fs.readFileSync(path.join(web, f), 'utf-8'), ctx, { filename: f });
}
const W = ctx.window;
const Q = W.WriteSysQuality;
const H = W.WriteSysRenderHTML;

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail !== '' ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- spec ----
const sp = (...args) => {
  const r = Q.spec(args);
  return { scores: [...r.scores], total: r.total, notes: r.notes, valid: r.valid };
};
check('three scores and their total', eq(sp('2,3,1'), { scores: [2, 3, 1], total: 6, notes: '', valid: true }));
check('spaces around the numbers are fine', eq(sp(' 2 , 3 ,1 ').scores, [2, 3, 1]));
check('the second group is notes', eq(sp('1,1,0', ' the rhythm ').notes, 'the rhythm'));
check('one score is a zone too', eq(sp('5'), { scores: [5], total: 5, notes: '', valid: true }));
check('empty scores are unscored', sp('').valid === false);
check('a word among the scores is unscored', sp('2,x,1').valid === false);
check('a fraction is unscored', sp('2.5,1').valid === false);
check('a negative is unscored', sp('-1,2').valid === false);
check('three groups are unscored', sp('1,1,1', 'notes', 'more').valid === false);

// ---- tiers ----
const tiers = [0, 1, 2, 3, 4, 5, 6, 7].map((t) => Q.tierFor(t).name);
check('tiers: 0–1 red, 2 orange, 3–4 yellow, 5–7 green',
  eq(tiers, ['red', 'red', 'orange', 'yellow', 'yellow', 'green', 'green', 'green']), tiers.join(','));
const A = W.WriteSysAttention;
check('green and red are Attention\'s own fills',
  Q.band(Q.tierFor(5)) === A.FILLS.positive && Q.band(Q.tierFor(0)) === A.FILLS.negative,
  `${Q.band(Q.tierFor(5))} / ${Q.band(Q.tierFor(0))} vs ${JSON.stringify(A.FILLS)}`);
check('the steps between share Attention\'s translucency', [2, 3, 4].every((t) => Q.tierFor(t).alpha === 0.24));
check('a glyph\'s ink is its band\'s hue, solid', Q.ink(Q.tierFor(5)) === 'rgb(40,150,60)');

// ---- the edge ----
// A 528px sheet with 48px margins: 0 → middle of the right margin (504),
// 5 → middle of the left margin (24), linear, 6 and 7 off the sheet.
const xs = [0, 1, 2, 3, 4, 5, 6, 7].map((t) => Q.edgeX(t, 528, 48, 48));
check('0 reaches the middle of the right margin', xs[0] === 504, xs[0]);
check('5 reaches the middle of the left margin', xs[5] === 24, xs[5]);
check('linear in between', xs.slice(1, 5).every((x, i) => Math.abs(x - (504 - 96 * (i + 1))) < 1e-9), xs.join(','));
check('6 and 7 run off the sheet', xs[6] === -72 && xs[7] === -168, `${xs[6]},${xs[7]}`);
check('unequal margins use their own middles',
  Q.edgeX(0, 600, 80, 40) === 580 && Q.edgeX(5, 600, 80, 40) === 40);

// ---- title ----
check('title: zone number, the sum, notes below',
  Q.title(Q.spec(['2,3,1', 'liked it']), 3) === 'Zone 3 · 2 + 3 + 1 = 6\nliked it', Q.title(Q.spec(['2,3,1', 'liked it']), 3));
check('title before numbering', Q.title(Q.spec(['4'])) === 'Zone · 4');
check('title of an unscored zone', Q.title(Q.spec(['x']), 2) === 'Zone 2 · unscored');

// ---- seams ----
const zone = (closedBy, boxes) => ({ closedBy, boxes: new Map(boxes) });
const pick = (list) => list.map(({ zi, top, bottom, toEdge, fromEdge }) => ({ zi, top, bottom, toEdge, fromEdge }));
let b = Q.bands([zone('zone', [[0, { top: 100, bottom: 300 }]]), zone('end', [[0, { top: 320, bottom: 500 }]])]);
check('a zone meets the one it opened before at the middle of their gap',
  eq(pick(b.get(0)), [{ zi: 0, top: 100, bottom: 310, toEdge: false, fromEdge: false }, { zi: 1, top: 310, bottom: 500, toEdge: false, fromEdge: false }]),
  JSON.stringify(b.get(0)));
b = Q.bands([zone('zone', [[0, { top: 100, bottom: 330 }]]), zone('end', [[0, { top: 310, bottom: 500 }]])]);
check('a line both share belongs to the later zone',
  b.get(0)[0].bottom === 310 && b.get(0)[1].top === 310, JSON.stringify(b.get(0)));
b = Q.bands([zone('break', [[0, { top: 100, bottom: 300 }]]), zone('end', [[0, { top: 400, bottom: 500 }]])]);
check('a heading between two zones leaves the gap open',
  b.get(0)[0].bottom === 300 && b.get(0)[1].top === 400, JSON.stringify(b.get(0)));
b = Q.bands([zone('zone', [[0, { top: 600, bottom: 900 }], [1, { top: 50, bottom: 200 }]]), zone('end', [[1, { top: 220, bottom: 400 }]])]);
check('a zone running on to the next page runs off the sheet\'s bottom and in from the next one\'s top',
  b.get(0)[0].toEdge && b.get(1)[0].fromEdge && !b.get(0)[0].fromEdge && !b.get(1)[0].toEdge, JSON.stringify([...b]));
check('…and still meets the next zone on its second page',
  b.get(1)[0].bottom === 210 && b.get(1)[1].top === 210 && !b.get(1)[1].fromEdge, JSON.stringify(b.get(1)));
b = Q.bands([zone('zone', [[2, { top: 100, bottom: 900 }]]), zone('end', [[3, { top: 60, bottom: 400 }]])]);
check('two zones meeting at a page break join across it',
  b.get(2)[0].toEdge && b.get(3)[0].fromEdge, JSON.stringify([...b]));
b = Q.bands([zone('break', [[2, { top: 100, bottom: 900 }]]), zone('end', [[3, { top: 60, bottom: 400 }]])]);
check('a zone a heading ends does not run on, even at a page\'s foot',
  !b.get(2)[0].toEdge && !b.get(3)[0].fromEdge, JSON.stringify([...b]));
b = Q.bands([zone('zone', [[2, { top: 100, bottom: 900 }]]), zone('end', [[4, { top: 60, bottom: 400 }]])]);
check('pages that are not neighbours do not join', !b.get(2)[0].toEdge && !b.get(4)[0].fromEdge);

// ---- the path ----
const d = Q.bandPath(100, 40, 400, 528);
const pts = [...d.matchAll(/L([-\d.]+) ([\d.]+)/g)].map((m) => [+m[1], +m[2]]);
const inner = pts.slice(0, -1);
check('the band starts at the sheet\'s right edge and closes there', d.startsWith('M528 40.0') && /L528 400\.0Z$/.test(d), d.slice(0, 20));
check('its inner edge waves gently around x (±2.5px)',
  inner.every(([x]) => Math.abs(x - 100) <= 2.5 + 1e-6) && Math.max(...inner.map((p) => p[0])) > 102
  && Math.min(...inner.map((p) => p[0])) < 98);
check('it runs the zone\'s whole height', inner[0][1] === 40 && inner[inner.length - 1][1] === 400);
// Across a break: page N (offset 0, 800 tall) runs to 800 + 16, page N+1
// (offset 832) starts at −16 — the same point of the book, the same wave.
const edgeAt = (path, which) => { const p = [...path.matchAll(/L([-\d.]+) ([-\d.]+)/g)]; return +p[which === 'last' ? p.length - 2 : 0][1]; };
const pN = Q.bandPath(100, 500, 816, 528, 0);
const pN1 = Q.bandPath(100, -16, 300, 528, 832);
check('the wave stays in step across a page break', Math.abs(edgeAt(pN, 'last') - edgeAt(pN1, 'first')) < 0.02,
  `${edgeAt(pN, 'last')} vs ${edgeAt(pN1, 'first')}`);

// ---- the renderer ----
const gates = { zones: true };
W.WriteSysSuggestions = { renderBySentenceId: {}, renderRowBySentence: {}, staleBySentence: {}, viewer: '' };
W.WriteSysActions = { currentManuscriptId: () => 1, has: (_m, a) => (a === 'see-attention' ? gates.zones : false) };
W.WriteSysOutline = { slugMap: {} };
const render = (texts, sug = {}) => {
  W.WriteSysSuggestions.renderBySentenceId = sug;
  return H.renderSentencesToHTML(texts.map((t, i) => ({ id: `s${i}`, text: t })));
};

let html = render(['One.', '\n\n&zone{2,2,1}{the rhythm}', '\n\tTwo.']);
check('a zone alone opens no paragraph of its own: two paragraphs, as without it',
  (html.match(/<p[ >]/g) || []).length === 2, html);
check('its glyph rides the next paragraph\'s margin (at its line) and is that sentence\'s fragment',
  /<p class="indented has-anchor-margin"><span class="sentence cmd-anchor-glyph cmd-zone-glyph cmd-anchor-margin cmd-anchor-margin-inline" data-sentence-id="s1"/.test(html), html);
check('the glyph carries the scores, notes and tier; the tooltip the sum',
  /data-zone-tier="green" data-scores="2,2,1" data-notes="the rhythm" style="--zone-ink:rgb\(40,150,60\)" title="Zone · 2 \+ 2 \+ 1 = 5\nthe rhythm"/.test(html), html);
check('no command text reaches the page', !html.includes('&amp;zone') && !html.includes('&zone'));

html = render(['One.', '\n\n&anchor#here{Here}', '&zone{1,1,0}', '\n\tTwo.']);
check('beside an anchor: both glyphs lead the paragraph, anchor first',
  /has-anchor-margin"><span class="sentence cmd-anchor-glyph cmd-anchor-margin"[^>]*>⚓<\/span><span class="sentence cmd-anchor-glyph cmd-zone-glyph/.test(html), html);

html = render(['One.', '&zone{3,3,1}', 'Two.']);
check('mid-paragraph: one paragraph, the glyph between the two sentences',
  (html.match(/<p[ >]/g) || []).length === 1 && /One\.<\/span>.*cmd-zone-glyph.*Two\./.test(html), html);

html = render(['One &zone{0,0,0} two.']);
check('inside a sentence: the glyph sits in the prose at its spot, margin-pinned to its line',
  /One <span class="cmd-anchor-glyph cmd-zone-glyph cmd-anchor-margin cmd-anchor-margin-inline" data-zone-tier="red"/.test(html), html);

html = render(['One.', '&zone{1,1,0}', 'Two.'], { s1: '&zone{2,2,1}' });
check('a suggested change shows the suggested scores, marked as suggested',
  /cmd-zone-glyph[^"]*cmd-suggested" data-sentence-id="s1" data-zone-tier="green" data-scores="2,2,1"/.test(html), html);

html = render(['One two.'], { s0: 'One &zone{2,3,0} two.' });
check('a zone added inside a prose suggestion shows as a suggested zone',
  /<strong[^>]*>.*cmd-zone-glyph[^"]*cmd-suggested/.test(html), html);

html = render(['&zone{a,b}', 'Two.']);
check('an unscored zone still shows its glyph', /data-zone-tier="unscored"/.test(html) && /title="Zone · unscored"/.test(html), html);

// A zone opening on a placeholder (2026-12-06): the glyph opens the lorem
// ipsum's first paragraph — not the paragraph after it — however written.
const opensPh = (h, id) => {
  const ph = h.indexOf('<div class="cmd-placeholder');
  const glyph = h.search(new RegExp(`cmd-zone-glyph cmd-anchor-margin cmd-anchor-margin-inline[^"]*" data-sentence-id="${id}"`));
  const firstP = h.slice(ph).match(/^<div class="cmd-placeholder[^"]*"><p class="([^"]*)">(<span[^>]*>)/);
  return ph >= 0 && glyph > ph && !!firstP && /has-anchor-margin/.test(firstP[1]) && /cmd-zone-glyph/.test(firstP[2])
    && !/class="[^"]*has-anchor-margin[^"]*"><span class="sentence" data-sentence-id="s\d">Two/.test(h)
    && !h.includes('&amp;placeholder') && !h.includes('&placeholder');
};
html = render(['One.', '\n\n&zone{0,0,0}', '\n\n&placeholder{paragraphs}{s}', '\n\tTwo.']);
check('a zone before a placeholder opens its lorem ipsum, not the paragraph after', opensPh(html, 's1'), html);
html = render(['One.', '\n\n&zone{0,0,0} &placeholder{paragraphs}{s}', '\n\tTwo.']);
check('…written on one line with it: no literal placeholder, the same', opensPh(html, 's1'), html);
html = render(['One.', '&zone{0,0,0}\n&placeholder{paragraphs}{s}', '\n\tTwo.']);
check('…or on the line above it', opensPh(html, 's1'), html);
html = render(['One.', '&placeholder{paragraphs}{s}', '\n\tTwo.'], { s1: '&zone{0,0,0} &placeholder{paragraphs}{s}' });
check('…or added by a suggestion on the placeholder (marked suggested)',
  opensPh(html, 's1') && /cmd-zone-glyph[^"]*cmd-suggested/.test(html), html);
html = render(['One.', '\n\n&zone{1,1,1}', '\n\n&placeholder{sentences}{m}', '\n\tTwo.']);
check('a sentences placeholder on its own line hosts it too',
  /<p class="ph-line[^"]*has-anchor-margin[^"]*"><span class="sentence cmd-anchor-glyph cmd-zone-glyph/.test(html), html);
html = render(['One.', '\n\n&anchor#a{A}', '\n\n&placeholder{paragraphs}{s}', '\n\tTwo.']);
check('an anchor before a placeholder: its ⚓ opens the lorem ipsum too',
  /<div class="cmd-placeholder"><p class="[^"]*has-anchor-margin[^"]*"><span class="sentence cmd-anchor-glyph cmd-anchor-margin"[^>]*>⚓/.test(html), html);

gates.zones = false;
html = render(['One.', '\n\n&zone{2,2,1}', '\n\tTwo &zone{1,0,0} three.']);
check('without see-attention: no glyph, only the invisible data span, still no empty paragraph',
  !html.includes('cmd-zone-glyph') && (html.match(/data-kind="zone"/g) || []).length === 2
  && (html.match(/<p[ >]/g) || []).length === 2, html);

console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
