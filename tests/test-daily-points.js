// Daily vs other points (049): each point_event records whether its task
// was on the owner's daily-tasks board when it was scored (from_daily) —
// stamped live at scoring time (history before 049 is backfilled at boot;
// that rule is tested in Go). The points API splits each day into daily /
// other; the landing grid paints them green / gold (test-points-grid).
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, cleanupTestNotes, loginAsTestUser, seedNote } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;
function psql(sql) {
  return execSync(
    `PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`,
    { encoding: 'utf8' }).trim();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const M = TEST_MANUSCRIPT_ID;
  const U = TEST_USERNAME;

  try {
    await cleanupTestNotes();
    psql(`DELETE FROM daily_rule WHERE user_id='${U}'`);
    // The board pool (≤16, so every eligible task is on every board):
    // three tasks created three days ago. Plus a task created TODAY (never
    // on today's random pick) and one created YESTERDAY (on today's board,
    // not on yesterday's).
    for (let i = 1; i <= 3; i++) seedNote({ user_id: U, color: 'yellow', body: `Board task ${i}`, priority: 'can', task_type: 'write', manuscript_id: M, created_at: { sql: "now() - interval '3 days'" } });
    seedNote({ user_id: U, color: 'green', body: 'Fresh task', priority: 'can', task_type: 'write', manuscript_id: M, created_at: { sql: 'now()' } });
    seedNote({ user_id: U, color: 'blue', body: 'Yesterday task', priority: 'can', task_type: 'write', manuscript_id: M, created_at: { sql: "now() - interval '1 day 1 minute'" } });
    const idOf = (body) => parseInt(psql(`SELECT note_id FROM note WHERE user_id='${U}' AND body='${body}'`), 10);

    await loginAsTestUser(page);
    await page.goto(HOME_URL);
    await page.waitForSelector('.card-manuscript', { timeout: 15000 });
    const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') || '');
    const score = (id, pts) => page.evaluate(async ({ id, pts, csrf }) => (await fetch(`api/notes/${id}/points`, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ points: pts }),
    })).status, { id, pts, csrf });
    const lastFlag = (id) => psql(`SELECT from_daily FROM point_event WHERE note_id=${id} ORDER BY point_event_id DESC LIMIT 1`);

    // ---- live stamp ----
    check('score a board task → 204', (await score(idOf('Board task 1'), 4)) === 204);
    check('…stamped daily', lastFlag(idOf('Board task 1')) === 't');
    check('score a task created today → 204', (await score(idOf('Fresh task'), 2)) === 204);
    check('…stamped other (not on today\'s board)', lastFlag(idOf('Fresh task')) === 'f');
    const pin = await page.evaluate(async ({ id, csrf }) => (await fetch(`api/notes/${id}/pin`, {
      method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf } })).status, { id: idOf('Fresh task'), csrf });
    check('pin it → 204', pin === 204);
    await score(idOf('Fresh task'), 3);
    check('…now pinned, its points stamp daily', lastFlag(idOf('Fresh task')) === 't');

    // ---- the points API only reads ----
    // History scored before 049 (from_daily NULL) is classified at boot —
    // the rule is tested in Go (TestBackfillPointDailyFlags_…). A GET must
    // not write: an unclassified row stays as it is.
    psql(`INSERT INTO point_event (note_id, points, scored_at) VALUES (${idOf('Board task 2')}, 5, now() - interval '1 day')`);
    const api = await page.evaluate(() => window.WriteSysHttp.get('api/points-daily'));
    check('GET points-daily writes nothing (the unclassified row stays NULL)', psql(`SELECT count(*) FROM point_event pe JOIN note n USING (note_id)
      WHERE n.user_id='${U}' AND pe.from_daily IS NULL`) === '1');

    // ---- the API's per-day split ----
    const days = Object.fromEntries((api.days || []).map((d) => [d.date, d]));
    const t = days[api.today] || {};
    check('today: 9 points, 7 daily (4 board + 3 pinned), 2 other', t.points === 9 && t.daily === 7, JSON.stringify(t));
  } catch (e) {
    console.log(`❌ Test errored: ${e.message}`);
    failed = true;
  } finally {
    psql(`DELETE FROM daily_rule WHERE user_id='${U}'`);
    await browser.close();
    await cleanupTestNotes();
  }
  console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
  process.exit(failed ? 1 : 0);
})();
