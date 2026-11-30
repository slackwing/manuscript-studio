const path = require('path');
const os = require('os');
/**
 * Test utilities for Manuscript Studio integration tests.
 *
 * The single bootstrap surface for tests:
 *   - TEST_MANUSCRIPT_ID / TEST_MANUSCRIPT_NAME / TEST_URL — this WORKER's
 *     fixture. Parallel suite runs (test-all.sh) set MS_TEST_WORKER=1..K;
 *     worker 1 keeps the historical test/test-manuscripts pair, worker N
 *     uses testN/test-manuscripts-wN (provisioned by provision-workers.sh),
 *     so workers never touch each other's sentences, annotations,
 *     suggestions, or scratchpads.
 *   - loginAsTestUser(page) — API login (fast; the login FORM has its own
 *     dedicated e2e test using loginViaForm).
 *   - cleanupTestAnnotations() — FAST wipe of per-user layers (annotations,
 *     suggestions, tags, scratchpads). Does NOT touch sentences/migrations.
 *   - resetTestManuscript() — the nuclear option: wipes sentences +
 *     migrations and re-syncs (full re-segmentation). test-all.sh runs it
 *     once per worker at suite start; individual tests only need it if they
 *     corrupt the migration itself.
 *   - waitForPagination(page) / waitForRepagination(page, prev) — condition
 *     waits on the pagedjs-config afterRendered counter
 *     (document.body.dataset.paginated) instead of timing guesses.
 *
 * If something here changes shape, every test inherits the change. Resist
 * the urge to do bespoke login flows in individual tests — fold any new
 * setup steps into here.
 */

const { execSync, execFileSync } = require('child_process');

const WORKER = parseInt(process.env.MS_TEST_WORKER || '1', 10);

const TEST_MANUSCRIPT_NAME = WORKER === 1 ? 'test-manuscripts' : `test-manuscripts-w${WORKER}`;
const TEST_USERNAME = WORKER === 1 ? 'test' : `test${WORKER}`;
const TEST_PASSWORD = 'test-password'; // passwords are 8+ characters (auth.MinPasswordLength)

// Server port — MS_TEST_PORT points a run at a second dev server (e.g. a
// worktree build on 5002) without touching the main `make dev` on 5001.
const PORT = parseInt(process.env.MS_TEST_PORT || '5001', 10);
const BASE_URL = `http://localhost:${PORT}`;
const API_BASE_URL = `${BASE_URL}/api`;

// The database the tests read and reset: the dev stack's unless MS_TEST_DB_*
// says otherwise (one place — tests never name it themselves).
const DB_HOST = process.env.MS_TEST_DB_HOST || 'localhost';
const DB_PORT = parseInt(process.env.MS_TEST_DB_PORT || '5433', 10);
const DB_NAME = process.env.MS_TEST_DB_NAME || 'manuscript_studio_dev';
const DB_USER = process.env.MS_TEST_DB_USER || 'manuscript_dev';
const DB_PASSWORD = process.env.MS_TEST_DB_PASSWORD || 'manuscript_dev';
const SYSTEM_TOKEN = 'dev-system-token-not-for-production';

// Run SQL against the dev Postgres. Tries host psql first (fast path);
// falls back to `docker exec` into the dev container if psql isn't installed.
function psql(sql) {
  const escaped = sql.replace(/"/g, '\\"');
  try {
    return execSync(
      `PGPASSWORD="${DB_PASSWORD}" psql -h ${DB_HOST} -p ${DB_PORT} -U ${DB_USER} -d ${DB_NAME} -v ON_ERROR_STOP=1 -c "${escaped}"`,
      { encoding: 'utf-8', stdio: 'pipe' }
    );
  } catch (err) {
    // Fall back to docker exec if host psql is unavailable or fails to connect.
    if (err.status === 127 || /psql: not found|command not found/.test(err.message || '')) {
      return execSync(
        `docker exec -i manuscript-studio-dev-postgres psql -U ${DB_USER} -d ${DB_NAME} -v ON_ERROR_STOP=1 -c "${escaped}"`,
        { encoding: 'utf-8', stdio: 'pipe' }
      );
    }
    throw err;
  }
}

// sql(query) → the result as text: unaligned, tuples only (-At), trimmed —
// one row per line, columns joined by '|'. The query goes to psql as an
// argument, never through a shell, so quotes, $ and backticks arrive as
// written. Errors throw (ON_ERROR_STOP).
function sql(query) {
  return execFileSync('psql', ['-h', DB_HOST, '-p', String(DB_PORT), '-U', DB_USER, '-d', DB_NAME,
    '-At', '-v', 'ON_ERROR_STOP=1', '-c', query],
  { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { PGPASSWORD: DB_PASSWORD }) }).trim();
}

