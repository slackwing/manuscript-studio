/**
 * Two-click "complete" flow on an annotation:
 *   first click → green confirming state, annotation still present
 *   second click → annotation disappears from the DOM and rainbow bars update
 *   — and the reader STAYS PUT: no jump to another annotated sentence, even
 *   when one exists (owner's call, 2026-10-09; it used to scroll there).
 */

const { chromium } = require('playwright');
const { TEST_URL, cleanupTestAnnotations, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

(async () => {
  console.log('=== Complete-Annotation Test ===\n');

  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1400, height: 900 });

  let failed = false;
  function assert(cond, msg) {
    if (cond) console.log(`✓ ${msg}`);
    else { console.log(`✗ ${msg}`); failed = true; }
  }

  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.pagedjs_page', { timeout: 30000 });
    await page.waitForSelector('.sentence', { timeout: 10000 });
    await waitForPagination(page);

    // Another annotated sentence further on — completing the last note here
    // used to jump to it.
    const farId = await page.evaluate(async () => {
      const ids = [...new Set([...document.querySelectorAll('.pagedjs_pages .sentence[data-sentence-id]')]
        .map((el) => el.dataset.sentenceId))];
      const sid = ids[Math.min(ids.length - 1, 40)];
      const r = await fetch('api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
          'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') || '' },
        credentials: 'same-origin',
        body: JSON.stringify({ sentence_id: sid, color: 'blue', body: 'far note', priority: 'none', flagged: false }),
      });
      return r.ok ? sid : null;
    });
    assert(!!farId, `A second annotated sentence exists further on (${farId})`);
    await page.reload();
    await waitForPagination(page);

    await page.locator('.sentence').first().click();
    await page.waitForSelector('.sticky-note.uncreated-note.first-uncreated', { timeout: 5000 });
    const firstId = await page.locator('.sentence').first().evaluate((el) => el.dataset.sentenceId);

    const colorCircle = page.locator('.sticky-note.uncreated-note.first-uncreated .sticky-note-color-circle');
    await colorCircle.hover();
    await page.waitForSelector('.sticky-note.uncreated-note.first-uncreated .sticky-note-palette.visible', { timeout: 5000 });
    await page.locator('.sticky-note.uncreated-note.first-uncreated .sticky-note-palette .color-circle[data-color="yellow"]').click();
    await page.waitForSelector('.sticky-note:not(.uncreated-note)', { timeout: 5000 });
    await page.evaluate(() => window.WriteSysNoteWidget.settled());

    const realNotesBefore = await page.locator('.sticky-note:not(.uncreated-note)').count();
    assert(realNotesBefore === 1, `One real annotation created (got ${realNotesBefore})`);

    const rainbowBarsBefore = await page.locator('.rainbow-bar').count();

    // Only TASKS (task-category type) can be completed: untyped/non-task notes show
    // no checkmark.
    const check = page.locator('.sticky-note:not(.uncreated-note) .complete-check');
    const hiddenBefore = await check.evaluate(el => getComputedStyle(el).display === 'none');
    assert(hiddenBefore, 'Complete button hidden while the note is untyped');
    await page.locator('.sticky-note:not(.uncreated-note) .dim-chip.dim-type').click();
    await page.waitForSelector('.dim-pop button[data-v="write"]');
    await page.locator('.dim-pop button[data-v="write"]').click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.sticky-note:not(.uncreated-note) .complete-check');
      return el && getComputedStyle(el).display !== 'none';
    });
    assert(true, 'Picking a task-category type reveals the complete button');
    const noteId = await page.locator('.sticky-note:not(.uncreated-note)').first()
      .evaluate(el => el.dataset.noteId || el.dataset.annotationId);

    // The SCORING STAR (yellow, slot 6 — one slot gap after the checkmark):
    // typed points live here now, fully independent of completion.
    const star = page.locator('.sticky-note:not(.uncreated-note) .points-star');
    const starVisible = await star.evaluate(el => getComputedStyle(el).display !== 'none');
    assert(starVisible, 'Star appears for tasks alongside the checkmark');
    const layout = await page.evaluate(() => {
      const row = document.querySelector('.sticky-note:not(.uncreated-note) .priority-flag-chips').getBoundingClientRect();
      const st = document.querySelector('.sticky-note:not(.uncreated-note) .points-star').getBoundingClientRect();
      const ck = document.querySelector('.sticky-note:not(.uncreated-note) .complete-check').getBoundingClientRect();
      const tr = document.querySelector('.sticky-note:not(.uncreated-note) .note-trash').getBoundingClientRect();
      // 26px circles at a FIXED 6px gap (book.css column-gap) — the same
      // pitch on any note width.
      const pitch = 26 + 6;
      const kids = [...document.querySelector('.sticky-note:not(.uncreated-note) .priority-flag-chips').children]
        .filter((c) => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0);
      const gaps = kids.slice(1).map((k, i) => k.getBoundingClientRect().left - kids[i].getBoundingClientRect().right);
      return { checkAfterStar: ck.left - st.left, pitch, trashRightGap: Math.round(row.right - tr.right), minGap: Math.min(...gaps) };
    });
    assert(Math.abs(layout.checkAfterStar - layout.pitch) <= 1,
      `Check sits one 8-grid slot after the star (${layout.checkAfterStar.toFixed(1)} vs pitch ${layout.pitch.toFixed(1)})`);
    assert(Math.abs(layout.trashRightGap) <= 1, `Trash pinned to the far right (gap ${layout.trashRightGap})`);
    assert(layout.minGap >= 5.5, `The bottom-row circles never touch (min gap ${layout.minGap.toFixed(1)}px)`);

    await star.click();
    const scoring = await star.evaluate(el => el.classList.contains('scoring'));
    assert(scoring, 'First click arms the star (scoring state)');
    // A stale first digit ("9") expires after the 1s window, then "1"+"5"
    // within the window reads as 15, shown in place of the star.
    await page.keyboard.press('9');
    // The one sleep left here, on purpose: its subject IS a timer (the
    // digit window closes after 1 s, with nothing in the DOM to wait for).
    await page.waitForTimeout(1200);
    await page.keyboard.press('1');
    await page.keyboard.press('5');
    const shown = await star.evaluate(el => (el.querySelector('.points-entry') || {}).textContent || '');
    assert(shown === '15', `Typed points shown in place of the star (got "${shown}")`);
    await page.keyboard.press('Enter');
    const psq = require('./test-utils').sql;
    // Poll the row the score writes (principle 12: a state, not a timer).
    const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) { if (fn()) return; } };
    await until(() => psq(`SELECT count(*) FROM point_event WHERE note_id=${parseInt(noteId, 10)}`) === '1');
    const ev1 = psq(`SELECT points FROM point_event WHERE note_id=${parseInt(noteId, 10)} ORDER BY point_event_id`);
    assert(ev1 === '15', `First point_event recorded (got "${ev1}")`);
    const notDone = psq(`SELECT completed_at IS NULL FROM note WHERE note_id=${parseInt(noteId, 10)}`);
    assert(notDone === 't', 'Scoring did NOT complete the task');

    // Score AGAIN — points are repeatable events.
    await star.click();
    await page.keyboard.press('7');
    await page.keyboard.press('Enter');
    await until(() => psq(`SELECT count(*) FROM point_event WHERE note_id=${parseInt(noteId, 10)}`) === '2');
    const evs = psq(`SELECT string_agg(points::text, ',' ORDER BY point_event_id) FROM point_event WHERE note_id=${parseInt(noteId, 10)}`);
    assert(evs === '15,7', `Second scoring appended (got "${evs}")`);

    // BLOCKED is an independent flag now — toggling it does not affect
    // task-ness or the other affordances.
    await page.locator('.sticky-note:not(.uncreated-note) .blocked-chip').click();
    await page.evaluate(() => window.WriteSysNoteWidget.settled());
    const stillTask = await page.evaluate(() => {
      const q = (sel) => getComputedStyle(document.querySelector(`.sticky-note:not(.uncreated-note) ${sel}`)).display !== 'none';
      return q('.complete-check') && q('.points-star');
    });
    assert(stillTask, 'Blocked is independent — star + check stay');
    await page.locator('.sticky-note:not(.uncreated-note) .blocked-chip').click();
    await page.evaluate(() => window.WriteSysNoteWidget.settled());

    // Completion is its own act: plain two-click green checkmark.
    await check.click();
    const confirming = await check.evaluate(el => el.classList.contains('confirming'));
    assert(confirming, 'First click puts complete button into confirming state');
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await check.click();

    await page.waitForSelector('.sticky-note.uncreated-note.first-uncreated', { timeout: 5000 });
    await page.waitForFunction(() => !document.querySelector('.sticky-note:not(.uncreated-note)'), null, { timeout: 5000, polling: 100 }).catch(() => {});

    const stay = await page.evaluate(() => ({
      scrollY: window.scrollY,
      current: window.WriteSysNotes && window.WriteSysNotes.currentSentenceId,
    }));
    assert(stay.current === firstId && Math.abs(stay.scrollY - scrollBefore) < 2,
      `Completing stays put — same sentence, no scroll (sentence ${stay.current} vs ${firstId}, scrollY ${scrollBefore} → ${stay.scrollY})`);

    const realNotesAfter = await page.locator('.sticky-note:not(.uncreated-note)').count();
    assert(realNotesAfter === 0, `Annotation disappeared after completion (got ${realNotesAfter})`);

    const rainbowBarsAfter = await page.locator('.rainbow-bar').count();
    assert(rainbowBarsAfter !== rainbowBarsBefore || rainbowBarsBefore === 0,
      `Rainbow bars updated (before=${rainbowBarsBefore}, after=${rainbowBarsAfter})`);

    // Completion time landed; the point events survive independently.
    const row = require('./test-utils').sql(`SELECT (completed_at IS NOT NULL), (SELECT SUM(points) FROM point_event WHERE note_id=${parseInt(noteId, 10)}) FROM note WHERE note_id=${parseInt(noteId, 10)}`);
    assert(row === 't|22', `completed_at stored + events sum 22 (got "${row}")`);

    // Completion must persist after reload.
    await page.reload();
    await page.waitForSelector('.pagedjs_page', { timeout: 30000 });
    await page.waitForSelector('.sentence', { timeout: 10000 });
    await waitForPagination(page);
    await page.locator('.sentence').first().click();
    await page.waitForSelector('.sticky-note.uncreated-note.first-uncreated', { timeout: 5000 });
    const realNotesAfterReload = await page.locator('.sticky-note:not(.uncreated-note)').count();
    assert(realNotesAfterReload === 0, `Annotation stays completed after reload (got ${realNotesAfterReload})`);

  } catch (e) {
    console.log(`✗ Test errored: ${e.message}`);
    failed = true;
  } finally {
    await browser.close();
    await cleanupTestAnnotations();
  }

  if (failed) {
    console.log('\n❌ Test failed');
    process.exit(1);
  }
  console.log('\n✅ Test passed');
})().catch(err => {
  console.error('Unhandled error:', err);
  process.exit(1);
});
