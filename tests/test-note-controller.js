// One note behaviour on every surface (CLAUDE.md N15; notes review F7):
// the margin, the note modal and a pad bind the SAME component — and must
// behave the same when the server refuses a change: the note keeps what the
// server has, shows it is not saved, and no alert interrupts the writer.
// An accepted change lands. Failures are injected with page.route.
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, loginAsTestUser, waitForPagination, cleanupTestNotes, seedNote } = require('./test-utils');
const psql = (sql) => execSync(
  `PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`,
  { encoding: 'utf8' }).trim();
const HOME_URL = new URL('home.html', TEST_URL).href;

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const until = async (fn, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v || Date.now() > end) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const col = (id, c) => psql(`SELECT ${c} FROM note WHERE note_id = ${id}`).trim();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    let dialogs = 0;
    page.on('dialog', (d) => { dialogs++; d.accept(); });
    await cleanupTestNotes();
    await loginAsTestUser(page);

    const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"injected"}' });
    // The contract, on whatever surface `noteSel` finds the note.
    const contract = async (surface, id, noteSel) => {
      const note = () => page.locator(noteSel(id)).first();
      // a refused recolour
      dialogs = 0;
      await page.route(`**/api/notes/${id}`, fail);
      await note().evaluate((el) => el.querySelector('.color-circle[data-color="green"]').click());
      check(`${surface}: a refused recolour shows the note not saved`, !!(await until(async () => (await page.locator(`${noteSel(id)}.save-failed`).count()) > 0)));
      check(`${surface}: …and the note keeps the colour the server has`, await until(async () => /\bcolor-yellow\b/.test(await note().getAttribute('class'))), await note().getAttribute('class'));
      check(`${surface}: …the server is unchanged`, col(id, 'color') === 'yellow', col(id, 'color'));
      check(`${surface}: …and nothing alerted`, dialogs === 0, String(dialogs));
      await page.unroute(`**/api/notes/${id}`, fail);
      // a refused completion
      dialogs = 0;
      await page.route(`**/api/notes/${id}/complete`, fail);
      const box = note().locator('.complete-check');
      await box.click();
      await box.click();
      check(`${surface}: a refused completion keeps the note, shown not saved`, !!(await until(async () => (await page.locator(`${noteSel(id)}.save-failed`).count()) > 0)));
      check(`${surface}: …the note is not completed on the server`, col(id, 'completed_at IS NULL') === 't');
      check(`${surface}: …and nothing alerted`, dialogs === 0, String(dialogs));
      await page.unroute(`**/api/notes/${id}/complete`, fail);
      // an accepted recolour
      await note().evaluate((el) => el.querySelector('.color-circle[data-color="green"]').click());
      check(`${surface}: an accepted recolour lands`, await until(() => col(id, 'color') === 'green'), col(id, 'color'));
      check(`${surface}: …and shows`, await until(async () => /\bcolor-green\b/.test(await note().getAttribute('class') || '')));
    };
    const task = { color: 'yellow', priority: 'can', task_type: 'write' };

    // ---- the margin ----
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const sid = await page.evaluate(() => document.querySelectorAll('.pagedjs_pages p .sentence[data-sentence-id]')[2].dataset.sentenceId);
    const m = seedNote({ user_id: TEST_USERNAME, body: 'Margin task.', manuscript_id: TEST_MANUSCRIPT_ID, sentence_id: sid, ...task });
    await page.reload();
    await waitForPagination(page);
    await page.locator(`.pagedjs_pages .sentence[data-sentence-id="${sid}"]`).first().click();
    await page.waitForSelector(`#sticky-notes-container .sticky-note[data-note-id="${m}"]`, { timeout: 10000 });
    await contract('margin', m, (id) => `#sticky-notes-container .sticky-note[data-note-id="${id}"]`);

    // ---- the note modal ----
    const n = seedNote({ user_id: TEST_USERNAME, body: 'Modal task.', ...task });
    await page.goto(HOME_URL);
    await page.waitForFunction(() => window.WriteSysNoteModal, null, { timeout: 10000, polling: 100 });
    await page.evaluate((id) => window.WriteSysNoteModal.open(id), n);
    await page.waitForSelector(`.nm-overlay .sticky-note[data-note-id="${n}"]`, { timeout: 10000 });
    await contract('note modal', n, (id) => `.nm-overlay .sticky-note[data-note-id="${id}"]`);
    await page.keyboard.press('Escape');

    // ---- a pad: a block note (made in the pad, then given a task type) ----
    await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]', { timeout: 10000 });
    await page.click('.card-ghost[data-ghost="scratchpad"]');
    await page.waitForSelector('.spm-overlay .ProseMirror');
    await page.locator('.spm-editor .ProseMirror').click();
    await page.keyboard.type('Prose before the note.');
    await page.keyboard.press('Enter');
    await page.locator('.sn-note-colorbar .sn-note-colorbtn.color-yellow').click();
    const blockSel = '.sn-note-block .sticky-note';
    await page.waitForSelector(blockSel, { timeout: 8000 });
    const p = parseInt(await page.locator(blockSel).first().getAttribute('data-note-id'), 10);
    await page.waitForFunction(() => /^Saved$/.test(document.getElementById('spm-status').textContent.trim()), null, { timeout: 15000, polling: 100 });
    psql(`UPDATE note SET priority = 'can', task_type = 'write' WHERE note_id = ${p}`);
    await page.reload();
    await page.waitForSelector(`${blockSel}[data-note-id="${p}"] .complete-check`, { timeout: 15000 });
    await contract('pad', p, (id) => `.sn-note-block .sticky-note[data-note-id="${id}"]`);
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await cleanupTestNotes().catch(() => {});
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
