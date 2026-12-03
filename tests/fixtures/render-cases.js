// The golden render corpus's inputs (reader review §8 test 1): sentences +
// suggestion state + visibility gates → renderSentencesToHTML's HTML.
// test-render-golden.js renders them in the real page and compares with
// render-golden.json (MS_UPDATE_GOLDEN=1 re-captures); the Node test runs
// the same cases against the lifted pure renderer. Synthetic text only.
//
// A case: { name, sentences: [{id, text}], sug: {id: text}, rows: {id:
// {user_id}}, stale: {id: [..]}, viewer, gates: {markers, glyphs, zones},
// markerMap: {slug: {symbol, attention}}, slugMap: {slug: sentenceId} }.
const s = (id, text) => ({ id, text });
const ALL = { markers: true, glyphs: true };
const NONE = { markers: false, glyphs: false };
const ZONES = { markers: false, glyphs: false, zones: true };

module.exports = [
  // ---- paragraphs and breaks ----
  { name: 'plain sentences join one paragraph', sentences: [s('a', 'One.'), s('b', 'Two.')] },
  { name: 'indent and section break', sentences: [s('a', 'One.'), s('b', '\n\tTwo.'), s('c', '\n\nThree.')] },
  { name: 'bare tab after a section delimiter', sentences: [s('a', 'One.'), s('b', '\tTwo.')] },
  { name: 'em-dash glue both ways', sentences: [s('a', 'He said—'), s('b', 'and then.'), s('c', 'Wait'), s('d', '—no.')] },
  { name: 'italics and bold', sentences: [s('a', 'A *word* and **two** words.'), s('b', 'Under _score_ too.')] },
  // The space between two formatted words is a span (a bare whitespace node
  // between two tags is dropped by Paged.js after a page break).
  { name: 'a space between two formatted words', sentences: [s('a', 'Keep **bold** *italic* and __strong__ _slant_ apart.')] },
  { name: 'html in prose is escaped', sentences: [s('a', 'Tom & Jerry <img src=x onerror=alert(1)> "quoted" it\'s.')] },
  { name: 'literal ampersand words stay prose', sentences: [s('a', 'Smith & Sons, R&D, a &chapter of accidents.')] },

  // ---- suggestions ----
  { name: 'replacement suggestion shows a word diff', sentences: [s('a', 'The cat sat.')], sug: { a: 'The dog sat down.' } },
  { name: 'delete proposal strikes the committed text', sentences: [s('a', 'Keep.'), s('b', 'Gone.')], sug: { b: '' } },
  { name: 'deleting a paragraph leader keeps its paragraph', sentences: [s('a', 'Before.'), s('b', '\n\tLeader.'), s('c', 'After.')], sug: { b: '' } },
  { name: 'suggestion adds a paragraph break', sentences: [s('a', 'One.'), s('b', 'Two.')], sug: { b: '\n\tTwo.' } },
  { name: 'suggestion removes a section break', sentences: [s('a', 'One.'), s('b', '\n\nTwo.')], sug: { b: 'Two.' } },
  { name: 'suggestion changes the break kind', sentences: [s('a', 'One.'), s('b', '\n\nTwo.')], sug: { b: '\n\tTwo.' } },
  { name: 'suggestion splits into two sentences', sentences: [s('a', 'One long sentence here.')], sug: { a: 'One long. Sentence here.' } },
  { name: 'someone else\'s suggestion is marked', sentences: [s('a', 'Mine.')], sug: { a: 'Theirs.' }, rows: { a: { user_id: 'other' } }, viewer: 'me' },
  { name: 'own suggestion is not marked as others\'', sentences: [s('a', 'Mine.')], sug: { a: 'Mine too.' }, rows: { a: { user_id: 'me' } }, viewer: 'me' },
  { name: 'a stale suggestion marks its sentence', sentences: [s('a', 'Now.')], stale: { a: [{ text: 'Then.' }] } },
  { name: 'unchanged suggestion text', sentences: [s('a', 'Same.')], sug: { a: 'Same.' } },
  { name: 'punctuation-only edit', sentences: [s('a', 'Hello world.')], sug: { a: 'Hello, world.' } },
  { name: 'suggested italics', sentences: [s('a', 'A plain word.')], sug: { a: 'A *plain* word.' } },

  // ---- block commands ----
  { name: 'title, part and chapter', sentences: [s('t', '&title{The Book}'), s('p', '\n\n&part#one{Part One}{One}'), s('c', '\n\n&chapter#ch1{The Start}{Start}'), s('x', '\n\nProse.')] },
  { name: 'meta renders nothing', sentences: [s('m', '&meta{footnote-reset}{never}'), s('x', 'Prose.')] },
  { name: 'anchor line glyph defers to the next paragraph', sentences: [s('a', '\n\n&anchor#here{Here}'), s('b', '\n\tThe paragraph.'), s('c', 'More.')], gates: ALL },
  { name: 'anchor before a heading belongs to it', sentences: [s('a', '\n\n&anchor#h{H}'), s('c', '\n\n&chapter#c{Chap}'), s('x', '\n\nProse.')], gates: ALL },
  { name: 'anchor with no following prose', sentences: [s('x', 'Prose.'), s('a', '\n\n&anchor#end-here{End}')], gates: ALL },
  { name: 'sketch region with end', sentences: [s('k', '\n\n&sketch#sk1{A sketch}'), s('b', '\n\tInside.'), s('e', '\n\n&end#sk1'), s('c', '\n\tAfter.')], gates: ALL },
  { name: 'suggested chapter heading', sentences: [s('x', 'Prose.')], sug: { x: 'Prose.\n\n&chapter#new{New Chapter}' }, gates: ALL },
  { name: 'heading renamed by a suggestion', sentences: [s('c', '&chapter#c{Old Name}'), s('x', '\n\nProse.')], sug: { c: '&chapter#c{New Name}' }, gates: ALL },

  // ---- placeholders ----
  { name: 'placeholder after a heading opens flush', sentences: [s('c', '&chapter#c{C}'), s('p', '\n\n&placeholder#ph{paragraphs}{m}{The airport}')] },
  { name: 'placeholder after prose is indented', sentences: [s('x', 'Prose.'), s('p', '\n\n&placeholder#ph{sentences}{s}')] },
  { name: 'two placeholders in a row', sentences: [s('p1', '&placeholder#a{paragraphs}{xs}'), s('p2', '\n\n&placeholder#b{paragraphs}{s}{Second}')] },
  { name: 'deleted placeholder is struck blue', sentences: [s('x', 'Prose.'), s('p', '\n\n&placeholder#ph{paragraphs}{l}{Gone}')], sug: { p: '' }, gates: ALL },
  { name: 'suggested placeholder', sentences: [s('x', 'Prose.')], sug: { x: 'Prose.\n\n&placeholder#new{sentences}{m}{New}' }, gates: ALL },

  // ---- inline commands ----
  { name: 'footnote in a sentence', sentences: [s('a', 'A claim.&footnote{The source, *italic*.}'), s('b', 'Next.')] },
  { name: 'two footnotes, one struck by a suggestion', sentences: [s('a', 'One.&footnote{First.}'), s('b', 'Two.&footnote{Second.}')], sug: { b: 'Two.' } },
  { name: 'marker hidden without the gate', sentences: [s('a', 'A &marker#hone{weak}point.')], gates: NONE },
  { name: 'marker shown with the gate', sentences: [s('a', 'A &marker#hone{strong}point.')], gates: ALL, markerMap: { hone: { symbol: 'circle', attention: 3 } } },
  { name: 'unknown marker slug with the gate', sentences: [s('a', 'An &mark#unmapped point.')], gates: ALL },
  { name: 'reference resolved and broken', sentences: [s('a', 'See &reference#ch1{the start} and &reference#nowhere.')], slugMap: { ch1: 'c1' } },
  { name: 'inline anchor in prose', sentences: [s('a', 'Mid &anchor#mid{Mid} sentence.')], gates: ALL },
  { name: 'inline sketch glyph', sentences: [s('a', 'Text &sketch#sk2{} more.')], gates: ALL },
  { name: 'an inline anchor ignores the glyph gate', sentences: [s('a', 'Mid &anchor#mid{Mid} sentence.')], gates: NONE },
  { name: 'a suggested marker shows its diamond with the glyph gate', sentences: [s('a', 'A plain point.')], sug: { a: 'A plain &marker#twist{strong}point.' }, gates: ALL },
  { name: 'a suggested marker leaves only its data span without the gate', sentences: [s('a', 'A plain point.')], sug: { a: 'A plain &marker#twist{strong}point.' }, gates: NONE },
  { name: 'a removed marker in a diff', sentences: [s('a', 'A &marker#twist point.')], sug: { a: 'A point.' }, gates: ALL },
  { name: 'a suggested fix displays even in a diff', sentences: [s('a', 'Draft text.')], sug: { a: 'Draft &fix{tighten} text.' }, gates: NONE },
  // ---- zones (quality.js) ----
  { name: 'a zone alone rides the next paragraph\'s margin', sentences: [s('a', 'One.'), s('b', '\n\n&zone{2,2,1}{The <rhythm> & "pace"}'), s('c', '\n\tTwo.')], gates: ZONES },
  { name: 'a zone beside an anchor', sentences: [s('a', 'One.'), s('b', '\n\n&anchor#here{Here}'), s('z', '&zone{1,1,0}'), s('c', '\n\tTwo.')], gates: ZONES },
  { name: 'a zone mid-paragraph', sentences: [s('a', 'One.'), s('z', '&zone{3,3,1}'), s('c', 'Two.')], gates: ZONES },
  { name: 'a zone inside a sentence', sentences: [s('a', 'One &zone{0,0,0} two.')], gates: ZONES },
  { name: 'an unscored zone', sentences: [s('z', '&zone{a,b}'), s('c', 'Two.')], gates: ZONES },
  { name: 'a suggested zone change', sentences: [s('a', 'One.'), s('z', '&zone{1,1,0}'), s('c', 'Two.')], sug: { z: '&zone{2,2,1}' }, gates: ZONES },
  { name: 'a zone added in a prose suggestion', sentences: [s('a', 'One two.')], sug: { a: 'One &zone{2,3,0} two.' }, gates: ZONES },
  { name: 'zones are invisible without the gate', sentences: [s('a', 'One.'), s('b', '\n\n&zone{2,2,1}'), s('c', '\n\tTwo &zone{1,0,0} three.')], gates: NONE },
  { name: 'escaped command text in slugs and labels', sentences: [s('c', '&chapter#c-1{A "quoted" <b>name</b> & more}{Label & co}'), s('x', '\n\nProse.')] },
];
