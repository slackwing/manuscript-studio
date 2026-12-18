// Search, browser side, without a browser:
//  - the exact-phrase rule (web/js/search-phrase.js) against the corpus Go's
//    TestCompile_SharedCorpus runs (tests/fixtures/search-phrase-cases.json)
const path = require('path');
const P = require(path.join(__dirname, '..', 'web', 'js', 'search-phrase.js'));
const corpus = require('./fixtures/search-phrase-cases.json');

let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}${!ok && detail ? ' — ' + detail : ''}`);
};

let bad = 0;
for (const c of corpus.cases) {
  const got = P.find(c.q, c.text).map(([a, b]) => c.text.slice(a, b));
  if (JSON.stringify(got) !== JSON.stringify(c.matches)) {
    bad++;
    console.log(`   ${JSON.stringify(c.q)} in ${JSON.stringify(c.text)}: got ${JSON.stringify(got)} want ${JSON.stringify(c.matches)}`);
  }
}
check(`${corpus.cases.length} cases of the shared phrase corpus`, bad === 0);
check('a query with no words compiles to nothing', corpus.invalid.every((q) => P.compile(q) === null && P.find(q, 'abc').length === 0));
check('nearest picks the occurrence closest to the hint',
  JSON.stringify(P.nearest('ab', 'ab ab ab', 4)) === '[3,5]' && P.nearest('zz', 'ab', 0) === null);
check('offsets are UTF-16 (a surrogate pair counts two)', JSON.stringify(P.find('x', '😀x')) === '[[2,3]]');

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
