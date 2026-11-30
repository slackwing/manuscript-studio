// The margin's note bars ("rainbow bars"): one bar per note on a sentence,
// in the notes' order and colours; a bar click selects the sentence and
// brings THAT note forward — the Nth bar of a repeated colour is the Nth
// note of that colour, not the first; deleting a note takes its bar away.
// (Replaces four rainbow-bar scripts that could not fail.)
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, loginAsTestUser, waitForPagination, cleanupTestNotes, seedNote } = require('./test-utils');

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    await cleanupTestNotes();
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const sid = await page.evaluate(() => document.querySelectorAll('.pagedjs_pages p .sentence[data-sentence-id]')[3].dataset.sentenceId);
    const seed = (color, body, position) => seedNote({ user_id: TEST_USERNAME, color, body, manuscript_id: TEST_MANUSCRIPT_ID, sentence_id: sid, position });
    const y1 = seed('yellow', 'First yellow', 'a1');
    const g = seed('green', 'The green one', 'a2');
    const y2 = seed('yellow', 'Second yellow', 'a3');
    await page.reload();
    await waitForPagination(page);
    await page.waitForSelector(`.rainbow-bar[data-sentence-id="${sid}"]`, { timeout: 10000 });

    const bars = () => page.evaluate((id) => [...document.querySelectorAll(`.rainbow-bar[data-sentence-id="${id}"]`)]
      .map((b) => ({ note: parseInt(b.dataset.annotationId, 10), color: b.dataset.color })), sid);
    const before = await bars();
    check('one bar per note, in the notes’ order and colours', JSON.stringify(before) === JSON.stringify([
      { note: y1, color: 'yellow' }, { note: g, color: 'green' }, { note: y2, color: 'yellow' }]), JSON.stringify(before));

    // The THIRD bar — the second yellow — brings the second yellow forward.
    await page.locator(`.rainbow-bar[data-sentence-id="${sid}"]`).nth(2).click();
    const flashed = await page.waitForSelector(`.sticky-note[data-annotation-id="${y2}"].flash-highlight`, { timeout: 3000 }).then(() => true).catch(() => false);
    check('the second yellow bar brings the second yellow note forward', flashed);
    check('…not the first', !(await page.locator(`.sticky-note[data-annotation-id="${y1}"].flash-highlight`).count()));
    check('the bar click selects its sentence', await page.locator(`.pagedjs_pages .sentence.selected[data-sentence-id="${sid}"]`).count() > 0);

    // Deleting the green note from the margin takes its bar away.
    const trash = page.locator(`.sticky-note[data-annotation-id="${g}"] .note-trash`);
    await trash.click();
    await trash.click();
    await page.waitForFunction((id) => document.querySelectorAll(`.rainbow-bar[data-sentence-id="${id}"]`).length === 2, sid, { timeout: 10000, polling: 100 }).catch(() => {});
    const after = await bars();
    check('deleting a note removes its bar; the others stay in order', JSON.stringify(after) === JSON.stringify([
      { note: y1, color: 'yellow' }, { note: y2, color: 'yellow' }]), JSON.stringify(after));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await cleanupTestNotes().catch(() => {});
    await browser.close();
  }
  if (checks === 0) failed = true; // a test that asserted nothing has not passed
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