// The manuscript_id is per-worker and assigned by the DB at bootstrap, so
// it's resolved from git_repo_path (unique per fixture) instead of hardcoded.
// 0 = not bootstrapped yet (a fresh DB: resetTestManuscript creates it). A
// failing lookup is an error, not a guess.
function resolveManuscriptId() {
  const out = psql(`SELECT manuscript_id FROM manuscript WHERE git_repo_path LIKE '%repos/${TEST_MANUSCRIPT_NAME}' ORDER BY manuscript_id LIMIT 1;`);
  const m = out.match(/^\s*(\d+)\s*$/m);
  return m ? parseInt(m[1], 10) : 0;
}

let TEST_MANUSCRIPT_ID = resolveManuscriptId();
let TEST_URL = `${BASE_URL}/?manuscript_id=${TEST_MANUSCRIPT_ID}`;

/**
 * FAST cleanup: wipes the per-user data layers for THIS worker's fixture —
 * annotations (+tags/versions), suggestions, tags, and the worker user's
 * scratchpads/images. Sentences and migrations stay (they only change when
 * the manuscript itself changes; see resetTestManuscript).
 */
async function cleanupTestNotes() {
  try {
    psql(`
      -- point_event FKs to note (027) — clear this worker's events before
      -- any note delete or the FK blocks the wipe (N11's cousin).
      DELETE FROM point_event WHERE note_id IN (
        SELECT note_id FROM note WHERE user_id = '${TEST_USERNAME}'
      );
      -- Notes PLACED on this manuscript's sentences (note_sentence —
      -- NOTE_PLACEMENTS_PLAN.md); note_tag / note_version / placements
      -- cascade from the note row.
      DELETE FROM point_event WHERE note_id IN (
        SELECT ns.note_id FROM note_sentence ns WHERE ns.sentence_id IN (
          SELECT sentence_id FROM sentence WHERE migration_id IN (
            SELECT migration_id FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID}
          )
        )
      );
      DELETE FROM note WHERE note_id IN (
        SELECT ns.note_id FROM note_sentence ns WHERE ns.sentence_id IN (
          SELECT sentence_id FROM sentence WHERE migration_id IN (
            SELECT migration_id FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID}
          )
        )
      );
      -- Every other note this worker's user owns — pad notes, free notes,
      -- and notes placed on sentences of OTHER manuscripts (the ones tests
      -- create: mu-test-*, lifecycle-test-*). Leaving those behind made the
      -- landing and the note picker depend on what earlier tests had run.
      DELETE FROM note WHERE user_id = '${TEST_USERNAME}';
      DELETE FROM suggested_change WHERE sentence_id IN (
        SELECT sentence_id FROM sentence WHERE migration_id IN (
          SELECT migration_id FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID}
        )
      );
      DELETE FROM tag WHERE user_id = '${TEST_USERNAME}';
      DELETE FROM scratchpad_revision WHERE scratchpad_id IN (
        SELECT scratchpad_id FROM scratchpad WHERE user_id = '${TEST_USERNAME}'
      );
      DELETE FROM scratchpad WHERE user_id = '${TEST_USERNAME}';
      DELETE FROM scratchpad_image WHERE user_id = '${TEST_USERNAME}';
      UPDATE sketch SET canon_variation_id = NULL WHERE user_id = '${TEST_USERNAME}';
      DELETE FROM variation_revision WHERE variation_id IN (
        SELECT variation_id FROM variation WHERE sketch_id IN (
          SELECT sketch_id FROM sketch WHERE user_id = '${TEST_USERNAME}'
        )
      );
      DELETE FROM variation WHERE sketch_id IN (
        SELECT sketch_id FROM sketch WHERE user_id = '${TEST_USERNAME}'
      );
      DELETE FROM sketch WHERE user_id = '${TEST_USERNAME}';
    `);
    console.log(`[CLEANUP] fast wipe done (worker ${WORKER}, manuscript_id=${TEST_MANUSCRIPT_ID})`);
  } catch (error) {
    // A dirty wipe leaves the next test on dirty data: stop here, loudly.
    throw new Error(`[CLEANUP] wipe failed (worker ${WORKER}): ${error.message}`);
  }
}

