// A change made to a note on one surface reaches every other surface in the
// same document AT ONCE — no reload (notes review F11: views learned about a
// note's changes only through a full reload). Three cases the reload hid:
//   1. the daily board: scoring a task on its tile puts the gold check on it;
//   2. the landing: scoring a note on its tile grows today's points column;
//   3. the note modal: text typed in the modal shows on the tile behind it,
//      while the modal is still open.
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, cleanupTestNotes, loginAsTestUser, seedNote, sql } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;

let failed = false;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed = true;
};

// Poll a page condition without reloading (rAF stalls in idle headless
// pages — hence the explicit interval).
const within = (page, fn, arg, ms = 5000) => page.waitForFunction(fn, arg, { timeout: ms, polling: 100 }).then(() => true, () => false);

// Score a note through its own star: click arms it, digits, Enter submits.
async function scoreOnTile(page, tile, points) {
  await tile.locator('.points-star').click();
  await page.keyboard.type(String(points));
  await page.keyboard.press('Enter');
}

// Lit squares across the whole grid (one per point; a big day carries
// into its neighbours, so count them all).
const litSquares = (page) => page.evaluate(() => document.querySelectorAll('#points-grid .gos-cell.is-lit').length);

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const U = TEST_USERNAME;
  const M = TEST_MANUSCRIPT_ID;
  try {
    await cleanupTestNotes();
    sql(`DELETE FROM daily_rule WHERE user_id='${U}'`);
    // Tasks from three days ago: eligible for today's daily board, and the
    // landing's recent notes.
    for (let i = 1; i <= 3; i++) {
      seedNote({ user_id: U, color: 'yellow', body: `Live task ${i}`, priority: 'can', task_type: 'write', manuscript_id: M,
        created_at: { sql: "now() - interval '3 days'" }, updated_at: { sql: `now() - interval '${i} minutes'` } });
    }

    await loginAsTestUser(page);

    // --- 1. daily board ---
    await page.goto(`${HOME_URL}?view=daily&manuscript_id=${M}`);
    await page.waitForSelector('.note-tile .points-star', { timeout: 15000 });
    const dailyTile = page.locator('.note-tile').first();
    const dailyId = await dailyTile.getAttribute('data-note-id');
    check('daily: the tile starts without the check', (await dailyTile.locator('.daily-check').count()) === 0);
    await scoreOnTile(page, dailyTile, 3);
    const gold = await within(page, (id) => {
      const t = document.querySelector(`.note-tile[data-note-id="${id}"]`);
      return !!(t && t.classList.contains('daily-done') && t.querySelector('.daily-check svg'));
    }, dailyId);
    const events = sql(`SELECT count(*) FROM point_event WHERE note_id = ${Number(dailyId)}`);
    check('daily: the score was recorded', events === '1', `events=${events}`);
    check('daily: scoring on the tile puts the gold check on it, without a reload', gold);

    // --- 2. landing points grid ---
    await page.goto(HOME_URL);
    await page.waitForSelector('#points-grid .gos-col.is-today', { timeout: 15000 });
    await page.waitForSelector('.note-tile .points-star', { timeout: 15000 });
    const before = await litSquares(page);
    const landingTile = page.locator('.note-tile').first();
    await scoreOnTile(page, landingTile, 2);
    const grew = await within(page, (n) => document.querySelectorAll('#points-grid .gos-cell.is-lit').length === n, before + 2);
    check('landing: scoring on a tile lights two more squares in the points grid, without a reload', grew,
      `lit ${before} → ${await litSquares(page)}`);

    // --- 3. modal → the tile behind ---
    await page.goto(HOME_URL);
    await page.waitForSelector('.note-tile .note-tile-ctx', { timeout: 15000 });
    const tile = page.locator('.note-tile').first();
    const id = await tile.getAttribute('data-note-id');
    await tile.locator('.note-tile-ctx').click();
    await page.waitForSelector('.nm-overlay .nm-note .note-input', { timeout: 10000 });
    const ta = page.locator('.nm-overlay .nm-note .note-input');
    await ta.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' — edited in the modal');
    // The save lands (debounced); then the tile behind must show it.
    const want = await ta.inputValue();
    const savedOk = await (async () => {
      for (let i = 0; i < 50; i++) {
        if (sql(`SELECT body FROM note WHERE note_id = ${Number(id)}`) === want) return true;
        await new Promise((res) => setTimeout(res, 100)); // polling the DB, not the page
      }
      return false;
    })();
    check('modal: the edit was saved', savedOk);
    const behind = await within(page, ({ id, want }) => {
      const t = document.querySelector(`#home-root .note-tile[data-note-id="${id}"] .note-input`);
      return !!t && t.value === want;
    }, { id, want });
    check('modal: the tile behind shows the edit while the modal is open', behind,
      await page.evaluate((id) => (document.querySelector(`#home-root .note-tile[data-note-id="${id}"] .note-input`) || {}).value, id));
    check('modal: still open', (await page.locator('.nm-overlay').count()) === 1);
  } catch (e) {
    console.error('Test crashed:', e);
    failed = true;
  } finally {
    await browser.close();
    await cleanupTestNotes();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
