#!/usr/bin/env node
// release-stats — the numbers on web/release-notes.html, computed, never
// typed in. Git history gives the code numbers; a read-only SQL pass gives
// how the studio was used (aggregates only: counts and sums, never a
// title, a name or a sentence — the page is public).
//
//   node scripts/release-stats.js --era 0.x --to <ref> \
//        --release 1.0 --from <ref> [--release-to <ref>] \
//        [--db "<command that reads SQL on stdin and prints psql -At output>"]
//        [--reviews <dir of the release's review .md files>]
//
// writes web/release-notes/stats.json, keeping the other releases in it.
// Without --db the usage block, without --reviews the review counts, are
// kept from the existing file (both sources live outside the repo).
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'web', 'release-notes', 'stats.json');
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20 }).trim();

// Vendored code, generated files and fixtures are not "our code".
const NOT_OURS = [/(^|\/)vendor\//, /\.min\.js$/, /^testdata\//, /^tests\/fixtures\//, /(^|\/)go\.sum$/, /package-lock\.json$/];
const ours = (f) => !NOT_OURS.some((re) => re.test(f));
const KIND = [[/_test\.go$/, 'go-test'], [/\.go$/, 'go'], [/^tests\/.*\.js$/, 'js-test'], [/\.(m?js)$/, 'js'], [/\.css$/, 'css'], [/\.html$/, 'html'], [/\.xml$/, 'schema']];
const kindOf = (f) => (KIND.find(([re]) => re.test(f)) || [null, null])[1];

function codeSize(ref) {
  const sizes = {};
  const files = git('ls-tree', '-r', '--name-only', ref).split('\n').filter(ours);
  for (const f of files) {
    const k = kindOf(f);
    if (!k) continue;
    const text = git('show', `${ref}:${f}`);
    sizes[k] = (sizes[k] || 0) + (text ? text.split('\n').length : 0);
  }
  return sizes;
}

function counts(ref) {
  const files = git('ls-tree', '-r', '--name-only', ref).split('\n');
  const goTests = files.filter((f) => f.endsWith('_test.go'))
    .reduce((n, f) => n + (git('show', `${ref}:${f}`).match(/^func Test/gm) || []).length, 0);
  return {
    changesets: files.filter((f) => /^liquibase\/changelog\/\d+.*\.xml$/.test(f)).length,
    e2e_and_unit_test_files: files.filter((f) => /^tests\/test-.*\.js$/.test(f)).length,
    go_tests: goTests,
  };
}

function lines(range) {
  let added = 0, deleted = 0, files = new Set();
  for (const row of git('log', '--numstat', '--format=', range).split('\n')) {
    const [a, d, f] = row.split('\t');
    if (!f || !ours(f) || a === '-') continue;
    added += +a; deleted += +d; files.add(f);
  }
  return { added, deleted, files_touched: files.size };
}

function history(range) {
  const dates = git('log', '--format=%ad', '--date=short', range).split('\n').filter(Boolean);
  const byDay = {}, byMonth = {};
  for (const d of dates) { byDay[d] = (byDay[d] || 0) + 1; byMonth[d.slice(0, 7)] = (byMonth[d.slice(0, 7)] || 0) + 1; }
  const busiest = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const sorted = [...dates].sort();
  return {
    commits: dates.length,
    first: sorted[0] || null,
    last: sorted[sorted.length - 1] || null,
    active_days: Object.keys(byDay).length,
    busiest_day: { date: busiest[0], commits: busiest[1] },
    by_month: byMonth,
  };
}

// How the studio was used — one number per row, read-only.
const USAGE_SQL = {
  manuscripts: 'SELECT count(*) FROM manuscript',
  pushes: "SELECT count(*) FROM migration WHERE status = 'done'",
  sentences_stored: 'SELECT count(*) FROM sentence',
  words_now: `SELECT coalesce(sum(w.words_effective), 0) FROM wordcount_history w
              JOIN (SELECT manuscript_id, max(day) AS day FROM wordcount_history GROUP BY manuscript_id) l USING (manuscript_id, day)`,
  suggested_edits: 'SELECT count(*) FROM suggestion_review_event',
  suggestions_accepted: "SELECT count(*) FROM suggestion_review_event WHERE status = 'accepted'",
  notes: 'SELECT count(*) FROM note',
  notes_completed: 'SELECT count(*) FROM note WHERE completed_at IS NOT NULL',
  note_edits: 'SELECT count(*) FROM note_version',
  points: 'SELECT coalesce(sum(points), 0) FROM point_event',
  scoring_days: "SELECT count(DISTINCT date_trunc('day', scored_at)) FROM point_event",
  scratchpads: 'SELECT count(*) FROM scratchpad',
  pad_autosaves: 'SELECT count(*) FROM scratchpad_revision',
  sketches: 'SELECT count(*) FROM sketch',
  variations: 'SELECT count(*) FROM variation',
  variation_edits: 'SELECT count(*) FROM variation_revision',
  boards: 'SELECT count(*) FROM board',
  tags: 'SELECT count(*) FROM tag',
};

function usage(dbCmd) {
  const keys = Object.keys(USAGE_SQL);
  const sql = 'BEGIN READ ONLY;\n' + keys.map((k) => USAGE_SQL[k].replace(/\s+/g, ' ') + ';').join('\n') + '\nROLLBACK;\n';
  const out = execSync(dbCmd, { input: sql, encoding: 'utf8' }).split('\n')
    .map((l) => l.trim()).filter((l) => /^\d+$/.test(l));
  if (out.length !== keys.length) throw new Error(`expected ${keys.length} numbers from the database, got ${out.length}`);
  return Object.fromEntries(keys.map((k, i) => [k, +out[i]]));
}

// The release's code reviews: findings are headed "**F12 [P1] …**".
function reviewCounts(dir) {
  const text = fs.readdirSync(dir).filter((f) => f.endsWith('.md'))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const sev = (text.match(/^\*\*F\d+[a-z]? \[P[0-3]\]/gm) || []).map((h) => h.slice(-3, -1));
  const by = (p) => sev.filter((s) => s === p).length;
  return { findings: sev.length, p0: by('P0'), p1: by('P1'), p2: by('P2'), p3: by('P3'), words: text.split(/\s+/).filter(Boolean).length };
}

const era = arg('era'), eraTo = arg('to');
const release = arg('release'), from = arg('from'), relTo = arg('release-to') || 'HEAD';
if (!era || !eraTo || !release || !from) {
  console.error('usage: release-stats.js --era 0.x --to <ref> --release 1.0 --from <ref> [--release-to <ref>] [--db "<cmd>"]');
  process.exit(2);
}
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { eras: {}, releases: {} };
const eraSha = git('rev-parse', '--short', eraTo), relSha = git('rev-parse', '--short', relTo);
const out = {
  _about: 'Computed by scripts/release-stats.js — do not edit by hand.',
  generated: new Date().toISOString().slice(0, 10),
  eras: Object.assign({}, prev.eras, {
    [era]: {
      to: eraSha,
      history: history(eraTo),
      lines: lines(eraTo),
      code: codeSize(eraTo),
      counts: counts(eraTo),
      usage: arg('db') ? usage(arg('db')) : ((prev.eras || {})[era] || {}).usage || null,
    },
  }),
  reviews: Object.assign({}, prev.reviews, arg('reviews') ? { [release]: reviewCounts(arg('reviews')) } : {}),
  releases: Object.assign({}, prev.releases, {
    [release]: {
      from: git('rev-parse', '--short', from),
      to: relSha,
      history: history(`${from}..${relTo}`),
      lines: lines(`${from}..${relTo}`),
      code: codeSize(relTo),
      counts: counts(relTo),
    },
  }),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
console.log(`wrote ${path.relative(ROOT, OUT)}: era ${era} (to ${eraSha}), release ${release} (${out.releases[release].from}..${relSha})`);
