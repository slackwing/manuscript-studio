// Mantras (plug-in, 2026-11-29): settings → Plug-ins switches it on; a
// SYSTEM board "Mantras" (un-renamable, un-deletable, no rules; the user's
// live notes tagged "mantra") appears among the boards; HOLDING Shift fades
// the whole screen — both panes of a split — to those notes in a forming
// square; a tap of Shift (typing) shows nothing; off again, the board goes
// and Shift does nothing.
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, loginAsTestUser, cleanupTestNotes, tabFrame } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;
const psql = (sql) => execSync(`PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('=== mantras ===\n');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('   PAGEERROR', e.message.slice(0, 160)));
  let failed = 0;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };

  await cleanupTestNotes();
  psql(`UPDATE board SET deleted_at = now() WHERE user_id='${TEST_USERNAME}' AND deleted_at IS NULL`);
  psql(`DELETE FROM user_pref WHERE user_id='${TEST_USERNAME}' AND key='feature.mantras'`);
  await loginAsTestUser(page);
  await page.goto(HOME_URL);
  await page.evaluate(() => { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); });
  await page.waitForSelector('#home-root .home-section', { timeout: 20000 });
  const H = () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') });
  const features = () => page.evaluate(async () => (await fetch('api/features')).json());

  // ---- off: no board, Shift does nothing ----
  const off0 = await features();
  check('off by default (api/features)', off0.mantras === false && !off0.mantras_board_id, JSON.stringify(off0));
  await page.keyboard.down('Shift'); await sleep(900);
  check('off: holding Shift shows no veil', !(await page.$('#mantras-veil.on')));
  await page.keyboard.up('Shift');

  // ---- settings toggle → on ----
  await page.evaluate(() => window.WriteSysTabs.openSettings());
  const sf = await tabFrame(page, '#ms-tab-panels iframe[src*="settings"].active', 15000);
  await sf.waitForSelector('#pl-mantras', { timeout: 15000 });
  check('settings: a Plug-ins section with the mantras switch, off', !(await sf.$eval('#pl-mantras', (b) => b.checked)));
  await sf.click('#pl-mantras');
  await page.waitForFunction(async () => (await (await fetch('api/features')).json()).mantras === true, null, { timeout: 10000 });
  const on1 = await features();
  check('toggle → on, with the Mantras board id', on1.mantras === true && on1.mantras_board_id > 0, JSON.stringify(on1));
  const boardId = on1.mantras_board_id;
  check('the board row is a system board named Mantras', psql(`SELECT name || '|' || system FROM board WHERE board_id=${boardId}`) === 'Mantras|mantras');
  await page.waitForFunction(() => !!window.WriteSysMantras._features() && window.WriteSysMantras.enabled(), null, { timeout: 10000 });
  check('the shell learned the flag without a reload', await page.evaluate(() => window.WriteSysMantras.enabled()));

  // ---- notes: two mantras (one tagged in caps), one other ----
  const seeded = await page.evaluate(async () => {
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
    const mk = async (body) => (await (await fetch('api/notes', { method: 'POST', headers: H, body: JSON.stringify({ color: 'yellow', body }) })).json()).note_id;
    const tag = (id, t) => fetch(`api/notes/${id}/tags`, { method: 'POST', headers: H, body: JSON.stringify({ tag_name: t }) });
    const a = await mk('Keep going even when it is slow.'); await tag(a, 'mantra');
    const b = await mk('The work is the reward.'); await tag(b, 'Mantra');
    const c = await mk('A grocery list.'); await tag(c, 'errand');
    return { a, b, c };
  });
  check('seeded two mantras and one other note', seeded.a > 0 && seeded.b > 0 && seeded.c > 0);

  // ---- landing: the Mantras board card, no delete ----
  await page.evaluate(() => window.WriteSysTabs.activate(null));
  await page.waitForSelector('#home-root .home-section', { timeout: 15000 });
  await page.evaluate(() => window.WriteSysHome.reload());
  await page.waitForSelector(`#home-root .card-board[data-board-id="${boardId}"]`, { timeout: 15000 });
  const card = await page.evaluate((id) => {
    const c = document.querySelector(`#home-root .card-board[data-board-id="${id}"]`);
    return { title: c.querySelector('.card-title').textContent, del: !!c.querySelector('.card-del'), system: c.classList.contains('card-system'), meta: c.querySelector('.card-meta').textContent.trim() };
  }, boardId);
  check('landing: a "Mantras" board card with no delete, counting the 2 mantra notes', card.title === 'Mantras' && !card.del && card.system && /^2 notes/.test(card.meta), JSON.stringify(card));

  // ---- the board page: fixed title, no delete, no rules, the mantra notes only ----
  await page.click(`#home-root .card-board[data-board-id="${boardId}"]`);
  const bf = await tabFrame(page, '#ms-tab-panels iframe[src*="view=board"].active', 15000);
  await bf.waitForSelector('.board-page.board-system [data-note-grid] .note-tile', { timeout: 20000 });
  const bp = await bf.evaluate(() => ({
    title: (document.querySelector('.board-page h2.board-title') || {}).textContent,
    nameInput: !!document.querySelector('.board-page .board-name'),
    del: !!document.querySelector('.board-page .board-delete'),
    rules: !!document.querySelector('.board-page #board-rules'),
    sort: !!document.querySelector('.board-page #board-sort .dim-chip'),
    notes: [...document.querySelectorAll('.board-page [data-note-grid] .note-tile')].map((c) => c.textContent.includes('grocery') ? 'other' : 'mantra'),
  }));
  check('board page: plain "Mantras" title (no input), no Delete, no rules editor; sort stays', bp.title === 'Mantras' && !bp.nameInput && !bp.del && !bp.rules && bp.sort, JSON.stringify(bp));
  check('board page shows the two mantra notes (any case of the tag) and nothing else', bp.notes.length === 2 && bp.notes.every((k) => k === 'mantra'), JSON.stringify(bp.notes));
  const refused = await page.evaluate(async (id) => {
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
    const ren = (await fetch(`api/boards/${id}`, { method: 'PUT', headers: H, body: JSON.stringify({ name: 'Nope' }) })).status;
    const del = (await fetch(`api/boards/${id}`, { method: 'DELETE', headers: H })).status;
    const rule = (await fetch(`api/boards/${id}/rules`, { method: 'POST', headers: H, body: JSON.stringify({ task_type: 'reminder', max_per_day: -1 }) })).status;
    const sort = (await fetch(`api/boards/${id}`, { method: 'PUT', headers: H, body: JSON.stringify({ sort: 'manuscript' }) })).status;
    return { ren, del, rule, sort };
  }, boardId);
  check('API: rename / delete / rules are refused (409) on the system board; sort is allowed', refused.ren === 409 && refused.del === 409 && refused.rule === 409 && refused.sort === 200, JSON.stringify(refused));

  // ---- Shift HOLD from inside a panel → the shell's veil over the whole screen ----
  await bf.click('.board-page h2.board-title'); // focus lives in the iframe
  await page.keyboard.down('Shift');
  await sleep(250);
  check('a quarter second in, nothing yet (a tap is typing)', !(await page.$('#mantras-veil.on')));
  await page.waitForSelector('#mantras-veil.on', { timeout: 3000 });
  await page.evaluate(() => window.WriteSysMantras._pending());
  await page.waitForSelector('#mantras-veil.on .sticky-note', { timeout: 5000 });
  await sleep(350); // the fade
  const veil = await page.evaluate(() => {
    const v = document.getElementById('mantras-veil');
    const r = v.getBoundingClientRect();
    const notes = [...v.querySelectorAll('.sticky-note')];
    const std = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sticky-note-width'));
    const g = v.querySelector('.mantras-grid');
    const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    return {
      covers: r.left === 0 && r.top === 0 && Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight,
      opacity: getComputedStyle(v).opacity, cols: g.style.getPropertyValue('--mv-cols'), n: notes.length,
      widths: notes.map((n) => Math.round(n.getBoundingClientRect().width)), std: Math.round(std),
      full: notes.every((n) => n.querySelector('textarea.note-input') && n.querySelector('.dim-type')),
      texts: notes.map((n) => n.textContent.slice(0, 20)), passThrough: !v.contains(hit),
    };
  });
  check('holding Shift in a panel: the SHELL veil covers the whole window, faded in', veil.covers && veil.opacity === '1', JSON.stringify(veil));
  check('the veil shows the 2 mantra notes — THE note component, full — at the standard width, in a 1×2 forming square', veil.n === 2 && veil.cols === '2' && veil.widths.every((w) => w === veil.std) && veil.full, JSON.stringify(veil));
  check('the veil takes no pointer (looked at, never clicked)', veil.passThrough);
  await page.keyboard.up('Shift');
  await page.waitForFunction(() => !document.querySelector('#mantras-veil.on'), null, { timeout: 3000 });
  check('releasing Shift fades it away', true);
  // Faded, the veil's notes still live in the shell; they must never take
  // the keyboard (notes review F14: Tab reached them, and typing edited a
  // mantra no one could see).
  const unreachable = await page.evaluate(() => {
    const v = document.getElementById('mantras-veil');
    const ta = v && v.querySelector('.note-input');
    if (!ta) return { why: 'no veil textarea' };
    ta.focus();
    return { inert: v.inert, focused: document.activeElement === ta };
  });
  check('the faded veil: its notes cannot take focus (inert)', unreachable.inert === true && unreachable.focused === false, JSON.stringify(unreachable));

  // ---- a tap / Shift+key / Shift+click = typing: no veil ----
  await page.keyboard.down('Shift'); await page.keyboard.press('KeyA'); await sleep(900);
  const typed = !!(await page.$('#mantras-veil.on'));
  await page.keyboard.up('Shift');
  check('Shift + a key within the hold shows nothing', !typed);
  await page.keyboard.down('Shift'); await sleep(200); await page.mouse.click(300, 500); await sleep(800);
  const clicked = !!(await page.$('#mantras-veil.on'));
  await page.keyboard.up('Shift');
  check('Shift + a click within the hold shows nothing', !clicked);

  // ---- split pane: the veil still covers everything ----
  await page.evaluate(async () => {
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
    const a = (await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'mantra pad' }) })).json()).scratchpad_id;
    window.WriteSysTabs.openPad(a, 'mantra pad');
  });
  await page.waitForFunction(() => !document.getElementById('ms-split-btn').disabled, null, { timeout: 10000 });
  await page.click('#ms-split-btn');
  await page.waitForSelector('#ms-tabs.split', { timeout: 8000 });
  await page.keyboard.down('Shift');
  await page.waitForSelector('#mantras-veil.on', { timeout: 3000 });
  await sleep(350);
  const splitVeil = await page.evaluate(() => { const r = document.getElementById('mantras-veil').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, split: document.documentElement.classList.contains('ms-split') }; });
  await page.keyboard.up('Shift');
  check('split pane: the veil spans both panes — the entire screen', splitVeil.split && splitVeil.w === splitVeil.vw && splitVeil.h === splitVeil.vh, JSON.stringify(splitVeil));

  // ---- a note born on the Mantras board carries the tag the board asks for ----
  const bornM = await page.evaluate(async (id) => {
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
    const made = await (await fetch(`api/boards/${id}/notes`, { method: 'POST', headers: H })).json();
    const note = await (await fetch(`api/notes/${made.note_id}`)).json();
    const board = await (await fetch(`api/boards/${id}`)).json();
    return { made, tags: (note.tags || []).map((t) => t.tag_name), onBoard: (board.notes || []).map((n) => n.note_id) };
  }, boardId);
  check('POST boards/{mantras}/notes: the newcomer is tagged mantra and shows on the board',
    bornM.made.shown === true && JSON.stringify(bornM.made.prescription.tags) === '["mantra"]' && bornM.tags.includes('mantra') && bornM.onBoard.includes(bornM.made.note_id), JSON.stringify(bornM));

  // ---- off again: the board goes, Shift does nothing ----
  const offR = await page.evaluate(async () => (await fetch('api/features/mantras', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') }, body: JSON.stringify({ on: false }) })).json());
  await page.evaluate(() => window.WriteSysMantras.refresh());
  await page.waitForFunction(() => !window.WriteSysMantras.enabled(), null, { timeout: 5000 });
  check('off: the flag clears and the board is gone', offR.mantras === false && psql(`SELECT count(*) FROM board WHERE board_id=${boardId} AND deleted_at IS NULL`) === '0', JSON.stringify(offR));
  await page.keyboard.down('Shift'); await sleep(900);
  check('off: holding Shift shows nothing again', !(await page.$('#mantras-veil.on')));
  await page.keyboard.up('Shift');

  await page.evaluate(() => { try { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); } catch (e) {} });
  await browser.close();
  console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
