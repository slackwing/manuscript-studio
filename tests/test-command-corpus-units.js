// The &-command grammar (web/js/command.js parse) against the shared corpus
// Go's TestParseCommand_SharedCorpus runs too (tests/fixtures/
// command-cases.json) — one grammar, two parsers, one table.
const path = require('path');
const C = require(path.join(__dirname, '..', 'web', 'js', 'command.js'));
const { cases } = require('./fixtures/command-cases.json');
let failed = false;
const norm = (r) => (r === null ? null : { kind: r.kind, slug: r.slug || '', slugs: r.slugs || [], args: r.args || [], raw: r.raw, unknown: !!r.unknown });
for (const c of cases) {
  const got = norm(C.parse(c.input));
  const ok = JSON.stringify(got) === JSON.stringify(c.want);
  if (!ok) { failed = true; console.log(`❌ ${JSON.stringify(c.input)} → ${JSON.stringify(got)}, want ${JSON.stringify(c.want)}`); }
}
console.log(`${failed ? '❌' : '✅'} ${cases.length} cases of the shared command corpus`);
console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
