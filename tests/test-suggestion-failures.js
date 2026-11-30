// Suggested edits survive a failing server (Reader F6, F7):
//   - a range delete that fails part-way accepts only the deletions that
//     landed — never another suggestion of the viewer's on a sentence the
//     loop did not reach;
//   - a failed refresh keeps the suggestions already loaded (the modal
//     still opens on the viewer's text, not the committed one);
//   - a failed first load blocks editing instead of seeding the modal from
//     the committed text.
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, loginAsTestUser, waitForPagination } = require('./test-utils');
const psql = (sql) => execSync(`PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8' }).trim();

(async () => {
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const clean = () => psql(`DELETE FROM suggested_change WHERE user_id='${TEST_USERNAME}'`);
  const status = (id) => psql(`SELECT coalesce(review_status, 'pending') || ':' || text FROM suggested_change WHERE user_id='${TEST_USERNAME}' AND sentence_id='${id}'`);
  clean();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const dialogs = [];
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept().catch(() => {}); });
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const ids = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      const spans = [...document.querySelectorAll('.pagedjs_pages p .sentence[data-sentence-id]')];
      const plain = (id) => /^[A-Za-z][^&{*_\n]*[.?!]$/.test((R.sentenceMap[id] || '').trim()) && (R.sentenceMap[id] || '').trim().split(/\s+/).length > 5;
      for (let i = 0; i + 2 < spans.length; i++) {
        const run = spans.slice(i, i + 3);
        const sids = run.map((s) => s.dataset.sentenceId);
        if (new Set(run.map((s) => s.closest('p'))).size === 1 && new Set(sids).size === 3 && sids.every(plain)) return sids;
      }
      return [];
    });
    check('found three plain sentences in one paragraph', ids.length === 3, JSON.stringify(ids));
    const click = async (id, shift) => {
      const pt = await page.evaluate((id) => {
        const e = document.querySelector(`.pagedjs_pages .sentence[data-sentence-id="${id}"]`);
        e.scrollIntoView({ block: 'center' });
        const r = e.getClientRects()[0];
        return { x: r.left + Math.min(8, r.width / 2), y: r.top + r.height / 2 };
      }, id);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.click(pt.x, pt.y);
      if (shift) await page.keyboard.up('Shift');
    };
    const settle = async () => {
      await page.waitForFunction(() => document.querySelectorAll('.pagedjs_pages').length === 1, null, { timeout: 15000 });
      await waitForPagination(page);
    };

    // The viewer already suggested a rewrite of the LAST sentence.
    const REWRITE = 'A rewrite the viewer suggested earlier.';
    await page.evaluate(async ({ id, text }) => {
      await window.WriteSysSuggestions.putSuggestion(id, text);
      await window.WriteSysSuggestions.loadForMigration(window.WriteSysRenderer.currentMigrationID);
    }, { id: ids[2], text: REWRITE });
    check('the viewer’s rewrite is pending', status(ids[2]) === `pending:${REWRITE}`, status(ids[2]));

    // ---- a range delete failing on its middle sentence ----
    const failMiddle = (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    const middleUrl = `**/sentences/${encodeURIComponent(ids[1])}/suggestion`;
    await page.route(middleUrl, failMiddle);
    await click(ids[0]);
    await click(ids[2], true);
    await page.waitForSelector('.range-stack .range-trash.range-del');
    await page.click('.range-trash.range-del');
    await page.click('.range-trash.range-del');
    await page.waitForFunction(() => !document.querySelector('.range-stack'));
    await settle();
    await page.unroute(middleUrl, failMiddle);
    check('the failure is reported', dialogs.some((m) => /Deleted 1 of 3/.test(m)), dialogs.join(' | '));
    check('the sentence before the failure is deleted and accepted', status(ids[0]) === 'accepted:', status(ids[0]));
    check('the failed sentence has no suggestion', status(ids[1]) === '', status(ids[1]));
    check('the unreached sentence keeps the viewer’s rewrite, NOT accepted', status(ids[2]) === `pending:${REWRITE}`, status(ids[2]));

    // ---- a failed refresh keeps what was loaded ----
    const failGet = (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
    await page.route('**/migrations/*/suggestions', failGet);
    const kept = await page.evaluate(async (id) => {
      const S = window.WriteSysSuggestions;
      await S.loadForMigration(window.WriteSysRenderer.currentMigrationID);
      return { text: S.bySentenceId[id], loadFailed: !!S.loadFailed };
    }, ids[2]);
    check('a failed refresh keeps the loaded suggestions', kept.text === REWRITE && !kept.loadFailed, JSON.stringify(kept));
    await page.evaluate((id) => window.WriteSysSuggestions.openModal(id), ids[2]);
    await page.waitForSelector('#suggestion-modal .suggestion-modal-textarea', { state: 'attached' });
    const seeded = await page.evaluate(() => document.querySelector('#suggestion-modal .suggestion-modal-textarea').value);
    check('…so the modal opens on the viewer’s text', seeded === REWRITE, JSON.stringify(seeded));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('suggestion-modal'), null, { timeout: 5000 }).catch(() => {});

    // ---- a failed first load blocks editing ----
    await page.reload();
    await waitForPagination(page);
    const first = await page.evaluate((id) => {
      const S = window.WriteSysSuggestions;
      S.openModal(id);
      return { loadFailed: !!S.loadFailed, modal: !!document.getElementById('suggestion-modal') };
    }, ids[2]);
    await page.unroute('**/migrations/*/suggestions', failGet);
    check('a failed first load leaves the store marked failed', first.loadFailed, JSON.stringify(first));
    check('…and the edit modal does not open (it would seed from the committed text)', !first.modal, JSON.stringify(first));
    check('…and says why', dialogs.some((m) => /did not load/.test(m)), dialogs.join(' | '));
    check('the server still has the viewer’s rewrite', status(ids[2]) === `pending:${REWRITE}`, status(ids[2]));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    clean();
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
