// Landing "Notes" section (NOTES_PLAN.md Phase 3): a note the user owns shows as
// a card in the Notes grid with its color + body + context.
const { chromium } = require('playwright');
const { TEST_URL, cleanupTestNotes, loginAsTestUser, seedNote } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;
const OUT = '/tmp/claude-1000/-home-slackwing--config-my/8ba4eaee-57a9-43f6-8b98-5a406662b25a/scratchpad';
const psql = require('./test-utils').sql; // the tests' one SQL helper

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  page.on('dialog', d => d.accept());
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };

  await cleanupTestNotes();
  await loginAsTestUser(page);

  // Seed a scratchpad + a scratchpad note directly (independent of the editor).
  const padId = psql(`INSERT INTO scratchpad (user_id, title, doc, schema_version) VALUES ('test','My Pad', json_build_object('type','doc','content', json_build_array())::jsonb, 1) RETURNING scratchpad_id`).trim().split('\n').filter(x => /^\d+$/.test(x)).pop();
  seedNote({ user_id: 'test', color: 'orange', body: 'A landing-grid note.', priority: 'should', task_type: 'write', scratchpad_id: padId });

  await page.goto(HOME_URL);
  await page.waitForSelector('.home-section');
  await page.waitForTimeout(400);

  // A "Notes" section exists.
  const headings = await page.locator('.home-section-head h2').allTextContents();
  check('Notes section present on the landing page', headings.some(h => /notes/i.test(h)), headings.join(','));

  // A note in the grid IS the live note component (2026-11-29): textarea,
  // chips, controls — the same element the margin and the modal show.
  const card = page.locator('.note-tile').first();
  check('a note tile is rendered', await page.locator('.note-tile').count() >= 1);
  check('the tile mounts THE note component — live (a textarea, the type chip, the colour circle), not a variant',
    await card.locator('.sticky-note:not(.sticky-note-readonly) textarea.note-input').count() === 1
    && await card.locator('.sticky-note .dim-type').count() === 1
    && await card.locator('.sticky-note .sticky-note-color-circle').count() === 1);
  const bodyText = await card.locator('.note-input').inputValue().catch(() => '');
  check('tile shows the note body', /landing-grid note/.test(bodyText), bodyText.trim());
  const isOrange = await card.evaluate(el => el.classList.contains('color-orange') && !!el.querySelector('.sticky-note.color-orange')).catch(() => false);
  check('tile wears the note color (orange)', isOrange);
  const ctx = await card.locator('.note-tile-ctx').textContent().catch(() => '');
  check('tile caption shows the scratchpad context', /My Pad/.test(ctx), ctx.trim());
  const dims = await card.locator('.sticky-note').evaluate(el => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
  check('the note is at least a square (its width is its minimum height)', dims.w === 232 && dims.h >= dims.w, JSON.stringify(dims));
  // Component-owned typography (notes/note-widget.css): ONE line-height
  // everywhere.
  const lh = await card.locator('.note-input').evaluate(el => getComputedStyle(el).lineHeight);
  check('tile body wears the component line-height (21.6px = 1.2 × 18px)', lh === '21.6px', lh);

  await page.screenshot({ path: `${OUT}/home-notes.png` });

  // ---- All-notes view: search filters (shared criteria row + literal text) ----
  seedNote({ user_id: 'test', color: 'blue', body: 'Come back to this scene.', priority: 'can', task_type: 'hone', scratchpad_id: padId });
  await page.goto(new URL('home.html?view=notes', HOME_URL).href);
  await page.waitForSelector('.nf-bar');
  check('filter bar shows the shared criteria chips',
    await page.locator('#nf-crit .dim-type').count() === 1
    && await page.locator('#nf-crit .blocked-chip').count() === 1
    && await page.locator('#nf-crit .dr-tag-input').count() === 1);
  await page.waitForSelector('.note-tile');
  const before = await page.locator('.note-tile').count();
  check('both notes listed unfiltered', before >= 2, String(before));
  // literal text: "Come back" matches, "Come on back" would not
  await page.locator('#nf-text').fill('Come back');
  await page.waitForFunction(() => document.querySelectorAll('.note-tile').length === 1, null, { timeout: 5000 });
  check('literal text search narrows to the matching note',
    /Come back/.test(await page.locator('.note-tile .note-input').first().inputValue()));
  await page.locator('#nf-text').fill('Come on back');
  await page.waitForFunction(() => document.querySelectorAll('.note-tile').length === 0, null, { timeout: 5000 });
  check('literal match only — "Come on back" matches nothing',
    await page.locator('.home-empty').textContent().then(t => /No matching/.test(t)));
  await page.locator('#nf-text').fill('');
  // color filter via the shared dot: pick blue
  await page.locator('#nf-crit .color-dot-solo').click();
  await page.locator('#nf-crit .dot-palette .dot-option[data-color="blue"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.note-tile').length === 1, null, { timeout: 5000 });
  check('color chip filters to the blue note',
    await page.locator('.note-tile').evaluate(el => el.classList.contains('color-blue')));

  // ---- Completed notes: shown in All notes (marked done), hidden from the
  // landing grid (2026-09-09; filters later). ----
  seedNote({ user_id: 'test', color: 'green', body: 'A finished thought.', priority: 'can', scratchpad_id: padId, completed_at: { sql: 'NOW()' } });
  await page.goto(new URL('home.html?view=notes', HOME_URL).href);
  await page.waitForSelector('.note-tile');
  const doneCard = page.locator('.note-tile.note-done');
  check('All notes lists the completed note', await doneCard.count() === 1);
  check('completed card wears the done marker',
    /A finished thought/.test(await doneCard.locator('.note-input').inputValue().catch(() => '')));
  await page.goto(HOME_URL);
  await page.waitForSelector('.note-tile');
  check('landing grid hides the completed note',
    await page.locator('.note-tile.note-done').count() === 0
    && !(await page.locator('body').innerText()).includes('A finished thought'));

  // ---- A long note grows with its text: a tile is built before it is
  // placed, and measuring it then clipped every note at four lines. ----
  seedNote({ user_id: 'test', color: 'purple', body: Array.from({ length: 14 }, (_, i) => `long line ${i}`).join('\n'), scratchpad_id: padId });
  await page.goto(HOME_URL);
  await page.waitForSelector('.note-tile.color-purple .note-input');
  const fit = await page.waitForFunction(() => {
    const ta = document.querySelector('.note-tile.color-purple .note-input');
    return ta && ta.scrollHeight > 200 && ta.clientHeight >= ta.scrollHeight - 1 && { client: ta.clientHeight, scroll: ta.scrollHeight };
  }, null, { timeout: 5000, polling: 100 }).then((h) => h.jsonValue()).catch(() => null);
  check('a long note shows all its lines (the tile grows, nothing clipped)', !!fit, JSON.stringify(fit));

  // cleanup
  psql(`DELETE FROM note WHERE note_id IN (SELECT note_id FROM note_scratchpad WHERE scratchpad_id=${padId}); DELETE FROM scratchpad WHERE scratchpad_id=${padId};`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
