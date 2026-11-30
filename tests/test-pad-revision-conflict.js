// Two editors on one pad (the book's in-frame pad beside its pinned tab, or
// two browser tabs): the second save from a stale editor is refused, not
// written over the first (Pad F2). The refused editor says so, keeps its
// text as a draft, and on reopening offers to keep it.
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, loginAsTestUser } = require('./test-utils');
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
  const padId = psql(`INSERT INTO scratchpad (user_id, title, doc, schema_version) VALUES ('${TEST_USERNAME}', 'Two editors', json_build_object('type','doc','content', json_build_array())::jsonb, 1) RETURNING scratchpad_id`)
    .split('\n').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).pop();
  const docText = () => psql(`SELECT doc::text FROM scratchpad WHERE scratchpad_id = ${padId}`);
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const a = await ctx.newPage();
    await loginAsTestUser(a);
    const b = await ctx.newPage();
    const dialogs = [];
    b.on('dialog', (d) => { dialogs.push(d.message()); d.accept().catch(() => {}); });
    const open = async (page) => {
      await page.goto(HOME);
      await page.click(`.card-scratchpad[data-scratchpad-id="${padId}"]`);
      await page.waitForSelector('.spm-overlay .spm-editor .ProseMirror', { timeout: 15000 });
    };
    await open(a);
    await open(b);

    // A writes and saves.
    const savedA = a.waitForResponse((r) => r.url().includes(`/api/scratchpads/${padId}`) && r.request().method() === 'PUT', { timeout: 15000 });
    await a.locator('.spm-editor .ProseMirror').click();
    await a.keyboard.type('ALPHA from the first editor');
    check('the first editor saves', (await savedA).status() === 200);

    // B, still on the pad as it was, writes too.
    const savedB = b.waitForResponse((r) => r.url().includes(`/api/scratchpads/${padId}`) && r.request().method() === 'PUT', { timeout: 15000 });
    await b.locator('.spm-editor .ProseMirror').click();
    await b.keyboard.type('BRAVO from the second editor');
    check('the stale second editor is refused (409)', (await savedB).status() === 409);
    check('…and says so', await until(async () => /Changed elsewhere/.test(await b.locator('#spm-status').textContent())));
    check('the first editor’s text is what the pad holds', docText().includes('ALPHA') && !docText().includes('BRAVO'), docText().slice(0, 160));

    // Two saves from ONE editor at once (a retry and a flush after a
    // re-login): they go one after the other, each on the revision the
    // last returned — never a self-inflicted "changed elsewhere".
    await a.locator('.spm-editor .ProseMirror').click();
    await a.keyboard.type(' and more');
    const both = await a.evaluate(async () => {
      const ed = window.WriteSysScratchpad;
      const r = await Promise.all([ed.saveNow(), ed.saveNow()]);
      return { r, status: document.getElementById('spm-status').textContent };
    });
    check('two saves at once from one editor both succeed', both.r.every(Boolean) && !/Changed elsewhere/.test(both.status), JSON.stringify(both));

    // B reopens: its unsaved text comes back on request, and saves.
    await open(b);
    check('reopening offers to keep the unsaved edits', dialogs.some((m) => /changed elsewhere while it had unsaved edits/.test(m)), dialogs.join(' | '));
    check('…kept, they are back in the editor', (await b.locator('.spm-editor .ProseMirror').textContent()).includes('BRAVO'));
    check('…and saved', await until(() => docText().includes('BRAVO')));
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
