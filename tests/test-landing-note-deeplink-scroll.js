// REGRESSION: clicking a note card on the landing page must open its
// scratchpad AND actually land on the note — even while sketch widgets are
// still loading/growing during the scroll (API latency is injected to force
// that). Broke once when a shared scroll hold kept re-arming with a stale base
// during widget builds, yanking the settle-scroll back to the top.
const { chromium } = require('playwright');
const { TEST_URL, cleanupTestNotes, loginAsTestUser, waitForPadSelection } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;

const LATENCY_MS = 300; // widgets must straggle in while the settle-scroll runs

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('dialog', d => d.accept());
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };

  await cleanupTestNotes();
  await loginAsTestUser(page);
  const posted = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/notes$/.test(r.url())) posted.push(r.postData()); });
  await page.goto(HOME_URL);
  await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]'); await page.click('.card-ghost[data-ghost="scratchpad"]');
  await page.waitForSelector('.spm-overlay .ProseMirror');
  await page.locator('.spm-editor .ProseMirror').click();

  // Long pad: prose + sketches WITH TEXT above the note, so on reopen the
  // widgets mount async and grow, shifting the note's position while the
  // deep-link scroll is settling. Note goes near the BOTTOM.
  const focusEnd = () => page.evaluate(() => {
    const view = window.WriteSysScratchpad.view;
    const sc = view.state.schema;
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, sc.nodes.paragraph.create()));
    const Sel = view.state.selection.constructor;
    view.dispatch(view.state.tr.setSelection(Sel.near(view.state.doc.resolve(view.state.doc.content.size), -1)));
    view.focus();
  });
  for (let k = 0; k < 3; k++) {
    await focusEnd();
    await page.keyboard.type(`Section ${k} of the deep-link scroll pad. `);
    await page.keyboard.press('Enter');
    await page.evaluate(async () => {
      const ed = window.WriteSysScratchpad;
      const ctx = await ed.insertSketch();
      await ed.variationApi.saveText(ctx.variation.variation_id,
        Array.from({ length: 40 }, (_, i) => `Widget filler line ${i}.`).join('\n\n'));
    });
  }
  await focusEnd();
  for (let i = 0; i < 6; i++) { await page.keyboard.type(`Closing prose paragraph ${i} before the note. `); await page.keyboard.press('Enter'); }
  await page.keyboard.type('DEEPLINK TARGET note text lives here at the bottom. ');
  await page.waitForFunction(() => /DEEPLINK TARGET note text lives here/.test(window.WriteSysScratchpad.view.state.doc.textContent), null, { timeout: 5000, polling: 100 });

  // Note on "TARGET" (bottom of the pad).
  const noteId = await page.evaluate(async () => {
    const view = window.WriteSysScratchpad.view;
    let found = null;
    view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text.includes('TARGET')) found = { from: pos + node.text.indexOf('TARGET'), to: pos + node.text.indexOf('TARGET') + 6 };
    });
    const Sel = view.state.selection.constructor;
    view.dispatch(view.state.tr.setSelection(Sel.create(view.state.doc, found.from, found.to)));
    view.focus();
    return null;
  }).then(async () => {
    await waitForPadSelection(page);
    const created = page.waitForResponse((r) => /\/api\/notes$/.test(r.url()) && r.request().method() === 'POST', { timeout: 8000 });
    await page.locator('.sn-note-colorbar .sn-note-colorbtn').first().click();
    const made = await (await created).json();
    await page.waitForSelector(`.spm-editor .ProseMirror .sn-note-ref[data-note-id="${made.note_id}"]`, { timeout: 5000 });
    return made.note_id;
  });
  check('note created at the bottom of a long pad', !!noteId, `noteId=${noteId}`);

  // Close the float (click inside the editor) then the pad; wait for saves.
  const ebox = await page.locator('.spm-editor').boundingBox();
  await page.mouse.click(ebox.x + ebox.width / 2, ebox.y + 40);
  await page.click('#spm-close'); // the close flushes the pad's save before the overlay goes
  await page.waitForSelector('.spm-overlay', { state: 'detached', timeout: 10000 });

  // Landing again, WITH latency so widget loads straggle during the settle.
  await page.route('**/api/**', async (route) => {
    await new Promise(r => setTimeout(r, LATENCY_MS));
    await route.continue();
  });
  await page.goto(HOME_URL);
  const card = page.locator(`.note-tile[data-note-id="${noteId}"]`);
  await card.waitFor({ timeout: 10000 });
  check('note card appears on the landing page', true);

  await card.locator('.note-tile-ctx').click(); // the caption opens the modal (the note itself is live)
  // Since 2026-11-25 a note card opens the note MODAL; its pad tile opens
  // the pad at the note (NOTE_UI_PLAN.md §7).
  await page.waitForSelector('.nm-overlay .nm-note .note-input', { timeout: 15000 });
  const tile = await page.waitForSelector('.nm-overlay .nm-card-pad', { timeout: 15000 }).catch(async () => {
    const p = await page.evaluate(async (id) => { const out = []; for (let i = 0; i < 4; i++) { const r = await fetch(`api/notes/${id}/placements`); out.push({ status: r.status, body: (await r.text()).slice(0, 160), t: Date.now() % 100000 }); await new Promise((res) => setTimeout(res, 700)); } out.push({ dbnote: await (await fetch(`api/notes/${id}`)).text() }); return out; }, noteId);
    console.log('   no pad tile; placements over 2s:', JSON.stringify(p).slice(0, 900), '| POST bodies:', JSON.stringify(posted).slice(0, 200));
    return null;
  });
  if (!tile) throw new Error('no pad tile in the note modal');
  await page.click('.nm-overlay .nm-card-pad');
  await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 15000 });

  // The settle-scroll retries while widgets load; give it the full window,
  // then require the note ref to sit INSIDE the visible editor viewport.
  const landed = await page.waitForFunction((nid) => {
    const host = document.querySelector('.spm-editor');
    const ref = document.querySelector(`.sn-note-ref[data-note-id="${nid}"]`);
    if (!host || !ref) return false;
    const h = host.getBoundingClientRect();
    const r = ref.getBoundingClientRect();
    return r.top >= h.top && r.bottom <= h.bottom;
  }, noteId, { timeout: 15000, polling: 100 }).then(() => true).catch(() => false); // rAF polling stalls in idle headless pages
  check('deep link scrolls TO the note (ref inside the viewport)', landed);

  // And it STAYS there: no late widget build may yank the view away — once
  // every sketch widget has loaded (none still says "loading…").
  await page.waitForFunction(() => {
    const ws = [...document.querySelectorAll('.spm-editor .sn-widget')];
    return ws.length >= 3 && ws.every((w) => !/loading…/.test((w.querySelector('.sn-status') || {}).textContent || ''));
  }, null, { timeout: 15000, polling: 100 });
  await page.evaluate(() => new Promise((res) => setTimeout(res, 0))); // let their load handlers run
  const stillThere = await page.evaluate((nid) => {
    const host = document.querySelector('.spm-editor');
    const ref = document.querySelector(`.sn-note-ref[data-note-id="${nid}"]`);
    if (!host || !ref) return false;
    const h = host.getBoundingClientRect();
    const r = ref.getBoundingClientRect();
    return r.top >= h.top && r.bottom <= h.bottom;
  }, noteId);
  check('view stays on the note after widgets finish loading', stillThere);

  await cleanupTestNotes();
  console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('Test crashed:', e); process.exit(1); });
