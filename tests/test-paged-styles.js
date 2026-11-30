// Every pagination hands book.css to a new Paged.js Previewer, whose
// Polisher appends its own <style> copies to <head> (the Paged base sheet,
// a rewritten book.css, one more) — and nothing removed the previous ones,
// so every re-render (an accepted edit, a layer toggle) left ~4,500 more
// lines of CSS in the document (CSS review F3). The count must hold steady.
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const styles = () => page.evaluate(() => document.head.querySelectorAll('style').length);
    const rerender = () => page.evaluate(async () => {
      const before = document.body.dataset.paginated;
      await window.WriteSysRenderer.renderManuscript();
      await new Promise((res) => { const t = () => (document.body.dataset.paginated !== before ? res() : setTimeout(t, 50)); t(); });
    });
    const first = await styles();
    for (let i = 0; i < 3; i++) await rerender();
    const after = await styles();
    check('three re-renders leave the same number of <style> elements in <head>', after === first, `${first} → ${after}`);
    check('…and the book is still styled by Paged (its sheets are there)',
      await page.evaluate(() => document.head.querySelectorAll('style[data-pagedjs-inserted-styles]').length > 0));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
