// A pad never discards writing it could not save. In a tab, × on a pad whose
// save is failing keeps the tab; once saving works, × closes it with the text
// on the server. Text left unsaved when the page goes away (here: a reload
// while saves fail) comes back from the pad's draft on the next open and is
// saved then.
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, loginAsTestUser } = require('./test-utils');
const { execSync } = require('child_process');
// Bare values (-At), not psql's table.
const psql = (sql) => execSync(`PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8' }).trim();

const HOME = new URL('home.html', TEST_URL).href;
const until = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
};

(async () => {
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  const seed = (title) => psql(`INSERT INTO scratchpad (user_id, title, doc, schema_version) VALUES ('${TEST_USERNAME}', '${title}', json_build_object('type','doc','content', json_build_array())::jsonb, 1) RETURNING scratchpad_id`)
    .trim().split('\n').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).pop();
  const docText = (id) => psql(`SELECT doc::text FROM scratchpad WHERE scratchpad_id = ${id}`);
  const pads = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('dialog', (d) => d.accept());
    await loginAsTestUser(page);
    await page.evaluate(() => { try { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); } catch (e) {} });

    // ---- × keeps a pad tab whose save fails ----
    const padA = seed('Guard pad'); pads.push(padA);
    await page.goto(HOME);
    await page.click(`.card-scratchpad[data-scratchpad-id="${padA}"]`);
    await page.waitForSelector('.spm-overlay .spm-editor .ProseMirror', { timeout: 15000 });
    await page.click('#spm-pin');
    await page.waitForSelector('#ms-tab-panels iframe[src*="pad.html"].active', { timeout: 15000 });
    const frame = page.frames().find((f) => f.url().includes('pad.html'));
    await frame.waitForSelector('.spm-editor .ProseMirror', { timeout: 20000 });

    const failPut = (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    await page.route(`**/api/scratchpads/${padA}`, failPut);
    await frame.locator('.spm-editor .ProseMirror').click();
    await page.keyboard.type('GUARDMARK words');
    await page.hover('#ms-tabs .ms-tab-scratchpad');
    await page.click('#ms-tabs .ms-tab-scratchpad .ms-tab-x');
    // The close attempt flushes; wait for that save to fail.
    await until(async () => /Failed to save/.test(await frame.evaluate(() => (document.getElementById('spm-status') || {}).textContent || '')));
    check('× on a pad whose save fails keeps the tab and its panel',
      (await page.locator('#ms-tabs .ms-tab-scratchpad').count()) === 1
      && (await page.locator('#ms-tab-panels iframe[src*="pad.html"]').count()) === 1);
    check('…and the pad still shows the text', (await frame.evaluate(() => document.querySelector('.spm-editor .ProseMirror').textContent)).includes('GUARDMARK'));

    await page.unroute(`**/api/scratchpads/${padA}`, failPut);
    await page.hover('#ms-tabs .ms-tab-scratchpad');
    await page.click('#ms-tabs .ms-tab-scratchpad .ms-tab-x');
    check('once saving works, × closes the tab', await until(async () => (await page.locator('#ms-tab-panels iframe[src*="pad.html"]').count()) === 0));
    check('…with the text on the server', docText(padA).includes('GUARDMARK'));

    // ---- text unsaved when the page goes away comes back from the draft ----
    const padB = seed('Draft pad'); pads.push(padB);
    await page.goto(HOME);
    await page.click(`.card-scratchpad[data-scratchpad-id="${padB}"]`);
    await page.waitForSelector('.spm-overlay .spm-editor .ProseMirror', { timeout: 15000 });
    await page.route(`**/api/scratchpads/${padB}`, failPut);
    await page.locator('.spm-editor .ProseMirror').click();
    await page.keyboard.type('DRAFTMARK lines');
    await until(async () => /Failed to save/.test(await page.locator('#spm-status').textContent()));
    check('the save is failing', /Failed to save/.test(await page.locator('#spm-status').textContent()));
    await page.reload();
    check('the server does not have the text yet', !docText(padB).includes('DRAFTMARK'));
    await page.unroute(`**/api/scratchpads/${padB}`, failPut);
    await page.goto(HOME);
    await page.click(`.card-scratchpad[data-scratchpad-id="${padB}"]`);
    await page.waitForSelector('.spm-overlay .spm-editor .ProseMirror', { timeout: 15000 });
    check('reopening the pad restores the unsaved text',
      (await page.locator('.spm-editor .ProseMirror').textContent()).includes('DRAFTMARK'));
    check('…and saves it', await until(() => docText(padB).includes('DRAFTMARK')));
    check('…and the draft is gone once saved', await until(() => page.evaluate((id) => localStorage.getItem(`ms-draft-pad-${id}`) === null, padB)));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    pads.forEach((id) => { try { psql(`UPDATE scratchpad SET deleted_at = now() WHERE scratchpad_id = ${id}`); } catch (e) {} });
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
