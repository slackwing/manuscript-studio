// The release notes (andrewcheong.com/manuscripts/release-notes): served at
// their plain address, public (no session), every number filled from
// release-notes/stats.json, no script errors, no sideways scroll on a phone.
const { chromium } = require('playwright');
const { BASE_URL } = require('./test-utils');

let failed = false;
const check = (name, ok, detail = '') => { console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failed = true; };

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [w, h] of [[1280, 900], [390, 844]]) {
      const page = await browser.newPage({ viewport: { width: w, height: h } }); // no login
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const resp = await page.goto(new URL('release-notes', BASE_URL).href);
      check(`${w}px: served at /release-notes without a session`, resp.status() === 200, `status ${resp.status()}`);
      await page.waitForFunction(() => document.querySelectorAll('#months .sq').length > 0, null, { timeout: 10000, polling: 100 });
      const r = await page.evaluate(() => ({
        empty: [...document.querySelectorAll('[data-n]')].filter((e) => !e.hasAttribute('data-count') && e.textContent.trim() === '—').map((e) => e.dataset.n),
        counters: [...document.querySelectorAll('[data-count]')].filter((e) => !e.dataset.to).map((e) => e.dataset.n),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        title: document.title,
      }));
      check(`${w}px: every number is filled from stats.json`, !r.empty.length && !r.counters.length, [...r.empty, ...r.counters].join(', '));
      check(`${w}px: no sideways scroll`, r.overflow <= 0, `${r.overflow}px`);
      check(`${w}px: no script errors`, !errors.length, errors.join(' | '));
      check(`${w}px: titled`, /Release Notes/.test(r.title), r.title);
      await page.close();
    }
  } catch (e) {
    console.error('Test crashed:', e);
    failed = true;
  } finally {
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
