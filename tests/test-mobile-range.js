// Phone (2026-11-28): the margin affordances work without a gutter or a
// shift key — the single-select stack sits on screen over the page's own
// margin, and a LONG-PRESS on a second sentence ranges from the selected one
// (the shift-click of touch), with the full stack (copy / sketch / trash).
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('=== phone: range selection by long-press ===\n');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let failed = 0;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
  await loginAsTestUser(page);
  await page.goto(TEST_URL);
  await waitForPagination(page);
  const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('.pagedjs_pages p .sentence[data-sentence-id]')].filter((s) => s.textContent.trim().length > 30).map((s) => s.dataset.sentenceId))]);
  const a = ids[6], b = ids[9];
  const spanA = page.locator(`.pagedjs_pages .sentence[data-sentence-id="${a}"]`).first();
  await spanA.scrollIntoViewIfNeeded();
  await spanA.tap();
  await page.waitForSelector('.range-stack', { timeout: 8000 });
  const single = await page.evaluate(() => { const s = document.querySelector('.range-stack').getBoundingClientRect(); return { left: Math.round(s.left), right: Math.round(s.right), buttons: document.querySelectorAll('.range-stack .range-trash').length, onScreen: s.left >= 0 && s.right <= innerWidth }; });
  check('a tap selects a sentence and its stack sits ON SCREEN over the page margin', single.onScreen && single.buttons >= 1, JSON.stringify(single));

  // Long-press a later sentence: the range a..b, full stack.
  const box = await page.locator(`.pagedjs_pages .sentence[data-sentence-id="${b}"]`).first().boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const x = box.x + Math.min(40, box.width / 2), y = box.y + box.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(650);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForFunction(() => document.querySelectorAll('.sentence.range-selected').length > 1, null, { timeout: 5000 }).catch(() => {});
  const ranged = await page.evaluate(({ a, b }) => {
    const order = window.WriteSysRangeDelete.orderedIds();
    const want = order.indexOf(b) - order.indexOf(a) + 1; // every sentence between, manuscript order
    const got = new Set([...document.querySelectorAll('.sentence.range-selected')].map((e) => e.dataset.sentenceId));
    return { n: got.size, want, endsIn: got.has(a) && got.has(b), mode: document.body.classList.contains('range-delete-mode'), buttons: [...document.querySelectorAll('.range-stack .range-trash')].map((x) => x.className.replace('range-trash', '').trim()), stackLeft: Math.round(document.querySelector('.range-stack').getBoundingClientRect().left) };
  }, { a, b });
  check('a long-press on a later sentence ranges from the selected one — every sentence between — with the full stack on screen', ranged.n === ranged.want && ranged.endsIn && ranged.mode && ranged.buttons.length >= 3 && ranged.stackLeft >= 0, JSON.stringify(ranged));

  // The lift's click did not collapse the range; a plain tap elsewhere exits.
  await sleep(800);
  check('the range survives the lift', (await page.evaluate(() => document.querySelectorAll('.sentence.range-selected').length)) > 1);
  await page.touchscreen.tap(195, 20);
  await sleep(400);
  check('a plain tap elsewhere exits the mode', !(await page.evaluate(() => document.body.classList.contains('range-delete-mode'))));
  await browser.close();
  console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