/**
 * seedNote: insert a note the way the schema is shaped now (NOTE_PLACEMENTS_PLAN.md):
 * the note row has no home — a `sentence_id` becomes a note_sentence row (with
 * `position`, default 'a0'), a `scratchpad_id` a note_scratchpad row. Any other
 * key is a note column (user_id, color, body, priority, task_type, impact,
 * manuscript_id, created_at, completed_at, sketch_id, default_body …). Values are
 * SQL literals: strings are quoted here; pass raw SQL (now(), intervals, NULL)
 * as { sql: '...' }. Returns the new note_id.
 */
function seedNote(row) {
  const lit = (v) => (v === null || v === undefined) ? 'NULL'
    : (v && typeof v === 'object' && 'sql' in v) ? v.sql
    : typeof v === 'number' ? String(v)
    : typeof v === 'boolean' ? (v ? 'true' : 'false')
    : `'${String(v).replace(/'/g, "''")}'`;
  const { sentence_id, scratchpad_id, position, ...cols } = row;
  if (!cols.user_id) cols.user_id = TEST_USERNAME;
  if (!cols.color) cols.color = 'yellow';
  if (!cols.priority) cols.priority = 'none';
  const names = Object.keys(cols);
  let sql = `WITH n AS (INSERT INTO note (${names.join(', ')}) VALUES (${names.map((k) => lit(cols[k])).join(', ')}) RETURNING note_id, user_id)`;
  if (sentence_id) {
    sql += `, ns AS (INSERT INTO note_sentence (note_id, sentence_id, position, origin_sentence_id, created_by)
      SELECT note_id, ${lit(sentence_id)}, ${lit(position || 'a0')}, ${lit(sentence_id)}, user_id FROM n RETURNING note_id)`;
  }
  if (scratchpad_id) {
    sql += `, np AS (INSERT INTO note_scratchpad (note_id, scratchpad_id) SELECT note_id, ${lit(scratchpad_id)} FROM n RETURNING note_id)`;
  }
  sql += ` SELECT note_id FROM n`;
  const id = parseInt(psql(sql).split('\n').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).pop(), 10);
  if (!Number.isFinite(id)) throw new Error('seedNote: no note_id returned');
  return id;
}

/**
 * NUCLEAR reset: wipe sentences + migrations too, then /admin/sync to
 * re-bootstrap from the fixture repo (full re-segmentation server-side).
 * test-all.sh runs this once per worker before the roster; tests only call
 * it themselves if they corrupt the migration.
 */
async function resetTestManuscript() {
  try {
    await cleanupTestNotes();
    if (TEST_MANUSCRIPT_ID > 0) {
      psql(`
        DELETE FROM command_slug WHERE migration_id IN (
          SELECT migration_id FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID}
        );
        DELETE FROM sentence WHERE migration_id IN (
          SELECT migration_id FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID}
        );
        DELETE FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID};
      `);
    }

    const response = await fetch(`${API_BASE_URL}/admin/sync`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SYSTEM_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ manuscript_name: TEST_MANUSCRIPT_NAME })
    });
    if (!response.ok) {
      throw new Error(`admin/sync returned ${response.status}: ${await response.text()}`);
    }

    // Sync runs async in a goroutine; poll for a completed migration.
    TEST_MANUSCRIPT_ID = resolveManuscriptId();
    let done = false;
    for (let i = 0; i < 80 && !done; i++) {
      if (TEST_MANUSCRIPT_ID > 0) {
        const out = psql(`SELECT COUNT(*) FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID} AND status = 'done';`);
        done = /\b[1-9]\d*\b/.test(out);
      } else {
        TEST_MANUSCRIPT_ID = resolveManuscriptId();
      }
      if (!done) await new Promise(r => setTimeout(r, 250));
    }
    if (!done) {
      const status = TEST_MANUSCRIPT_ID > 0
        ? psql(`SELECT string_agg(status || coalesce(': ' || error, ''), ', ') FROM migration WHERE manuscript_id = ${TEST_MANUSCRIPT_ID};`).trim()
        : 'no manuscript row';
      throw new Error(`no done migration 20 s after the sync (worker ${WORKER}, manuscript_id=${TEST_MANUSCRIPT_ID}): ${status}`);
    }
    TEST_URL = `${BASE_URL}/?manuscript_id=${TEST_MANUSCRIPT_ID}`;
    console.log(`[RESET] manuscript re-bootstrapped (worker ${WORKER}, manuscript_id=${TEST_MANUSCRIPT_ID})`);
  } catch (error) {
    // A broken fixture turns into a hundred unrelated red tests: fail here.
    throw new Error(`[RESET] ${error.message}`);
  }
}

