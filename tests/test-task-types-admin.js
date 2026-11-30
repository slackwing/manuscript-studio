// Task types are shared by every user, so only a SITE admin changes them
// (Andrew, 2026-11-30: "only admins"; user.site_admin, changeset 063). An
// admin of some manuscript is not enough — whoever creates a manuscript
// administers it. Server: 403. Settings page: the types read-only.
const { chromium } = require('playwright');
const { BASE_URL, SYSTEM_TOKEN, TEST_USERNAME, TEST_PASSWORD, TEST_MANUSCRIPT_NAME } = require('./test-utils');
const psql = require('./test-utils').sql;

const API = `${BASE_URL}/api`;
const USER = `ms-admin-only-${process.pid}`;
const TYPE = `tt-admin-check-${process.pid}`;

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [path, body] of [
      ['users', { username: USER, password: TEST_PASSWORD }],
      ['grants', { username: USER, manuscript_name: TEST_MANUSCRIPT_NAME, roles: ['admin'] }],
    ]) {
      const r = await fetch(`${API}/admin/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SYSTEM_TOKEN}` },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`admin/${path}: ${r.status}`);
    }
    const as = async (username) => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      const r = await page.request.post(`${API}/login`, { data: { username, password: TEST_PASSWORD } });
      const csrf = (await r.json()).csrf_token;
      return { page, csrf, post: (path, data) => page.request.post(`${API}/${path}`, { data, headers: { 'X-CSRF-Token': csrf } }) };
    };

    const msAdmin = await as(USER);
    const session = await (await msAdmin.page.request.get(`${API}/session`)).json();
    check('a manuscript admin is not a site admin (the session says so)', session.site_admin === false, JSON.stringify(session.site_admin));
    const refused = await msAdmin.post('task-types', { names: [TYPE], is_task: true });
    check('…and may not add a task type every user shares (403)', refused.status() === 403, String(refused.status()));

    await msAdmin.page.goto(`${BASE_URL}/settings.html`);
    await msAdmin.page.waitForSelector('#tt-chips .tt-chip', { timeout: 15000 });
    const ro = await msAdmin.page.evaluate(() => ({
      inputs: [...document.querySelectorAll('#tt-input, #nt-input')].map((el) => el.hidden),
      del: document.querySelectorAll('.tt-chip .tt-del').length,
      dots: document.querySelectorAll('.tt-chip .color-dot-solo').length,
      draggable: [...document.querySelectorAll('.tt-chip')].some((c) => c.draggable),
    }));
    check('…the settings page shows the types read-only (no inputs, ×, colour picker or dragging)',
      ro.inputs.every(Boolean) && ro.del === 0 && ro.dots === 0 && !ro.draggable, JSON.stringify(ro));

    const site = await as(TEST_USERNAME);
    check('the test user is a site admin', (await (await site.page.request.get(`${API}/session`)).json()).site_admin === true);
    const added = await site.post('task-types', { names: [TYPE], is_task: true });
    check('a site admin adds a task type', added.ok(), String(added.status()));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    psql(`DELETE FROM task_type WHERE name = '${TYPE}'`);
    psql(`DELETE FROM session WHERE username = '${USER}'`);
    psql(`DELETE FROM role WHERE username = '${USER}'`);
    psql(`DELETE FROM manuscript_access WHERE username = '${USER}'`);
    psql(`DELETE FROM "user" WHERE username = '${USER}'`);
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
