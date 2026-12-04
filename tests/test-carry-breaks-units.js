// Deleting sentences never joins paragraphs (2026-12-04): the browser's
// WriteSysCanonicalize.carryBreaks against the shared corpus Go's
// TestCarryBreaks_SharedCorpus runs too (tests/fixtures/carry-breaks-cases.json).
// The book view and copy call this; the push calls sentence.CarryBreaks.
const path = require('path');
const C = require(path.join(__dirname, '..', 'web', 'js', 'canonicalize.js'));
const { cases } = require('./fixtures/carry-breaks-cases.json');
let failed = 0;
for (const c of cases) {
  const { texts, carried } = C.carryBreaks(c.committed, c.effective);
  const got = [...carried].sort((a, b) => a - b);
  if (JSON.stringify(texts) !== JSON.stringify(c.want) || JSON.stringify(got) !== JSON.stringify(c.carried)) {
    failed++;
    console.log(`❌ ${c.name}\n   texts ${JSON.stringify(texts)} want ${JSON.stringify(c.want)}\n   carried ${JSON.stringify(got)} want ${JSON.stringify(c.carried)}`);
  }
}
console.log(`${failed ? '❌' : '✅'} ${cases.length} cases of the shared carry-breaks corpus`);
console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
