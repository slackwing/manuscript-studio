// The suggestion store's rules (web/js/suggestions.js), in Node: which edit
// a sentence shows, what pushes, what counts as reviewed, the tour's order.
// The push gate runs the corpus Go's suggestion.PushSet runs too
// (fixtures/push-set-cases.json) — one rule, two implementations, one table.
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const corpus = require('./fixtures/push-set-cases.json');

const ctx = { window: {}, console, setTimeout, clearTimeout };
ctx.window.window = ctx.window;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'js', 'suggestions.js'), 'utf-8'), ctx, { filename: 'suggestions.js' });
const S = ctx.window.WriteSysSuggestions;

let failed = false;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) failed = true;
};
const load = (viewer, rows, rank) => {
  S.viewer = viewer;
  S.rows = rows.map((r) => Object.assign({ text: `${r.user_id}:${r.sentence_id}`, review_status: null, stale: false }, r));
  S.peopleRank = rank || null;
  S.rebuildMaps();
};

// ---- effective text: winner vs own, deletions ----
load('me', [
  { sentence_id: 'a', user_id: 'me', text: 'mine a' },
  { sentence_id: 'a', user_id: 'you', text: 'yours a', review_status: 'accepted' },
  { sentence_id: 'b', user_id: 'me', text: '' },
]);
check('effective winner: the accepted one', S.effectiveText('a', 'committed a'), 'yours a');
check("effective own: the viewer's", S.effectiveText('a', 'committed a', 'own'), 'mine a');
check('effective with no suggestion: the committed text', S.effectiveText('c', 'committed c'), 'committed c');
check('a deletion proposal comes back empty', S.effectiveText('b', 'committed b', 'own'), '');
check('isDeletion: an empty suggestion', [S.isDeletion('b', 'own'), S.isDeletion('a', 'own'), S.isDeletion('c')], [true, false, false]);

// ---- the push gate (shared with Go) ----
corpus.cases.forEach((c) => {
  load(c.viewer, c.rows);
  check(`push: ${c.name}`, S.acceptedCount(c.scope), c.want);
});

// ---- which edit a sentence shows ----
load('ann', [
  { sentence_id: 's1', user_id: 'bob' },
  { sentence_id: 's1', user_id: 'ann' },
]);
check('no ranking known: your own edit shows first', S.renderRowBySentence.s1.user_id, 'ann');
load('ann', [
  { sentence_id: 's1', user_id: 'bob' },
  { sentence_id: 's1', user_id: 'ann' },
], { bob: 0, ann: 1 });
check('People order decides between unreviewed edits', S.renderRowBySentence.s1.user_id, 'bob');
load('ann', [
  { sentence_id: 's1', user_id: 'bob' },
  { sentence_id: 's1', user_id: 'cat', review_status: 'accepted' },
], { bob: 0, cat: 9 });
check('an accepted edit beats any rank', S.renderRowBySentence.s1.user_id, 'cat');
load('ann', [
  { sentence_id: 's1', user_id: 'bob', review_status: 'rejected' },
  { sentence_id: 's2', user_id: 'bob', stale: true },
]);
check('rejected and stale edits never render', [S.renderBySentenceId.s1, S.renderBySentenceId.s2], [undefined, undefined]);
check('…stale ones wait in their own map', Object.keys(S.staleBySentence), ['s2']);
load('ann', [
  { sentence_id: 's1', user_id: 'ann', text: 'mine' },
  { sentence_id: 's2', user_id: 'bob', text: 'theirs' },
  { sentence_id: 's3', user_id: 'ann', text: 'old', stale: true },
]);
check('bySentenceId holds only your own fresh edits', S.bySentenceId, { s1: 'mine' });

// ---- review progress and totals ----
load('ann', [
  { sentence_id: 's1', user_id: 'ann', review_status: 'accepted' },
  { sentence_id: 's1', user_id: 'bob', review_status: 'rejected' },
  { sentence_id: 's2', user_id: 'bob' },
  { sentence_id: 's3', user_id: 'cat', review_status: 'accepted', stale: true },
  { sentence_id: 's4', user_id: 'ann' },
]);
check('reviewed = sentences whose every row has a verdict (stale included)', S.reviewedSentences(), { reviewed: 2, total: 4 });
check('the total counts fresh edits only', [S.suggestionTotal('all'), S.suggestionTotal('own')], [4, 2]);
check('your unreviewed fresh edits', S.ownPendingCount(), 1);
check('uncontested pending: the only live edit on its sentence, unreviewed', [S.uncontestedPendingCount('all'), S.uncontestedPendingCount('own')], [2, 1]);

// ---- the tour: every sentence with a row, in book order ----
ctx.window.WriteSysRenderer = { currentSentences: ['s4', 's9', 's3', 's2', 's1'].map((id) => ({ id })) };
check('the tour follows the book, stale and verdicted stops included', S.suggestedOrder(), ['s4', 's3', 's2', 's1']);
check('…pending: only sentences still awaiting a verdict', S.suggestedOrder('pending'), ['s4', 's2']);

// ---- your saved edit, mirrored ----
load('ann', [{ sentence_id: 's1', user_id: 'ann', text: 'draft', review_status: 'accepted' }]);
S.recordOwnSuggestion('s1', 'better', 'committed');
check('a saved edit replaces yours, unreviewed and fresh', S.rows.map((r) => [r.text, r.review_status, r.stale, r.base_text]), [['better', null, false, 'committed']]);
S.recordOwnSuggestion('s1', 'committed', 'committed');
check('saving the committed text again removes it (the server deletes it)', S.rows.length, 0);

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
