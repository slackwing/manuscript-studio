// The margin's history colours (web/js/history.js), in Node with the real
// word diff (diff-match-patch + suggestion-diff.js's word mode): ONE rule
// for the history lanes and the EDIT bar — by the share of words added,
// g = green/(green+red): ≥ .8 green, ≤ .2 red, else blue; no changed
// words, no bar.
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const web = path.join(__dirname, '..', 'web', 'js');

const ctx = { window: {}, document: { addEventListener() {}, querySelector() { return null; } }, console };
ctx.window.window = ctx.window;
vm.createContext(ctx);
for (const f of ['vendor/diff-match-patch.js', 'suggestion-diff.js', 'history.js']) {
  vm.runInContext(fs.readFileSync(path.join(web, f), 'utf-8'), ctx, { filename: f });
}
ctx.window.diff_match_patch = vm.runInContext('diff_match_patch', ctx);
const H = ctx.window.WriteSysHistory;

let failed = false;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) failed = true;
};
const c = (newer, older) => H.diffColor(newer, older);

check('the word diff is the real one (not the fallback)', !!H.wordDelta('a b', 'a b c'), true);
check('a new sentence: green; a new empty one: no bar', [c('A new line.', null), c('', null)], ['green', null]);
check('unchanged, or only whitespace moved: no bar', [c('Same words.', 'Same words.'), c('Same  words.', 'Same words.')], [null, null]);
// (Words carry their punctuation: "grey." → "grey and cold." is one word
// removed and three added — 75%, blue. The cases below add whole words.)
check('words only added: green', c('The sea was grey and very cold.', 'The sea was grey.'), 'green');
check('words only removed: red', c('The sea.', 'The sea was grey and very cold.'), 'red');
check('some of each: blue', c('The ocean was grey.', 'The sea was grey.'), 'blue');
check('the 80% line: 4 added to 1 removed is green', c('one two three four five', 'one zero'), 'green');
check('the 20% line: 1 added to 4 removed is red', c('one five', 'one two three four zero'), 'red');

// The EDIT bar: the suggestion that renders vs the sentence as it stands.
ctx.window.WriteSysSuggestions = { renderBySentenceId: { s1: 'The sea was grey and cold', s2: '', s3: 'Same.' } };
check('the EDIT bar: a suggestion coloured like a commit',
  [H.editColor('s1', 'The sea was grey'), H.editColor('s3', 'Same.'), H.editColor('s9', 'No suggestion.')], ['green', null, null]);
check('…a deletion proposal is red', H.editColor('s2', 'Delete me.'), 'red');

// The lanes: current → 1 ago → 2 ago …, each boundary coloured by the rule.
H.bySentenceId = { s1: { history: [
  { commits_ago: 1, text: 'The sea was grey' },
  { commits_ago: 2, text: 'The sea was grey' },
  { commits_ago: 3, text: 'The sea' },
] } };
H.currentTextOf = () => 'The ocean was grey';
check('lanes: the latest change, an unchanged commit, an addition, then no record', H.lanesFor('s1'), ['blue', null, 'green', 'green']);
check('a sentence with no history: four empty lanes', H.lanesFor('nope'), [null, null, null, null]);

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
