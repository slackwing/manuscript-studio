// A book re-render touches only the book. It used to run smartquotes over
// the whole <body> after every render, rewriting every text node — an open
// pad editor's included (Reader F5). Straight quotes typed in a pad stay
// straight, in the editor and on the server; the outline still curls its
// own labels.
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, loginAsTestUser, waitForPagination } = require('./test-utils');
const psql = (sql) => execSync(`PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8' }).trim();

(async () => {
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const padId = psql(`INSERT INTO scratchpad (user_id, title, doc, schema_version) VALUES ('${TEST_USERNAME}', 'Quotes pad', json_build_object('type','doc','content', json_build_array())::jsonb, 1) RETURNING scratchpad_id`)
    .split('\n').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).pop();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);

    await page.evaluate((id) => window.WriteSysScratchpadModal.open(id), parseInt(padId, 10));
    await page.waitForSelector('.spm-overlay .spm-editor .ProseMirror', { timeout: 15000 });
    await page.locator('.spm-editor .ProseMirror').click();
    await page.keyboard.type(`He said "hi" and it's fine`);
    const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/scratchpads/${padId}`) && r.ok(), { timeout: 15000 });
    await saved;

    const before = parseInt(await page.evaluate(() => document.body.dataset.paginated || '0'), 10);
    await page.evaluate(() => window.WriteSysRenderer.renderManuscript());
    await page.waitForFunction((n) => parseInt(document.body.dataset.paginated || '0', 10) > n, before, { timeout: 30000 });
    await page.waitForTimeout(300); // ProseMirror reads DOM mutations on its next tick
    check('the re-render made no edit to the pad (nothing unsaved)', await page.evaluate(() => !window.WriteSysScratchpad.isDirty()));

    const text = await page.evaluate(() => document.querySelector('.spm-editor .ProseMirror').textContent);
    check('after a re-render the pad editor keeps its straight quotes', text.includes(`"hi"`) && text.includes(`it's`), JSON.stringify(text));
    const doc = psql(`SELECT doc::text FROM scratchpad WHERE scratchpad_id = ${padId}`);
    check('…and so does the saved pad', doc.includes(`\\"hi\\"`) && doc.includes(`it's`) && !doc.includes('“'), doc.slice(0, 200));
    check('the book itself is curled', await page.evaluate(() => {
      const t = document.querySelector('.pagedjs_pages').textContent;
      return /[’“”]/.test(t) && !/\w'\w/.test(t);
    }));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    try { psql(`UPDATE scratchpad SET deleted_at = now() WHERE scratchpad_id = ${padId}`); } catch (e) {}
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
