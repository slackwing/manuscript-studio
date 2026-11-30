const { chromium } = require('playwright');
const { TEST_URL, cleanupTestAnnotations, loginAsTestUser, waitForPagination } = require('./test-utils');

(async () => {
  console.log('=== Trash Can Deletion Test ===\n');

  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  page.on('dialog', async d => { try { await d.dismiss(); } catch (e) {} });

  let failed = 0;
  // Waits are for states, never timers (principle 12) — except Test 3,
  // whose subject IS a timer (the confirming state resets after 2 s).
  const settled = () => page.evaluate(() => window.WriteSysNoteWidget.settled());

  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.pagedjs_page', { timeout: 30000 });
    await page.waitForSelector('.sentence', { timeout: 5000 });
    await waitForPagination(page);

    // ===== Test 1: Trash appears inside a real sticky note =====
    console.log('Test 1: Trash appears inside a real sticky note...');
    const firstSentence = await page.locator('.sentence').first();
    const sentenceId = await firstSentence.getAttribute('data-sentence-id');
    await firstSentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    // No trash on uncreated note
    const trashOnUncreated = await page.locator('.sticky-note.uncreated-note .note-trash').count();
    if (trashOnUncreated === 0) {
      console.log('✓ Uncreated note has no trash icon');
    } else {
      console.log(`✗ Uncreated note should have no trash, found ${trashOnUncreated}`);
      failed++;
    }

    // Create yellow annotation (retry hover/click: palette has 200ms mouseleave delay)
    async function createYellow() {
      for (let i = 0; i < 3; i++) {
        try {
          await page.locator('.sticky-note.uncreated-note .sticky-note-color-circle').first().hover({ force: true });
          await page.waitForSelector('.sticky-note.uncreated-note .sticky-note-palette.visible', { timeout: 2000 });
          await page.locator('.sticky-note.uncreated-note .color-circle[data-color="yellow"]').first().click({ force: true });
          await page.waitForSelector('.sticky-note:not(.uncreated-note) .note-trash', { timeout: 5000 });
          await settled();
          return;
        } catch (e) {
          if (i === 2) throw e;
        }
      }
    }
    await createYellow();
    // Park the mouse: the nav row shifted the stack down, leaving the
    // cursor over the fresh uncreated note's circle — its palette would
    // cover the real note's trash.
    await page.mouse.move(5, 5);
    await page.waitForFunction(() => !document.querySelector('.sticky-note-palette.visible'), null, { timeout: 3000, polling: 100 });

    const trashOnReal = await page.locator('.sticky-note:not(.uncreated-note) .note-trash').count();
    if (trashOnReal >= 1) {
      console.log('✓ Trash icon appears on real sticky note');
    } else {
      console.log(`✗ Real sticky note should have trash icon, found ${trashOnReal}`);
      failed++;
    }

    // ===== Test 2: First click enters confirming state =====
    console.log('\nTest 2: First click shows confirmation state...');
    const trash = page.locator('.sticky-note:not(.uncreated-note) .note-trash').first();
    await trash.click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.sticky-note:not(.uncreated-note) .note-trash');
      return !!el && el.classList.contains('confirming');
    }, null, { timeout: 2000, polling: 50 }).catch(() => {});
    const armedAt = Date.now();

    const isConfirming = await trash.evaluate(el => el.classList.contains('confirming'));
    if (isConfirming) {
      console.log('✓ Trash has confirming class after first click');
    } else {
      console.log('✗ Trash should have confirming class after first click');
      failed++;
    }

    // ===== Test 3: Confirming state auto-resets after ~2s =====
    console.log('\nTest 3: Confirming state auto-resets (no deletion) after timeout...');
    await page.waitForFunction(() => {
      const el = document.querySelector('.sticky-note:not(.uncreated-note) .note-trash');
      return !!el && !el.classList.contains('confirming');
    }, null, { timeout: 4000, polling: 100 }).catch(() => {});
    const heldFor = Date.now() - armedAt;
    if (heldFor < 1500) { console.log(`✗ the confirming state should hold ~2 s, cleared after ${heldFor} ms`); failed++; }
    const stillConfirming = await trash.evaluate(el => el.classList.contains('confirming'));
    // Sentences no longer carry .highlight-{color} as a passive default;
    // the annotation's continued existence is signalled by the surviving
    // real sticky note (and its rainbow side-bar).
    const noteCountAfterTimeout = await page.locator('.sticky-note:not(.uncreated-note)').count();
    if (!stillConfirming && noteCountAfterTimeout > 0) {
      console.log('✓ Confirming cleared after timeout; annotation preserved');
    } else {
      console.log(`✗ Expected confirming cleared & annotation preserved (confirming=${stillConfirming}, notes=${noteCountAfterTimeout})`);
      failed++;
    }

    // ===== Test 4: Two rapid clicks actually delete =====
    console.log('\nTest 4: Two clicks delete the annotation...');
    const deleted = page.waitForResponse((r) => /\/api\/notes\/\d+$/.test(r.url()) && r.request().method() === 'DELETE', { timeout: 8000 });
    await trash.click();
    await trash.click();
    await deleted;
    await page.waitForSelector('.sticky-note:not(.uncreated-note)', { state: 'detached', timeout: 5000 }).catch(() => {});

    const realNoteCount = await page.locator('.sticky-note:not(.uncreated-note)').count();
    if (realNoteCount === 0) {
      console.log('✓ Annotation deleted after second trash click');
    } else {
      console.log(`✗ Annotation should be gone (realNotes=${realNoteCount})`);
      failed++;
    }

    // ===== Test 5: Clicking same color again doesn't toggle/delete =====
    console.log('\nTest 5: Clicking same color on a real note does not toggle/delete...');
    const secondSentence = await page.locator('.sentence').nth(1);
    const secondSentenceId = await secondSentence.getAttribute('data-sentence-id');
    await secondSentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    // Create blue (retry as palette visibility can be flaky)
    let madeBlue = false;
    for (let i = 0; i < 3; i++) {
      try {
        await page.locator('.sticky-note.uncreated-note .sticky-note-color-circle').first().hover({ force: true });
        await page.waitForSelector('.sticky-note.uncreated-note .sticky-note-palette.visible', { timeout: 2000 });
        await page.locator('.sticky-note.uncreated-note .color-circle[data-color="blue"]').first().click({ force: true });
        await page.waitForSelector('.sticky-note:not(.uncreated-note).color-blue', { timeout: 5000 });
        await settled();
        madeBlue = true;
        break;
      } catch (e) {
        if (i === 2) throw e;
      }
    }

    // Blue annotation is signalled by the .color-blue sticky note (already
    // waited for above) and a blue rainbow side-bar.
    const blueBar = await page.locator(`.rainbow-bar[data-sentence-id="${secondSentenceId}"][data-color="blue"]`).count();
    if (blueBar === 0) {
      console.log('✗ Blue rainbow bar should be present');
      failed++;
    }

    // The palette on a real note excludes the current color, so we can't
    // click blue again from inside — but the palette excluding the current
    // color is the very mechanism that prevents toggle. Verify that.
    await page.locator('.sticky-note:not(.uncreated-note) .sticky-note-color-circle').first().hover({ force: true });
    await page.waitForSelector('.sticky-note:not(.uncreated-note) .sticky-note-palette.visible', { timeout: 3000 });
    const palette = await page.locator('.sticky-note:not(.uncreated-note) .sticky-note-palette .color-circle[data-color="blue"]').count();
    if (palette === 0) {
      console.log('✓ Current color (blue) excluded from palette — no toggle possible');
    } else {
      console.log(`✗ Current color should be excluded from palette, found ${palette}`);
      failed++;
    }

    const stillBlueBar = await page.locator(`.rainbow-bar[data-sentence-id="${secondSentenceId}"][data-color="blue"]`).count();
    if (stillBlueBar > 0) {
      console.log('✓ Blue annotation still present (bar)');
    } else {
      console.log('✗ Blue annotation should still be present');
      failed++;
    }

    await cleanupTestAnnotations();

    if (failed > 0) {
      console.log(`\n❌ ${failed} assertion(s) failed`);
      process.exit(1);
    } else {
      console.log('\n✅ All Trash Deletion Tests Passed!');
    }
  } catch (error) {
    console.error('\n❌ Test failed:', error.message);
    console.error(error.stack);
    await cleanupTestAnnotations();
    process.exit(1);
  } finally {
    await browser.close();
  }
})();
