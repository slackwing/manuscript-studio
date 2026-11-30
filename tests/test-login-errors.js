// Errors are JSON {"error": message} (internal/httperr). The two login
// surfaces read responses themselves (they run without a session), so a
// wrong password must read as words there — not as raw JSON.
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, loginAsTestUser, waitForPagination } = require('./test-utils');

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    // login.html
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(new URL('login.html', TEST_URL).href);
    await page.fill('#username', TEST_USERNAME);
    await page.fill('#password', 'definitely-not-the-password');
    await page.click('#login-btn');
    await page.waitForSelector('#error.show', { timeout: 10000 });
    const loginErr = (await page.textContent('#error')).trim();
    check('login.html shows the server\'s words', loginErr === 'Invalid credentials', JSON.stringify(loginErr));

    // the in-place re-login modal (session-guard.js)
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    await context.clearCookies();
    await page.evaluate(() => window.WriteSysHttp.get('api/session').catch(() => {}));
    await page.waitForSelector('.msg-overlay', { timeout: 8000 });
    await page.fill('#msg-user', TEST_USERNAME);
    await page.fill('#msg-pass', 'definitely-not-the-password');
    await page.click('.msg-login');
    await page.waitForFunction(() => (document.querySelector('.msg-overlay .msg-error') || {}).textContent, null, { timeout: 10000, polling: 100 });
    const modalErr = (await page.textContent('.msg-overlay .msg-error')).trim();
    check('the re-login modal shows the server\'s words', modalErr === 'Invalid credentials', JSON.stringify(modalErr));
    await context.close();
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
