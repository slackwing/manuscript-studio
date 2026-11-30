/**
 * The suggestion modal's contract — the behaviours no other test pinned,
 * written before openModal (681 lines, 29 closures) was split (H5):
 *
 *   1. Opened on a sentence (not on a tour), accepting your edit closes it.
 *   2. A review the server refuses (409: another edit is already accepted)
 *      says so, changes nothing, and keeps the modal.
 *   3. A save the server refuses as stale (409) alerts ONCE, says what to do
 *      in the save status, and keeps the modal (and the text) — closing
 *      works again once saves do.
 *   4. A sentence with only someone else's edit opens ON it, read-only: the
 *      rail selects them, the formatted pane wears the read-only wash and
 *      shows their words.
 *   5. A click on the backdrop closes.
 */
const { execSync } = require('child_process');
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination, TEST_USERNAME, suggestEditor } = require('./test-utils');

// SQL goes in on stdin: no shell quoting to get wrong.
function psql(sql) {
  return execSync('psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -v ON_ERROR_STOP=1',
    { input: sql, encoding: 'utf-8', env: Object.assign({}, process.env, { PGPASSWORD: 'manuscript_dev' }) }).trim();
}
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const until = async (cond, ms) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return cond();
};

const OTHER = 'sgmc-other';

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  let ids = [];
  const clearRows = () => { if (ids.length) psql(`DELETE FROM suggested_change WHERE sentence_id IN (${ids.map(lit).join(',')})`); };
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const alerts = [];
    page.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });

    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    ids = await page.evaluate(() => {
      const map = window.WriteSysRenderer.sentenceMap;
      return Array.from(document.querySelectorAll('.sentence[data-sentence-id]'))
        .map((e) => e.dataset.sentenceId)
        .filter((id, i, a) => a.indexOf(id) === i && (map[id] || '').length > 30 && !/^[&#]/.test(map[id]))
        .slice(3, 6);
    });
    check('three prose sentences to work on', ids.length === 3, JSON.stringify(ids));
    const [A, B, C] = ids;
    clearRows();

    const open = async (sid) => {
      await page.evaluate((s) => window.WriteSysSuggestions.openModal(s), sid);
      await page.waitForSelector('#suggestion-modal', { timeout: 5000 });
    };
    const closed = () => page.waitForSelector('#suggestion-modal', { state: 'detached', timeout: 10000 });
    const review = (sid) => psql(`SELECT coalesce(review_status, 'none') FROM suggested_change WHERE sentence_id = ${lit(sid)} AND user_id = ${lit(TEST_USERNAME)}`);

    // 1. Accept on a directly opened sentence closes the modal.
    await open(A);
    await (await suggestEditor(page)).fill('CONTRACT accept closes.');
    await page.locator('#suggestion-modal .pw-actionrow-left .sgm-accept').click();
    await closed();
    check('opened on a sentence: accepting your edit closes the modal', true);
    check('…and the acceptance is stored', review(A) === 'accepted', review(A));

    // 2. A refused review.
    await page.route('**/api/sentences/*/suggestion/review', (r) => r.fulfill({
      status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'already accepted' }),
    }));
    await open(B);
    await (await suggestEditor(page)).fill('CONTRACT refused review.');
    alerts.length = 0;
    await page.locator('#suggestion-modal .pw-actionrow-left .sgm-accept').click();
    await until(() => alerts.length > 0, 5000);
    check('a 409 on review says another edit is already accepted', alerts.length === 1 && /already accepted/.test(alerts[0]), JSON.stringify(alerts));
    check('…the modal stays, the ✓ not pressed', await page.evaluate(() =>
      !!document.getElementById('suggestion-modal') && !document.querySelector('#suggestion-modal .sgm-accept.pw-on')));
    check('…and nothing was reviewed', review(B) === 'none', review(B));
    await page.unroute('**/api/sentences/*/suggestion/review');
    await page.keyboard.press('Escape');
    await closed();

    // 3. A save refused as stale.
    let puts = 0;
    await page.route('**/api/sentences/*/suggestion', (r) => {
      if (r.request().method() !== 'PUT') return r.continue();
      puts++;
      return r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'stale', code: 'stale' }) });
    });
    await open(B);
    alerts.length = 0;
    await (await suggestEditor(page)).fill('CONTRACT stale save.');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => /manuscript updated/.test((document.querySelector('#suggestion-modal .sn-save') || {}).textContent || ''),
      null, { polling: 100, timeout: 10000 });
    const putsBefore = puts;
    await page.keyboard.press('Escape');
    await until(() => puts > putsBefore, 5000); // the second close tried to save again
    check('a stale save: the status says to copy the text and reload', true);
    check('…alerted exactly once over two closes', alerts.length === 1 && /updated underneath/.test(alerts[0]), JSON.stringify(alerts));
    check('…the modal stays with the text', await page.evaluate(() => {
      const ta = document.querySelector('#suggestion-modal .suggestion-modal-textarea');
      return !!ta && ta.value === 'CONTRACT stale save.';
    }));
    await page.unroute('**/api/sentences/*/suggestion');
    await page.keyboard.press('Escape');
    await closed();
    const savedB = psql(`SELECT text FROM suggested_change WHERE sentence_id = ${lit(B)} AND user_id = ${lit(TEST_USERNAME)}`);
    check('…and closes once saves go through (saved, review reset by the edit)', savedB === 'CONTRACT stale save.' && review(B) === 'none', savedB);

    // 4. Someone else's edit only.
    psql(`INSERT INTO "user" (username, password_hash, role) VALUES (${lit(OTHER)}, '$2a$10$dummy', 'author') ON CONFLICT (username) DO NOTHING`);
    const committedC = await page.evaluate((s) => window.WriteSysRenderer.sentenceMap[s], C);
    psql(`INSERT INTO suggested_change (sentence_id, user_id, text, base_text) VALUES (${lit(C)}, ${lit(OTHER)}, 'CONTRACT someone else wrote this.', ${lit(committedC)})`);
    await page.reload();
    await waitForPagination(page);
    await open(C);
    const other = await page.evaluate((who) => {
      const m = document.getElementById('suggestion-modal');
      const sel = m.querySelector('.pw-rail-left .sn-rail-btn.active');
      const fmt = m.querySelector('.sgm-fmt-left');
      return {
        selected: sel && sel.dataset.key,
        ro: !!fmt && fmt.classList.contains('sgm-fmt-ro'),
        // The formatted panes render inside a shadow tree.
        shows: !!fmt && /someone else wrote this/.test((fmt.shadowRoot || fmt).textContent),
        want: 'u:' + who,
      };
    }, OTHER);
    check('only someone else\'s edit: opens on them, read-only, showing their words',
      other.selected === other.want && other.ro && other.shows, JSON.stringify(other));

    // 5. The backdrop.
    await page.mouse.click(8, 450);
    await closed();
    check('a click on the backdrop closes', true);
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    clearRows();
    psql(`DELETE FROM "user" WHERE username = ${lit(OTHER)}`);
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
