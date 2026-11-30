/**
 * Regression: deleting an annotation must not block creating a new one on
 * the same sentence. Guards against the unique constraint ignoring
 * soft-deletes (deleted_at).
 */

const { chromium } = require('playwright');
const { TEST_URL, cleanupTestAnnotations, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

// Waits are for states, never timers (principle 12).
async function addNoteByColor(page, color) {
  const uncreated = page.locator('.sticky-note.uncreated-note').first();
  await uncreated.hover();
  await uncreated.locator('.sticky-note-color-circle').first().hover();
  await uncreated.locator('.sticky-note-palette.visible').waitFor({ timeout: 3000 });
  const created = page.waitForResponse((r) => /\/api\/notes$/.test(r.url()) && r.request().method() === 'POST', { timeout: 8000 });
  await uncreated.locator(`.color-circle[data-color="${color}"]`).first().click();
  await created.catch(() => {}); // the test inspects what happened, failures included
  await page.evaluate(() => window.WriteSysNoteWidget.settled());
}

async function deleteFirstRealNote(page) {
  const note = page.locator('.sticky-note:not(.uncreated-note)').first();
  await note.hover();
  const trash = note.locator('.note-trash');
  // First click shows confirming state, second actually deletes.
  await trash.click();
  await page.waitForFunction(() => !!document.querySelector('.sticky-note:not(.uncreated-note) .note-trash.confirming'), null, { timeout: 2000, polling: 50 });
  const deleted = page.waitForResponse((r) => /\/api\/notes\/\d+$/.test(r.url()) && r.request().method() === 'DELETE', { timeout: 8000 });
  await trash.click();
  await deleted;
  await page.waitForFunction(() => !document.querySelector('.sticky-note:not(.uncreated-note)'), null, { timeout: 5000, polling: 100 }).catch(() => {});
}

(async () => {
  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const errors = [];
  const alerts = [];

  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('dialog', async dialog => {
    alerts.push(dialog.message());
    console.log('ALERT:', dialog.message());
    await dialog.dismiss().catch(() => {});
  });

  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await waitForPagination(page);

    console.log('=== Test: Delete annotation and create new one ===\n');

    const sentenceId = await page.evaluate(() => {
      return document.querySelector('.sentence').dataset.sentenceId;
    });
    console.log('1. Selected sentence:', sentenceId);

    const sentence = page.locator(`.sentence[data-sentence-id="${sentenceId}"]`).first();
    await sentence.scrollIntoViewIfNeeded();
    await sentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    await addNoteByColor(page, 'yellow');

    const hasYellow = await page.evaluate((sid) => {
      const sent = document.querySelector(`.sentence[data-sentence-id="${sid}"]`);
      return sent?.classList.contains('highlight-yellow');
    }, sentenceId);
    console.log('2. Created yellow annotation:', hasYellow);

    if (!hasYellow) {
      console.log('FAILED: Could not create initial yellow annotation');
      if (alerts.length) console.log('   Alerts:', alerts);
      await browser.close();
      await cleanupTestAnnotations();
      process.exit(1);
    }

    console.log('3. Deleting annotation via trash icon (2 clicks)...');
    await deleteFirstRealNote(page);

    const yellowRemoved = await page.evaluate((sid) => {
      const sent = document.querySelector(`.sentence[data-sentence-id="${sid}"]`);
      return !sent?.classList.contains('highlight-yellow');
    }, sentenceId);
    console.log('   Yellow highlight removed:', yellowRemoved);

    if (!yellowRemoved) {
      console.log('FAILED: Could not delete annotation');
      await browser.close();
      await cleanupTestAnnotations();
      process.exit(1);
    }

    errors.length = 0;
    alerts.length = 0;

    // Deselect first by clicking the grey app background — re-clicking a
    // still-selected sentence would open the suggested-edit modal instead.
    await page.locator('#app-container').click({ position: { x: 5, y: 5 } });
    await page.waitForFunction(() => !document.querySelector('.sentence.selected'), null, { timeout: 3000, polling: 100 });
    await sentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    console.log('4. Creating NEW green annotation on the same sentence...');
    await addNoteByColor(page, 'green');

    const hasGreen = await page.evaluate((sid) => {
      const sent = document.querySelector(`.sentence[data-sentence-id="${sid}"]`);
      return sent?.classList.contains('highlight-green');
    }, sentenceId);
    console.log('5. New green annotation created:', hasGreen);

    if (errors.length > 0) {
      console.log('\nConsole errors:');
      errors.forEach(e => console.log('  ', e.substring(0, 200)));
    }
    if (alerts.length > 0) {
      console.log('\nAlert dialogs:');
      alerts.forEach(a => console.log('  ', a));
    }

    await browser.close();
    await cleanupTestAnnotations();

    if (!hasGreen || alerts.length > 0) {
      console.log('\nTEST FAILED: Cannot create new annotation after deleting old one');
      console.log('   This suggests the unique constraint does not account for soft deletes (deleted_at)');
      process.exit(1);
    } else {
      console.log('\nTEST PASSED: Can create new annotation after deleting old one');
    }
  } catch (error) {
    console.error('\nTest error:', error);
    await browser.close().catch(() => {});
    await cleanupTestAnnotations();
    process.exit(1);
  }
})();
