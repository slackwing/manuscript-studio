const { chromium } = require('playwright');
const { TEST_URL, cleanupTestAnnotations, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

(async () => {
  console.log('=== Comprehensive Tags Test ===\n');

  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  // A dialog would be a bug here (the old tag-add JSON-parse alert is gone):
  // accept it so the run continues, and count it.
  let dialogs = 0;
  page.on('dialog', async d => { dialogs++; try { await d.accept(); } catch (e) {} });

  let failed = 0;

  // Every wait below is for the state it means — a response, an element,
  // the note's writes settling — never a timer (principle 12).
  const settled = () => page.evaluate(() => window.WriteSysNoteWidget.settled());
  const selected = (id) => page.waitForFunction((id) => window.WriteSysRenderer.currentSelectedSentenceId === id, id, { timeout: 5000, polling: 100 });
  const realNote = '.sticky-note:not(.uncreated-note)';

  // Add a tag through the note's own tag row: the POST answers, the chip shows.
  async function addTagViaUI(tagName) {
    const newTag = page.locator(`${realNote} .tag-chip.new-tag`).first();
    await newTag.scrollIntoViewIfNeeded();
    await newTag.click({ force: true });
    const input = page.locator(`${realNote} .tag-input`).first();
    await input.waitFor({ timeout: 5000 });
    await input.type(tagName, { delay: 5 });
    const posted = page.waitForResponse(
      (r) => /\/api\/notes\/\d+\/tags$/.test(r.url()) && r.request().method() === 'POST', { timeout: 8000 });
    await input.press('Enter');
    const resp = await posted;
    if (!resp.ok()) throw new Error(`tag "${tagName}": POST answered ${resp.status()}`);
    await page.waitForSelector(`${realNote} .tag-chip[data-tag-name="${tagName}"]`, { timeout: 5000 });
  }

  // Select another sentence, then this one again: the margin re-renders its notes.
  async function refreshSentence(sentenceId) {
    const away = page.locator('.sentence').nth(20);
    const awayId = await away.getAttribute('data-sentence-id');
    await away.click();
    await selected(awayId);
    await page.locator(`.sentence[data-sentence-id="${sentenceId}"]`).first().click();
    await selected(sentenceId);
    await page.waitForSelector(realNote, { timeout: 5000 });
  }

  // A yellow note on the selected sentence, from the uncreated card's
  // palette: the create POST answers and the note replaces the card. (The
  // palette opens on hover; a hover that misses is tried again.)
  async function createYellowAnnotation() {
    for (let attempt = 0; attempt < 3; attempt++) {
      if ((await page.locator(realNote).count()) > 0) return;
      try {
        await page.locator('.sticky-note.uncreated-note .sticky-note-color-circle').first().hover({ force: true });
        await page.waitForSelector('.sticky-note.uncreated-note .sticky-note-palette.visible', { timeout: 2000 });
        const created = page.waitForResponse((r) => /\/api\/notes$/.test(r.url()) && r.request().method() === 'POST', { timeout: 8000 });
        await page.locator('.sticky-note.uncreated-note .color-circle[data-color="yellow"]').first().click({ force: true });
        const resp = await created;
        if (!resp.ok()) throw new Error(`note create answered ${resp.status()}`);
        await page.waitForSelector(realNote, { timeout: 5000 });
        await settled();
        return;
      } catch (e) {
        if (attempt === 2) throw e;
      }
    }
  }

  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.pagedjs_page', { timeout: 30000 });
    await page.waitForSelector('.sentence', { timeout: 5000 });
    await waitForPagination(page);

    console.log('✓ Page loaded\n');

    // ========================================
    // Test 1: Tag added to a yellow annotation is visible
    // ========================================
    console.log('TEST 1: Tag added to a real annotation is rendered after refresh');
    const firstSentence = await page.locator('.sentence').first();
    const sentenceId = await firstSentence.getAttribute('data-sentence-id');
    await firstSentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    await createYellowAnnotation();
    await addTagViaUI('comp-tag-one');
    await refreshSentence(sentenceId);

    // Sentence backgrounds aren't tinted by annotation presence anymore;
    // a yellow annotation surfaces as a yellow rainbow side-bar.
    const yellowBar = await page.locator(`.rainbow-bar[data-sentence-id="${sentenceId}"][data-color="yellow"]`).count();
    const hasTag1 = await page.locator('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="comp-tag-one"]').count();
    if (yellowBar > 0 && hasTag1 > 0) {
      console.log('✓ Yellow annotation has tag "comp-tag-one"\n');
    } else {
      console.log(`✗ Expected yellow bar + tag (yellow bar=${yellowBar}, tag=${hasTag1})\n`);
      failed++;
    }

    // ========================================
    // Test 2: Manual color change from yellow → green keeps the tag
    // ========================================
    console.log('TEST 2: Manual color change persists tag');
    for (let i = 0; i < 3; i++) {
      try {
        await page.locator('.sticky-note:not(.uncreated-note) .sticky-note-color-circle').first().hover({ force: true });
        await page.waitForSelector('.sticky-note:not(.uncreated-note) .sticky-note-palette.visible', { timeout: 2000 });
        await page.locator('.sticky-note:not(.uncreated-note) .color-circle[data-color="green"]').first().click({ force: true });
        await page.waitForSelector(`.rainbow-bar[data-sentence-id="${sentenceId}"][data-color="green"]`, { timeout: 3000 });
        await settled(); // the colour's PUT has answered
        break;
      } catch (e) {
        if (i === 2) throw e;
      }
    }

    const greenBar = await page.locator(`.rainbow-bar[data-sentence-id="${sentenceId}"][data-color="green"]`).count();
    const stillHasTag1 = await page.locator('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="comp-tag-one"]').count();
    if (greenBar > 0 && stillHasTag1 > 0) {
      console.log('✓ Color change yellow → green; tag persists\n');
    } else {
      console.log(`✗ Expected green bar + tag (green bar=${greenBar}, tag=${stillHasTag1})\n`);
      failed++;
    }

    // ========================================
    // Test 3: Remove the single tag — annotation still exists (it has a color)
    // ========================================
    console.log('TEST 3: Remove last tag — annotation still present');
    await page.locator('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="comp-tag-one"] .tag-chip-remove').first().click();
    await page.waitForSelector('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="comp-tag-one"]', { state: 'detached', timeout: 5000 });
    await settled();

    const greenBarStill = await page.locator(`.rainbow-bar[data-sentence-id="${sentenceId}"][data-color="green"]`).count();
    const tagGone = await page.locator('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="comp-tag-one"]').count();
    if (greenBarStill > 0 && tagGone === 0) {
      console.log('✓ Tag removed; annotation persists (green bar)\n');
    } else {
      console.log(`✗ Expected annotation to persist after tag removal (green bar=${greenBarStill}, tag=${tagGone})\n`);
      failed++;
    }

    // ========================================
    // Test 4: Tags persist when navigating between sentences
    // ========================================
    console.log('TEST 4: Tags persist across sentence navigation');

    const thirdSentence = await page.locator('.sentence').nth(2);
    const sentenceId3 = await thirdSentence.getAttribute('data-sentence-id');
    await thirdSentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    await createYellowAnnotation();
    await addTagViaUI('persist-tag');
    await refreshSentence(sentenceId3);

    const onSentence3 = await page.locator('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="persist-tag"]').count();
    if (onSentence3 !== 1) {
      console.log(`✗ Tag should be present on sentence 3 (got ${onSentence3})`);
      failed++;
    }

    // Navigate to another sentence, then back
    const tenth = page.locator('.sentence').nth(10);
    const tenthId = await tenth.getAttribute('data-sentence-id');
    await tenth.click();
    await selected(tenthId);
    await page.locator(`.sentence[data-sentence-id="${sentenceId3}"]`).first().click();
    await selected(sentenceId3);
    await page.waitForSelector('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="persist-tag"]', { timeout: 5000 });

    const onReturn = await page.locator('.sticky-note:not(.uncreated-note) .tag-chip[data-tag-name="persist-tag"]').count();
    if (onReturn === 1) {
      console.log('✓ Tag persists when navigating between sentences\n');
    } else {
      console.log(`✗ Tag should persist after navigation (got ${onReturn})\n`);
      failed++;
    }

    // ========================================
    // Test 5: Multiple tags on one annotation
    // ========================================
    console.log('TEST 5: Multiple tags support');

    const fifthSentence = await page.locator('.sentence').nth(4);
    const sentenceId5 = await fifthSentence.getAttribute('data-sentence-id');
    await fifthSentence.click();
    await page.waitForSelector('.sticky-note.uncreated-note', { timeout: 5000 });

    await createYellowAnnotation();

    // Add three tags via UI. Used to bypass to API for the 2nd+3rd tag
    // because the tag-add response was empty and the JSON parse popped
    // an alert; the API now returns {tags: [...]} so chaining is reliable.
    await addTagViaUI('tag-one');
    await addTagViaUI('tag-two');
    await addTagViaUI('tag-three');
    await refreshSentence(sentenceId5);

    const multiTagCount = await page.locator('.sticky-note:not(.uncreated-note) .tag-chip:not(.new-tag):not(.dim-chip)').count();
    if (multiTagCount === 3) {
      console.log('✓ Multiple tags work\n');
    } else {
      console.log(`✗ Should have 3 tags, got ${multiTagCount}\n`);
      failed++;
    }

    if (dialogs) { console.log(`✗ ${dialogs} unexpected dialog(s)`); failed++; }

    console.log('[CLEANUP] Deleting test annotations...');
    await cleanupTestAnnotations();

    if (failed > 0) {
      console.log(`\n❌ ${failed} assertion(s) failed`);
      process.exit(1);
    } else {
      console.log('\n✅ Comprehensive Tags Test Complete!');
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
