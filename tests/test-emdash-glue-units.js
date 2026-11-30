// The em-dash glue rule (WriteSysCanonicalize.emDashGlue / dashEdges)
// against the shared corpus Go's TestEmDashGlue_SharedCorpus runs too
// (tests/fixtures/emdash-glue-cases.json). The renderer and copy both call
// this one function; the push calls sentence.EmDashGlue.
const path = require('path');
const C = require(path.join(__dirname, '..', 'web', 'js', 'canonicalize.js'));
const { cases } = require('./fixtures/emdash-glue-cases.json');
let failed = 0;
for (const c of cases) {
  const got = C.emDashGlue(c.prev, c.next);
  const edges = C.dashEdges(c.prev).trail || C.dashEdges(c.next).lead;
  if (got !== c.glue || edges !== c.glue) {
    failed++;
    console.log(`❌ emDashGlue(${JSON.stringify(c.prev)}, ${JSON.stringify(c.next)}) = ${got} (edges ${edges}), want ${c.glue}`);
  }
}
console.log(`${failed ? '❌' : '✅'} ${cases.length} cases of the shared em-dash glue corpus`);
console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