/**
 * Login via the API — installs the session cookie into the page's context
 * without driving the login form (the form has its own e2e test:
 * test-login-form.js, which uses loginViaForm below).
 */
async function loginAsTestUser(page) {
  const resp = await page.request.post(`${API_BASE_URL}/login`, {
    data: { username: TEST_USERNAME, password: TEST_PASSWORD },
  });
  if (!resp.ok()) {
    throw new Error(`API login failed (${resp.status()}): ${(await resp.text()).slice(0, 200)}`);
  }
}

/**
 * Login by driving the login page UI — the e2e coverage of the form itself.
 */
async function loginViaForm(page) {
  await page.goto(`${BASE_URL}/login.html`, { waitUntil: 'domcontentloaded' });
  await page.fill('#username', TEST_USERNAME);
  await page.fill('#password', TEST_PASSWORD);
  await page.click('#login-btn');
  // Post-login lands on home.html (HOME_PLAN.md).
  await page.waitForURL(new RegExp(`localhost:${PORT}/home\\.html.*$`), { timeout: 5000, waitUntil: 'commit' });
}

/**
 * Wait until paged.js has completed a pagination pass and sentences exist.
 * Replaces "goto + sleep and hope" (the afterRendered hook in
 * pagedjs-config.js bumps document.body.dataset.paginated).
 */
async function waitForPagination(page, timeout = 30000) {
  await page.waitForFunction(
    () => document.body.dataset.paginated && document.querySelector('.pagedjs_pages .sentence'),
    null, { timeout }
  );
}

/** Snapshot the pagination counter (pair with waitForRepagination). */
async function paginationStamp(page) {
  return page.evaluate(() => document.body.dataset.paginated || '0');
}

/** Wait for a NEW pagination pass after `prev = await paginationStamp()`. */
async function waitForRepagination(page, prev, timeout = 30000) {
  await page.waitForFunction(
    (p) => (document.body.dataset.paginated || '0') !== p,
    prev, { timeout }
  );
}

/**
 * Wipe sessions for the test user. Call between runs that depend on a
 * clean "no last-opened manuscript" state.
 */
async function cleanupTestSessions() {
  try {
    psql(`DELETE FROM session WHERE username = '${TEST_USERNAME}';`);
  } catch (err) {
    console.warn('[CLEANUP] session cleanup warning:', err.message);
  }
}

/**
 * suggestEditor: the modal's left pane opens FORMATTED (2026-08-23) — click
 * it into monospace and hand back the textarea locator. Re-entrant: buttons
 * blur the editor back to formatted, so call again before each typing burst.
 */
async function suggestEditor(page) {
  const fmt = page.locator('#suggestion-modal .sgm-fmt-left');
  try {
    if (await fmt.isVisible()) await fmt.click();
  } catch (e) { /* already mono or detached — fall through to the wait */ }
  await page.waitForSelector('#suggestion-modal .suggestion-modal-textarea', { state: 'visible', timeout: 8000 });
  return page.locator('.suggestion-modal-textarea');
}

/**
 * Guarantee a worker fixture repo (workers >= 2) carries its uniquifying
 * commit — sentence IDs hash (text + ordinal + COMMIT + segmenter), so a
 * repo byte-identical to worker 1's collides on every bootstrap
 * (sentence_pkey). Rewind-style tests (setupBareRemote) can reset PAST the
 * uniquify commit and permanently de-uniquify the copy; call this after
 * any hard reset to put it back. Mirrors tests/provision-workers.sh.
 */
function ensureWorkerUniquified(repoDir) {
  if (WORKER < 2) return;
  const { execSync } = require('child_process');
  const last = execSync(
    `git -C "${repoDir}" log -1 --format=%s -- test.manuscript 2>/dev/null || true`,
    { encoding: 'utf-8' }).trim();
  if (last.includes('worker fixture')) return;
  const fs = require('fs');
  fs.writeFileSync(`${repoDir}/.workerid`, `${WORKER}\n`);
  fs.appendFileSync(`${repoDir}/test.manuscript`, '\n');
  execSync(`git -C "${repoDir}" -c user.name=fixture -c user.email=fixture@dev add .workerid test.manuscript`);
  execSync(`git -C "${repoDir}" -c user.name=fixture -c user.email=fixture@dev commit -q -m "worker fixture ${WORKER} (uniquifies sentence-id commit hash)"`);
  console.log(`[fixture] re-uniquified worker ${WORKER} repo (uniquify commit was lost)`);
}


