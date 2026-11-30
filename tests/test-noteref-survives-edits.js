// DATA-LOSS REGRESSION: NoteRefView had no update() — ProseMirror recreated
// it on any nearby redraw and destroy() soft-deleted the note WHILE ITS REF
// WAS STILL IN THE DOC. Notes died silently every time you typed in the same
// paragraph as a ref. Pins: heavy same-paragraph editing + pad reopen never
// deletes the note; deleting the ref via its trash still does.
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, cleanupTestNotes, loginAsTestUser, waitForPadSelection } = require('./test-utils');
const { execSync } = require('child_process');
const HOME_URL = new URL('home.html', TEST_URL).href;
const psql = (sql) => execSync(
  `PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`,
  { encoding: 'utf-8' }).trim();

(async () => {
  await cleanupTestNotes();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.on('dialog', d => d.accept());
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };

  await loginAsTestUser(page);
  await page.goto(HOME_URL);
  await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]'); await page.click('.card-ghost[data-ghost="scratchpad"]');
  await page.waitForSelector('.spm-overlay .ProseMirror');
  const pm = page.locator('.spm-editor .ProseMirror');
  await pm.click();
  await page.keyboard.type('alpha KEEPME omega');
  // Select "KEEPME" in the editor itself: keystroke-built selections race
  // the editor under suite load, and the selection is not what's tested.
  await page.waitForFunction(() => window.WriteSysScratchpad && window.WriteSysScratchpad.view
    && window.WriteSysScratchpad.view.state.doc.textContent.includes('alpha KEEPME omega'), null, { timeout: 10000, polling: 100 });
  await page.evaluate(() => {
    const view = window.WriteSysScratchpad.view;
    let from = -1;
    view.state.doc.descendants((node, pos) => {
      if (from < 0 && node.isText && node.text.includes('KEEPME')) from = pos + node.text.indexOf('KEEPME');
    });
    const Sel = view.state.selection.constructor;
    view.dispatch(view.state.tr.setSelection(Sel.create(view.state.doc, from, from + 'KEEPME'.length)));
    view.focus();
  });
  await waitForPadSelection(page, 10000, 'KEEPME');
  await page.locator('.sn-note-colorbar .sn-note-colorbtn').first().click();
  await page.waitForTimeout(800);
  const box = await page.locator('.spm-editor').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 30); // close float
  // Wait for the ref to actually land — under parallel suite load the
  // fixed 800ms above isn't always enough (the dataset read crashed).
  await page.waitForSelector('.sn-note-ref', { timeout: 15000 });
  const noteId = await page.evaluate(() => parseInt(document.querySelector('.sn-note-ref').dataset.noteId, 10));
  const alive = () => psql(`SELECT deleted_at IS NULL FROM note WHERE note_id=${noteId}`);
  check('note created', alive() === 't', `id=${noteId}`);

  // HEAVY editing in the ref's paragraph — the killer scenario.
  await page.keyboard.press('Control+End');
  for (let round = 0; round < 3; round++) {
    await page.keyboard.type(` edit${round} in the same paragraph`);
    await page.waitForTimeout(300);
    await page.keyboard.press('Home');
    await page.keyboard.type('pre. ');
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(1500); // let doc save
  check('note SURVIVES same-paragraph editing', alive() === 't');

  // Reopen the pad (normalize-at-open, full redraw) — still alive.
  const padId = await page.evaluate(() => window.WriteSysScratchpad.scratchpadId);
  await page.click('#spm-close');
  await page.waitForSelector('.spm-overlay', { state: 'detached' });
  await page.evaluate((id) => window.WriteSysScratchpadModal.open(id), padId);
  await page.waitForSelector('.sn-note-ref', { timeout: 10000 });
  await page.waitForTimeout(1000);
  check('note SURVIVES pad reopen', alive() === 't');

  // Intentional delete via the ref's trash still works (two-click confirm).
  await page.locator('.sn-note-ref').hover();
  await page.locator('.sn-note-ref .sn-note-ref-trash').click({ force: true });
  await page.waitForTimeout(250);
  await page.locator('.sn-note-ref .sn-note-ref-trash').click({ force: true });
  await page.waitForTimeout(800);
  check('trash delete still soft-deletes', alive() === 'f');

  await cleanupTestNotes();
  console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('Test crashed:', e); process.exit(1); });
