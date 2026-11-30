// A pointer-only user sees no text (Andrew, 2026-11-30). The pointer role
// grants award-points and nothing else (internal/perm/roles.json): the
// manuscript's name and the user's own tasks, never the book. Every route
// that serves book text answers 403, and the book page renders no
// sentence.
const { chromium } = require('playwright');
const { BASE_URL, SYSTEM_TOKEN, TEST_PASSWORD, TEST_MANUSCRIPT_ID, TEST_MANUSCRIPT_NAME } = require('./test-utils');
const psql = require('./test-utils').sql;

const API = `${BASE_URL}/api`;
const USER = `pointer-only-${process.pid}`;

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [path, body] of [
      ['users', { username: USER, password: TEST_PASSWORD }],
      ['grants', { username: USER, manuscript_name: TEST_MANUSCRIPT_NAME, roles: ['pointer'] }],
    ]) {
      const r = await fetch(`${API}/admin/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SYSTEM_TOKEN}` },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`admin/${path}: ${r.status} ${await r.text()}`);
    }
    const roles = psql(`SELECT string_agg(role, ',') FROM role WHERE username = '${USER}' AND manuscript_id = ${TEST_MANUSCRIPT_ID}`);
    check('the user holds the pointer role only', roles === 'pointer', roles);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const login = await page.request.post(`${API}/login`, { data: { username: USER, password: TEST_PASSWORD } });
    check('the pointer logs in', login.ok(), String(login.status()));

    const latest = await page.request.get(`${API}/migrations/latest?manuscript_id=${TEST_MANUSCRIPT_ID}`);
    const mig = latest.ok() ? (await latest.json()).migration_id : 0;
    check('…and may know the manuscript has a version (no text in it)', latest.ok() && mig > 0, String(latest.status()));
    const sid = psql(`SELECT sentence_id FROM sentence WHERE migration_id = ${mig} ORDER BY ordinal LIMIT 1`);

    const textRoutes = {
      'the book': `migrations/${mig}/manuscript`,
      'its history': `migrations/${mig}/history`,
      'its suggested edits': `migrations/${mig}/suggestions`,
      'a sentence': `sentences/${encodeURIComponent(sid)}/current`,
      'a sentence\'s notes': `notes/sentence/${encodeURIComponent(sid)}`,
      'the people on it': `manuscripts/${TEST_MANUSCRIPT_ID}/people`,
    };
    const got = {};
    for (const [what, path] of Object.entries(textRoutes)) got[what] = (await page.request.get(`${API}/${path}`)).status();
    check('every route that serves book text refuses the pointer (403)', Object.values(got).every((s) => s === 403), JSON.stringify(got));

    await page.goto(`${BASE_URL}/?manuscript_id=${TEST_MANUSCRIPT_ID}`);
    await page.waitForFunction(() => document.readyState === 'complete', null, { polling: 100, timeout: 15000 });
    // The renderer settles (a failed load shows its banner) within seconds.
    await page.waitForFunction(() => !!document.querySelector('.ms-load-error, .load-error, #load-error') || document.body.dataset.paginated !== undefined,
      null, { polling: 100, timeout: 15000 }).catch(() => {});
    const sentences = await page.evaluate(() => document.querySelectorAll('.sentence[data-sentence-id]').length);
    check('the book page shows no sentence', sentences === 0, `${sentences} sentences`);
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    psql(`DELETE FROM session WHERE username = '${USER}'`);
    psql(`DELETE FROM role WHERE username = '${USER}'`);
    psql(`DELETE FROM manuscript_access WHERE username = '${USER}'`);
    psql(`DELETE FROM manuscript_opened WHERE user_id = '${USER}'`); // opening the book page stamps it
    psql(`DELETE FROM "user" WHERE username = '${USER}'`);
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
