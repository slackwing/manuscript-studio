// A note linked to a manuscript carries the manuscript's name in every
// note feed — the landing, the daily board, the recent-notes picker and a
// board — so its manuscript chip reads the same everywhere (DB review F7:
// four copies of the row → card mapping; only the board's set the name,
// the others' chips fell back to a bare "Manuscript").
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, cleanupTestNotes, loginAsTestUser, seedNote, sql } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;

let failed = false;
const check = (name, ok, detail = '') => { console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failed = true; };

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const U = TEST_USERNAME, M = TEST_MANUSCRIPT_ID;
  let boardId = null;
  try {
    await cleanupTestNotes();
    sql(`DELETE FROM daily_rule WHERE user_id='${U}'`);
    // A task from three days ago: on today's daily board, the landing, the picker.
    const noteId = parseInt(seedNote({ user_id: U, color: 'yellow', body: 'Linked task', priority: 'can', task_type: 'write',
      manuscript_id: M, created_at: { sql: "now() - interval '3 days'" } }), 10);
    await loginAsTestUser(page);
    await page.goto(HOME_URL);
    await page.waitForSelector('#home-root .home-section', { timeout: 20000 });
    const got = await page.evaluate(async ({ noteId, M }) => {
      const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
      const get = async (u) => (await fetch(u, { headers: H })).json();
      const find = (list) => { const n = (list || []).find((x) => x.note_id === noteId); return n ? (n.manuscript_name || '') : null; };
      const board = await (await fetch('api/boards', { method: 'POST', headers: H, body: JSON.stringify({ name: 'Name board', manuscript_ids: [M] }) })).json();
      return {
        boardId: board.board_id,
        home: find((await get('api/home')).notes),
        daily: find((await get(`api/daily-tasks?manuscript_id=${M}`)).notes),
        recent: find((await get('api/notes/recent')).notes),
        board: find((await get(`api/boards/${board.board_id}`)).notes),
      };
    }, { noteId, M });
    boardId = got.boardId;
    for (const k of ['home', 'daily', 'recent', 'board']) check(`${k}: the note is in the feed`, got[k] !== null);
    check('the board names the manuscript', !!got.board, JSON.stringify(got.board));
    for (const k of ['home', 'daily', 'recent']) check(`${k}: the same manuscript name as the board`, got[k] === got.board, `${JSON.stringify(got[k])} vs ${JSON.stringify(got.board)}`);
  } catch (e) {
    console.error('Test crashed:', e);
    failed = true;
  } finally {
    if (boardId) sql(`UPDATE board SET deleted_at = now() WHERE board_id = ${Number(boardId)}`);
    await browser.close();
    await cleanupTestNotes();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
