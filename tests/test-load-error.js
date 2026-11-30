// A manuscript that fails to load says so (reader review F16: the page was
// blank, the error only in the console): a banner with a Retry, gone once
// the book loads.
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
    const fail = (route) => route.fulfill({ status: 500, body: 'db down' });
    await page.route('**/api/migrations/*/manuscript', fail);
    await page.goto(TEST_URL);
    const banner = await page.waitForSelector('#load-error-banner', { timeout: 15000 }).catch(() => null);
    check('a failed load shows a banner', !!banner);
    check('…saying so, with a Retry', banner && /Couldn't load the manuscript/.test(await banner.textContent()) && (await page.locator('#load-error-banner button').textContent()) === 'Retry');
    await page.unroute('**/api/migrations/*/manuscript', fail);
    await page.click('#load-error-banner button');
    await waitForPagination(page);
    check('Retry loads the book', await page.locator('.pagedjs_pages .sentence').count() > 0);
    check('…and the banner is gone', await page.locator('#load-error-banner').count() === 0);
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
