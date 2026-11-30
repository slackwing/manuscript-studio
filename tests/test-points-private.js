// Points are private (Andrew, 2026-11-30): they go to the note's owner, and
// a free or pad note — in no manuscript — can be scored only by its owner.
// Before, a pointer on ANY manuscript could score anyone's free note by id.
const { BASE_URL, SYSTEM_TOKEN, TEST_USERNAME, TEST_PASSWORD, TEST_MANUSCRIPT_NAME } = require('./test-utils');
const psql = require('./test-utils').sql;

const API = `${BASE_URL}/api`;
const OTHER = `points-other-${process.pid}`;

async function login(username) {
  const r = await fetch(`${API}/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: TEST_PASSWORD }),
  });
  if (!r.ok) throw new Error(`login ${username}: ${r.status}`);
  return { cookie: (r.headers.get('set-cookie') || '').split(';')[0], csrf: (await r.json()).csrf_token };
}
const call = (who, method, path, body) => fetch(`${API}/${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: who.cookie, 'X-CSRF-Token': who.csrf },
  body: body === undefined ? undefined : JSON.stringify(body),
});

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  let noteId = 0;
  try {
    // Another user who IS a pointer — on the fixture manuscript.
    for (const [path, body] of [
      ['users', { username: OTHER, password: TEST_PASSWORD }],
      ['grants', { username: OTHER, manuscript_name: TEST_MANUSCRIPT_NAME, roles: ['pointer'] }],
    ]) {
      const r = await fetch(`${API}/admin/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SYSTEM_TOKEN}` },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`admin/${path}: ${r.status}`);
    }
    const me = await login(TEST_USERNAME);
    const other = await login(OTHER);

    // My free note (in no manuscript), of a type that earns points.
    const made = await call(me, 'POST', 'notes', { color: 'yellow', body: 'points-private free note', task_type: 'edit' });
    noteId = (await made.json()).note_id;
    check('my free note exists', made.status === 201 && noteId > 0, String(made.status));
    const events = () => Number(psql(`SELECT count(*) FROM point_event WHERE note_id = ${noteId}`));

    const theirs = await call(other, 'POST', `notes/${noteId}/points`, { points: 5 });
    check('another pointer cannot score my free note — and is not told it exists (404)', theirs.status === 404, String(theirs.status));
    check('…no points were recorded', events() === 0, String(events()));

    const mine = await call(me, 'POST', `notes/${noteId}/points`, { points: 3 });
    check('I can score my own free note (a pointer myself)', mine.status === 204, String(mine.status));
    check('…once', events() === 1, String(events()));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    if (noteId) {
      psql(`DELETE FROM point_event WHERE note_id = ${noteId}`);
      psql(`DELETE FROM note WHERE note_id = ${noteId}`);
    }
    psql(`DELETE FROM session WHERE username = '${OTHER}'`);
    psql(`DELETE FROM role WHERE username = '${OTHER}'`);
    psql(`DELETE FROM manuscript_access WHERE username = '${OTHER}'`);
    psql(`DELETE FROM "user" WHERE username = '${OTHER}'`);
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
