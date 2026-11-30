/**
 * Rainbow bars update live when an annotation is deleted. Bars only show
 * when a sentence has multiple annotations (single-color = solid highlight),
 * so create two of different colors and delete one.
 */

const { chromium } = require('playwright');
const { TEST_URL, cleanupTestAnnotations, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

(async () => {
  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  let failed = 0;
  // Waits are for states, never timers (principle 12).
  const settled = () => page.evaluate(() => window.WriteSysNoteWidget.settled());
  const realNotes = () => page.locator('.sticky-note:not(.uncreated-note)').count();

  try {
    console.log('=== Testing Rainbow Bars Update ===\n');

    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForLoadState('networkidle');
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await waitForPagination(page);

    const sentenceId = await page.evaluate(() => {
      return document.querySelector('.sentence').dataset.sentenceId;
    });
    console.log(`1. Using dynamically-discovered sentence: ${sentenceId}`);

    const sentence = page.locator(`.sentence[data-sentence-id="${sentenceId}"]`).first();
    await sentence.scrollIntoViewIfNeeded();

    console.log('2. Clicking sentence to open sticky notes...');
    await sentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    async function addNote(color) {
      const before = await realNotes();
      const uncreated = page.locator('.sticky-note.uncreated-note').first();
      await uncreated.hover();
      await uncreated.locator('.sticky-note-color-circle').first().hover();
      await uncreated.locator('.sticky-note-palette.visible').waitFor({ timeout: 3000 });
      const created = page.waitForResponse((r) => /\/api\/notes$/.test(r.url()) && r.request().method() === 'POST', { timeout: 8000 });
      await uncreated.locator(`.color-circle[data-color="${color}"]`).first().click();
      await created;
      await page.waitForFunction((n) => document.querySelectorAll('.sticky-note:not(.uncreated-note)').length > n, before, { timeout: 5000, polling: 100 });
      await settled();
    }

    console.log('3. Creating yellow annotation...');
    await addNote('yellow');
    console.log('4. Creating blue annotation...');
    await addNote('blue');

    // Deselect first via grey app background — re-clicking the same selected
    // sentence would open the suggested-edit modal.
    await page.locator('#app-container').click({ position: { x: 5, y: 5 } });
    await page.waitForFunction(() => !document.querySelector('.sentence.selected'), null, { timeout: 3000, polling: 100 });
    await sentence.click();
    await page.waitForFunction(() => document.querySelectorAll('.sticky-note:not(.uncreated-note)').length >= 2, null, { timeout: 5000, polling: 100 });

    const barsBefore = await page.locator('.rainbow-bar').count();
    console.log(`5. Rainbow bars BEFORE deletion: ${barsBefore}`);
    if (barsBefore < 1) {
      console.log('   FAIL: Expected at least one rainbow bar after creating two notes.');
      failed++;
    }

    const firstNote = page.locator('.sticky-note:not(.uncreated-note)').first();
    await firstNote.hover();

    const trash = firstNote.locator('.note-trash');
    const trashCount = await trash.count();
    if (trashCount === 0) {
      console.log('   FAIL: No trash icon found on real sticky note.');
      failed++;
    } else {
      console.log('6. Clicking trash (1st click: confirm)...');
      await trash.click();
      await page.waitForFunction(() => !!document.querySelector('.sticky-note:not(.uncreated-note) .note-trash.confirming'), null, { timeout: 2000, polling: 50 });
      console.log('7. Clicking trash (2nd click: delete)...');
      const deleted = page.waitForResponse((r) => /\/api\/notes\/\d+$/.test(r.url()) && r.request().method() === 'DELETE', { timeout: 8000 });
      await trash.click();
      await deleted;
      await page.waitForFunction((n) => document.querySelectorAll('.rainbow-bar').length !== n, barsBefore, { timeout: 5000, polling: 100 }).catch(() => {});

      const barsAfter = await page.locator('.rainbow-bar').count();
      console.log(`8. Rainbow bars AFTER deletion: ${barsAfter}`);

      if (barsAfter !== barsBefore) {
        console.log(`   PASS: Rainbow bars changed (${barsBefore} -> ${barsAfter}).`);
      } else {
        console.log(`   FAIL: Rainbow bars did not change (still ${barsBefore}).`);
        failed++;
      }

      await page.screenshot({
        path: 'tests/screenshots/rainbow-bars-after-delete.png',
        fullPage: true
      });
    }

    console.log('\n=== Test Complete ===');
  } catch (error) {
    console.error('Error:', error);
    try {
      await page.screenshot({ path: 'tests/screenshots/rainbow-bars-error.png', fullPage: true });
    } catch (_) {}
    failed++;
  } finally {
    await browser.close();
    await cleanupTestAnnotations();
    process.exit(failed > 0 ? 1 : 0);
  }
})();
