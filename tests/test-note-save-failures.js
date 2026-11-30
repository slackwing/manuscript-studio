// A note never loses a change silently. When a write fails, the note shows it
// (.save-failed) and the next attempt sends it again; nothing leaves the
// screen unless the server agreed. Covers the landing tiles (mountLiveNote /
// apiHandlers), the grey creator (buildUncreatedNote), the book margin
// (notes.js), the All-notes filter, and a popover opened over the note modal.
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, loginAsTestUser, waitForPagination, cleanupTestNotes, seedNote } = require('./test-utils');
const { execSync } = require('child_process');
// Bare values (-At), not psql's table.
const psql = (sql) => execSync(`PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8' }).trim();

const HOME = new URL('home.html', TEST_URL).href;
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 150));
  }
};
const bodyOf = (id) => psql(`SELECT coalesce(body, '') FROM note WHERE note_id = ${id}`).trim();

(async () => {
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    await cleanupTestNotes();
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('dialog', (d) => d.accept());
    await loginAsTestUser(page);

    const a = seedNote({ user_id: TEST_USERNAME, color: 'yellow', body: 'Original text.' });
    const b = seedNote({ user_id: TEST_USERNAME, color: 'green', body: 'Delete me.' });
    await page.goto(new URL('home.html?view=notes', HOME).href);
    await page.waitForSelector(`.note-tile[data-note-id="${a}"] .note-input`);

    // ---- a failed text save is shown, and the next blur sends it again ----
    const failPut = (id) => (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    const putA = failPut(a);
    await page.route(`**/api/notes/${a}`, putA);
    const taA = page.locator(`.note-tile[data-note-id="${a}"] .note-input`);
    await taA.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' More.');
    await taA.evaluate((el) => el.blur());
    const shown = await until(() => page.locator(`.note-tile[data-note-id="${a}"] .sticky-note.save-failed`).count());
    check('a failed text save marks the tile’s note', shown === 1);
    check('…and the server still has the old text', bodyOf(a) === 'Original text.', bodyOf(a));
    await page.unroute(`**/api/notes/${a}`, putA);
    await taA.focus();
    await taA.evaluate((el) => el.blur());
    const saved = await until(() => bodyOf(a) === 'Original text. More.');
    check('the next blur (no new typing) saves the text', saved, bodyOf(a));
    check('…and clears the mark', await until(async () => (await page.locator(`.note-tile[data-note-id="${a}"] .sticky-note.save-failed`).count()) === 0));

    // ---- a failed delete keeps the tile ----
    const failDelete = (route) => (route.request().method() === 'DELETE' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    await page.route(`**/api/notes/${b}`, failDelete);
    const trashB = page.locator(`.note-tile[data-note-id="${b}"] .note-trash`);
    await trashB.click(); await trashB.click();
    await until(() => page.locator(`.note-tile[data-note-id="${b}"] .sticky-note.save-failed`).count());
    check('a failed delete leaves the tile in place, marked', (await page.locator(`.note-tile[data-note-id="${b}"]`).count()) === 1
      && (await page.locator(`.note-tile[data-note-id="${b}"] .sticky-note.save-failed`).count()) === 1);
    await page.unroute(`**/api/notes/${b}`, failDelete);
    await trashB.click(); await trashB.click();
    check('a delete the server accepts removes the tile', await until(async () => (await page.locator(`.note-tile[data-note-id="${b}"]`).count()) === 0));
    check('…and the note is deleted', await until(() => psql(`SELECT deleted_at IS NOT NULL FROM note WHERE note_id = ${b}`).trim() === 't'));

    // ---- All-notes filter: tiles stay wired, the creator stays, gone stays gone ----
    await page.fill('#nf-text', 'e');
    await page.waitForTimeout(200);
    check('after a filter change the deleted note does not come back', (await page.locator(`.note-tile[data-note-id="${b}"]`).count()) === 0);
    check('after a filter change the creator is still there', (await page.locator('[data-note-grid] .uncreated-note').count()) === 1);
    await page.locator(`.note-tile[data-note-id="${a}"] .note-tile-ctx`).click();
    check('after a filter change a caption still opens the modal', !!(await page.waitForSelector('.nm-overlay .nm-note', { timeout: 5000 }).catch(() => null)));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 }).catch(() => {});
    await page.fill('#nf-text', '');
    await page.waitForTimeout(200);

    // ---- the creator: a failed create is shown and the next keystroke retries ----
    const failCreate = (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    await page.route('**/api/notes', failCreate);
    const ghost = page.locator('[data-note-grid] .uncreated-note .note-input');
    await page.hover('[data-note-grid] .uncreated-note');
    await ghost.focus();
    await page.keyboard.type('Q');
    check('a failed create marks the creator', !!(await until(() => page.locator('[data-note-grid] .uncreated-note.save-failed').count())));
    await page.unroute('**/api/notes', failCreate);
    await page.keyboard.type('z');
    const made = await until(() => psql(`SELECT count(*) FROM note WHERE user_id = '${TEST_USERNAME}' AND body LIKE 'Qz%' AND deleted_at IS NULL`).trim() === '1');
    check('the next keystroke creates the note with everything typed', made, psql(`SELECT string_agg(coalesce(body,'∅'), ' | ') FROM note WHERE user_id = '${TEST_USERNAME}' AND deleted_at IS NULL`));
    check('…and opens it in the modal', !!(await page.waitForSelector('.nm-overlay .nm-note', { timeout: 10000 }).catch(() => null)));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 }).catch(() => {});

    // ---- a popover opened from the note modal on a board sits above it ----
    const board = await page.evaluate(async () => window.WriteSysHome.api('api/boards', { method: 'POST', body: JSON.stringify({ name: 'Popover board' }) }));
    await page.evaluate((id) => window.WriteSysTabs.openBoard(id, 'Popover board'), board.board_id);
    await page.waitForSelector('#ms-tab-panels iframe[src*="view=board"].active', { timeout: 15000 });
    const frame = page.frames().find((f) => f.url().includes('view=board'));
    await frame.waitForSelector(`.board-page .note-tile[data-note-id="${a}"]`, { timeout: 20000 });
    await frame.evaluate((id) => document.querySelector(`.board-page .note-tile[data-note-id="${id}"] .note-tile-ctx`).click(), a);
    await frame.waitForSelector('.nm-overlay .nm-note .dim-type', { timeout: 10000 });
    await frame.locator('.nm-overlay .nm-note .dim-type').first().click();
    await frame.waitForSelector('.note-linkpop', { timeout: 5000 });
    const onTop = await frame.evaluate(() => {
      const pop = document.querySelector('.note-linkpop');
      const r = pop.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
      return !!(hit && pop.contains(hit));
    });
    check('a chip menu opened from the note modal on a board is above the modal (clickable)', onTop);
    await page.keyboard.press('Escape');
    await page.evaluate(async (id) => { await window.WriteSysHome.api(`api/boards/${id}`, { method: 'DELETE' }); await window.WriteSysTabs.close('board', id); }, board.board_id);
    await page.evaluate(() => { try { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); } catch (e) {} });

    // ---- the book margin: a failed save is shown and retried; a recolour sends only the colour ----
    await cleanupTestNotes();
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const sid = await page.evaluate(() => document.querySelectorAll('.pagedjs_pages p .sentence[data-sentence-id]')[3].dataset.sentenceId);
    const m = seedNote({ user_id: TEST_USERNAME, color: 'yellow', body: 'Margin note.', manuscript_id: TEST_MANUSCRIPT_ID, sentence_id: sid });
    await page.reload();
    await waitForPagination(page);
    await page.locator(`.pagedjs_pages .sentence[data-sentence-id="${sid}"]`).first().click();
    const mta = page.locator(`.sticky-note[data-annotation-id="${m}"] .note-input`);
    await mta.waitFor({ timeout: 10000 });
    const putM = failPut(m);
    await page.route(`**/api/notes/${m}`, putM);
    await mta.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Edited.');
    await mta.evaluate((el) => el.blur());
    check('a failed margin save marks the note', !!(await until(() => page.locator(`.sticky-note[data-annotation-id="${m}"].save-failed`).count())));
    await page.evaluate(() => window.WriteSysNotes.renderStickyNotes());
    const afterRender = await page.locator(`.sticky-note[data-annotation-id="${m}"] .note-input`).inputValue().catch(() => null);
    check('a re-render keeps the unsaved text and the mark', afterRender === 'Margin note. Edited.'
      && (await page.locator(`.sticky-note[data-annotation-id="${m}"].save-failed`).count()) === 1, JSON.stringify(afterRender));
    await page.unroute(`**/api/notes/${m}`, putM);
    await mta.focus();
    await mta.evaluate((el) => el.blur());
    check('the next blur saves the margin text', await until(() => bodyOf(m) === 'Margin note. Edited.'), bodyOf(m));

    let recolourBody = null;
    const onReq = (req) => { if (req.method() === 'PUT' && req.url().endsWith(`/api/notes/${m}`)) recolourBody = req.postDataJSON(); };
    page.on('request', onReq);
    await page.evaluate((id) => document.querySelector(`.sticky-note[data-annotation-id="${id}"] .color-circle[data-color="green"]`).click(), m);
    await until(() => recolourBody);
    page.off('request', onReq);
    check('a margin recolour sends only the colour (a manager may recolour a note whose text is not theirs)',
      !!recolourBody && JSON.stringify(Object.keys(recolourBody)) === '["color"]', JSON.stringify(recolourBody));
    check('…and it lands', await until(() => psql(`SELECT color FROM note WHERE note_id = ${m}`).trim() === 'green'));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await cleanupTestNotes().catch(() => {});
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
