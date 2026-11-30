// Landing page + global search + THE scratchpad modal (HOME_PLAN.md):
// cards render, search finds manuscripts (navigate) and scratchpads (modal),
// only one modal at a time, and #scratchpad=N restores across reload.
// Replaces test-manuscript-picker (the dropdown died with the redesign).
const { chromium } = require('playwright');
const {
  TEST_URL, TEST_MANUSCRIPT_NAME,
  cleanupTestAnnotations, loginAsTestUser,
} = require('./test-utils');

// Cards show the human display name (config slug prettified as fallback).
const DISPLAY_NAME = TEST_MANUSCRIPT_NAME.split('-')
  .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

const HOME_URL = new URL('home.html', TEST_URL).href;

(async () => {
  console.log('=== home page + search + modal ===\n');
  let failed = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) failed++;
  };

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1400, height: 1000 });
  page.on('dialog', async d => { try { await d.accept(); } catch (e) {} });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  const pads = [];

  try {
    await loginAsTestUser(page);
    await page.goto(HOME_URL);
    await page.waitForSelector('.home-section', { timeout: 20000 });

    // --- cards ---
    const cards = await page.evaluate((name) => ({
      sections: document.querySelectorAll('.home-section').length,
      manuscriptCard: !!Array.from(document.querySelectorAll('.card-manuscript .card-title'))
        .find(t => t.textContent === name),
      homeLink: !!document.getElementById('home-link'),
      brandLink: document.getElementById('brand').getAttribute('href'),
    }), DISPLAY_NAME);
    check('five sections render (Points / Manuscripts / Scratchpads / Boards / Notes)', cards.sections === 5, String(cards.sections));
    check('test manuscript card present', cards.manuscriptCard);
    check('no home icon (the Home tab owns that); wordmark links home',
      !cards.homeLink && cards.brandLink === 'home.html');

    // Ghost cards must be SPOTTABLE at rest — the 0.35-alpha fill + pale
    // glyph disappeared against the parchment backdrop.
    const ghost = await page.evaluate(() => {
      const g = document.querySelector('.card-ghost');
      const cs = getComputedStyle(g);
      const alpha = (cs.backgroundColor.match(/rgba?\([^)]*?([\d.]+)\)/) && cs.backgroundColor.startsWith('rgba'))
        ? parseFloat(cs.backgroundColor.split(',')[3]) : 1;
      return { alpha, color: cs.color };
    });
    check('ghost card fill is solid enough to see (alpha ≥ 0.6)', ghost.alpha >= 0.6, JSON.stringify(ghost));

    // --- create pad via + New (opens the modal) ---
    await page.click('.card-ghost[data-ghost="scratchpad"]');
    await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 20000 });
    const pad1 = parseInt(((await page.evaluate(() => location.hash)).match(/=(\d+)/) || [])[1], 10);
    pads.push(pad1);
    await page.fill('#spm-title', 'SearchMe42');
    await page.waitForFunction(() => document.querySelector('#spm-status').textContent !== 'Saved', null, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#spm-status').textContent === 'Saved', null, { timeout: 10000 });
    await page.click('#spm-close');
    await page.waitForSelector('.spm-overlay', { state: 'detached', timeout: 10000 });
    check('modal closes and clears the URL hash',
      await page.evaluate(() => location.hash === ''));
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('.card-scratchpad .card-title'))
        .some(t => t.textContent === 'SearchMe42'), null, { timeout: 10000 });
    check('new pad card appears after close (title saved)', true);
    // The pad card's preview must wear its clamped small-serif style — the
    // class emitted by home.mjs and the rule in home.css drifted apart once
    // (rename fallout) and previews blew up to full-size body text.
    const previewStyle = await page.evaluate(() => {
      const el = document.querySelector('.card-scratchpad .card-sketch');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { size: cs.fontSize, clamp: cs.webkitLineClamp, overflow: cs.overflow };
    });
    check('pad preview styled (12px, clamped)',
      !!previewStyle && previewStyle.size === '12px' && String(previewStyle.clamp) === '6' && previewStyle.overflow === 'hidden',
      JSON.stringify(previewStyle));

    // --- search: manuscript navigates ---
    await page.fill('#gs-input', TEST_MANUSCRIPT_NAME.slice(0, 6));
    await page.waitForSelector('.gs-item', { timeout: 10000 });
    const kinds = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.gs-item .gs-kind')).map(k => k.textContent));
    check('search lists the manuscript', kinds.includes('Book'), kinds.join(','));
    // Result rows are buttons INSIDE #controls — book.css's legacy
    // `#controls button` blue once painted every row as if selected.
    check('result rows are quiet (only .active highlights)', await page.evaluate(() =>
      [...document.querySelectorAll('.gs-item:not(.active)')]
        .every(i => getComputedStyle(i).backgroundColor === 'rgba(0, 0, 0, 0)')));
    await page.click('.gs-item');
    // The link router (tabs.mjs, 2026-09-11) opens the pick as a TAB in the
    // shell — a live panel, never a navigation away from home.html.
    const pickedEl = await page.waitForSelector('#ms-tab-panels iframe[src*="manuscript_id"].active', { timeout: 30000 });
    // From the element: a frame's url() can still read about:blank here.
    const picked = await pickedEl.contentFrame();
    await picked.waitForSelector('.sentence', { timeout: 30000 });
    check('picking a manuscript opens it as a tab (shell URL, live panel)',
      /home\.html/.test(page.url()) && /#tab=m\d+/.test(page.url()), page.url());

    // --- search from the BOOK page (standalone): scratchpad opens the modal here too ---
    await page.goto(TEST_URL);
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await page.fill('#gs-input', 'SearchMe42');
    await page.waitForSelector('.gs-item', { timeout: 10000 });
    await page.click('.gs-item');
    await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 20000 });
    const overBook = await page.evaluate(() => ({
      title: document.querySelector('#spm-title').value,
      overlays: document.querySelectorAll('.spm-overlay').length,
      stillOnBook: /manuscript_id=/.test(location.search),
    }));
    check('scratchpad modal opens OVER the manuscript', overBook.stillOnBook && overBook.title === 'SearchMe42');
    check('exactly one modal', overBook.overlays === 1);

    // --- single-modal invariant: opening another replaces it ---
    const pad2 = await page.evaluate(async () => {
      const r = await fetch('api/scratchpads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') },
        body: JSON.stringify({ title: 'SecondPad' }),
      });
      return (await r.json()).scratchpad_id;
    });
    pads.push(pad2);
    await page.evaluate((id) => window.WriteSysScratchpadModal.open(id), pad2);
    await page.waitForFunction(() =>
      document.querySelector('#spm-title') && document.querySelector('#spm-title').value === 'SecondPad',
      null, { timeout: 15000 });
    const single = await page.evaluate(() => document.querySelectorAll('.spm-overlay').length);
    check('opening another pad replaces the modal (still one)', single === 1);

    // --- hash restore across reload ---
    await page.reload();
    await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 20000 });
    check('reload restores the open pad from #scratchpad=N',
      await page.evaluate(() => document.querySelector('#spm-title').value === 'SecondPad'));

    check('no page errors', errs.length === 0, errs.slice(0, 3).join('; '));
  } finally {
    try {
      const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
      for (const id of pads) {
        await page.evaluate(async ({ id, csrf }) => {
          await fetch(`api/scratchpads/${id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
        }, { id, csrf });
      }
    } catch (e) { /* best effort */ }
    await cleanupTestAnnotations();
    await browser.close();
  }

  console.log(failed === 0 ? '\n✅ Test passed' : `\n❌ ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch(err => { console.error('Test crashed:', err); process.exit(1); });