/**
 * Wait until the pad editor's OWN (ProseMirror) selection is non-empty.
 * The note color buttons read view.state.selection on mousedown and no-op
 * when it's empty; under suite load PM adopts a keyboard selection a beat
 * after the DOM does, so a fixed pause before the click made flaky notes
 * (2026-10-24).
 */
// Waits until the pad editor's selection is non-empty — and, with `text`,
// until it covers exactly that text. ProseMirror reads a keyboard-extended
// selection on 'selectionchange', after the keys: without `text` a test can
// act on a selection that is still growing (one arrow of three).
async function waitForPadSelection(page, timeout = 10000, text = null) {
  await page.waitForFunction((want) => {
    const v = window.WriteSysScratchpad && window.WriteSysScratchpad.view;
    if (!v || v.state.selection.empty) return false;
    if (want == null) return true;
    const s = v.state.selection;
    return v.state.doc.textBetween(s.from, s.to, ' ') === want;
  }, text, { timeout, polling: 100 }); // rAF polling can stall in an idle headless page
}

// Selects `text` (its first occurrence) in the pad editor through
// ProseMirror, once the typed text is in the doc. Tests whose subject is not
// keyboard selection use this: Shift+Arrow / Shift+End selections race the
// editor under suite load (the keys can land before it has focus).
async function selectPadText(page, text, timeout = 10000) {
  await page.waitForFunction((want) => {
    const v = window.WriteSysScratchpad && window.WriteSysScratchpad.view;
    return !!v && v.state.doc.textContent.includes(want);
  }, text, { timeout, polling: 100 });
  await page.evaluate((want) => {
    const view = window.WriteSysScratchpad.view;
    let from = -1;
    view.state.doc.descendants((node, pos) => {
      if (from < 0 && node.isText && node.text.includes(want)) from = pos + node.text.indexOf(want);
    });
    const Sel = view.state.selection.constructor;
    view.dispatch(view.state.tr.setSelection(Sel.create(view.state.doc, from, from + want.length)));
    view.focus();
  }, text);
  await waitForPadSelection(page, timeout, text);
}

// The dev config directory the SERVER runs from — repos live under it
// (<dir>/repos/...). Tests that look into the git repos must use THIS, not
// a hardcoded ~/.config/manuscript-studio-dev: a stack started with
// MANUSCRIPT_STUDIO_DEV_CONFIG_DIR elsewhere keeps its repos there, and the
// three push/role tests failed for weeks "in this environment" for exactly
// that reason (2026-11-25).
const DEV_CONFIG_DIR = process.env.MANUSCRIPT_STUDIO_DEV_CONFIG_DIR
  || path.join(os.homedir(), '.config', 'manuscript-studio-dev');

// A tab panel's frame, taken from its iframe element — never by URL: right
// after the element appears the frame may not have navigated yet, so a
// page.frames() lookup by URL can come back empty (flakes, 2026-11-30).
async function tabFrame(page, iframeSelector, timeout = 15000) {
  const el = await page.waitForSelector(iframeSelector, { timeout });
  return el.contentFrame();
}
const activeBoardFrame = (page, timeout) => tabFrame(page, '#ms-tab-panels iframe[src*="view=board"].active', timeout);

module.exports = {
  DEV_CONFIG_DIR,
  waitForPadSelection,
  selectPadText,
  activeBoardFrame,
  tabFrame,
  suggestEditor,
  ensureWorkerUniquified,
  get TEST_MANUSCRIPT_ID() { return TEST_MANUSCRIPT_ID; },
  TEST_MANUSCRIPT_NAME,
  get TEST_URL() { return TEST_URL; },
  BASE_URL,
  API_BASE_URL,
  TEST_USERNAME,
  TEST_PASSWORD,
  SYSTEM_TOKEN,
  WORKER,
  cleanupTestNotes,
  psql,
  sql,
  // Back-compat alias while individual test files migrate to cleanupTestNotes.
  cleanupTestAnnotations: cleanupTestNotes,
  resetTestManuscript,
  cleanupTestSessions,
  loginAsTestUser,
  loginViaForm,
  seedNote,
  waitForPagination,
  paginationStamp,
  waitForRepagination,
};
