// Settings page: task-type chips (name left, color dot RIGHT), the horizontal
// dot-palette popover (NOT the sticky-note palette — that one exploded here),
// landing-page chrome (home-page body + global search + gear), no description
// copy, and the end-to-end recolor guarantee: picking a type recolors the note
// with the type's STORED color (regression: picker once stored a different
// color than the one clicked, so notes turned "random" colors).
// Categories (033): TASK vs NON-TASK sections; NO type name is special —
// notes start untyped ('n/a', NULL) and every type (reminder included) is
// deletable. Delete = chip-click arms an ×; soft-delete semantics (row
// survives, notes keep the value, dropdown stops offering it, re-adding the
// name revives it). Manual order via drag, persisted as position (also the
// dropdown order). Dropdown labels are plain words (no ●).
const { chromium } = require('playwright');
const { TEST_URL, TEST_USERNAME, cleanupTestNotes, loginAsTestUser, waitForPadSelection } = require('./test-utils');
const SETTINGS_URL = new URL('settings.html', TEST_URL).href;
const HOME_URL = new URL('home.html', TEST_URL).href;
const psql = require('./test-utils').sql; // the tests' one SQL helper
// Wait until a condition holds (a row written, a value saved) — the state a
// fixed sleep used to stand for (principle 12). Returns false at the
// deadline; the check that follows then reports what it found.
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch (e) { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
// This test's own custom types; hard-wiped both ends (they're test-only).
const TT = 'zz-test-color';
const TDEL = 'zz-test-del';
const TKEEP = 'zz-test-keep';
const wipeTypes = () => psql(`DELETE FROM task_type WHERE name IN ('${TT}','${TDEL}','${TKEEP}')`);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('dialog', d => d.accept());
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };

  await cleanupTestNotes();
  wipeTypes();
  const originalOrder = psql(`SELECT name FROM task_type WHERE NOT deleted ORDER BY position, name`).trim().split('\n');
  await loginAsTestUser(page);
  await page.goto(SETTINGS_URL);
  await page.waitForSelector('.tt-chip');

  // --- Chrome is the landing page's chrome ---
  check('body carries home-page class', await page.evaluate(() => document.body.classList.contains('home-page')));
  check('global search present', await page.locator('#global-search #gs-input').count() === 1);
  check('gear link present', await page.locator('#settings-link').count() === 1);
  check('chrome.css loaded', await page.evaluate(() =>
    [...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href.includes('chrome.css'))));

  // --- Copy: bare section heads (non-task first), no descriptions ---
  const heads = await page.locator('.home-section-head h2').allInnerTexts();
  check('sections: non-task, task, daily rules, plug-ins, markers, note actions, suggested edits',
    heads.map(h => h.trim()).join('|') === 'Non-task types|Task types|Daily task rules|Plug-ins|Markers|Note actions|Suggested edits', heads.join('|'));
  check('Plug-ins: the mantras switch (one word, title explains)', await page.locator('#pl-mantras').count() === 1
    && /Shift/.test(await page.locator('label:has(#pl-mantras)').getAttribute('title')));

  // --- Suggested-edit history: section loads; read-only dialog reuses the
  // manuscript modal's shell + diff (suggestion-modal.js openHistory) ---
  check('suggested-edit history loads', await page.evaluate(() => {
    const st = document.getElementById('se-status');
    return !!st && !/Failed/.test(st.textContent);
  }));
  await page.evaluate(() => window.WriteSysSuggestionModal.openHistory({
    owner_id: 'alice', reviewer_id: 'bob', status: 'rejected',
    committed_text: 'The quick brown fox.', suggested_text: 'The slow brown fox.',
    created_at: new Date().toISOString(),
  }));
  await page.waitForSelector('#suggestion-modal', { timeout: 3000 });
  check('history dialog panes lay out side by side (pane-widget CSS loaded)',
    await page.evaluate(() =>
      getComputedStyle(document.querySelector('#suggestion-modal .sn-cols')).display === 'flex'));
  check('history dialog shows the word diff', await page.evaluate(() => {
    const f = document.querySelector('#suggestion-modal .sgm-fmt-left');
    return !!f && /<del>/.test(f.innerHTML) && /<strong>/.test(f.innerHTML)
      && /slow/.test(f.textContent) && /quick/.test(f.textContent);
  }));
  check('history dialog rail wears the owner letter, verdict-colored', await page.evaluate(() => {
    const b = document.querySelector('#suggestion-modal .pw-rail-left .sn-rail-btn');
    return !!b && b.textContent.trim() === 'A' && b.classList.contains('pw-colored');
  }));
  check('history dialog wears the rejected wash', await page.evaluate(() =>
    !!document.querySelector('#suggestion-modal .sgm-left.rv-rejected')));
  check('history dialog is read-only (no review/revert, textareas locked)', await page.evaluate(() => {
    const m = document.querySelector('#suggestion-modal');
    return [...m.querySelectorAll('textarea')].every(t => t.readOnly)
      && !m.querySelector('.sgm-accept, .sgm-reject, .sgm-revert, .sgm-redo');
  }));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#suggestion-modal', { state: 'detached', timeout: 3000 });
  check('Escape closes the history dialog', true);
  // 'unaccepted' (migration reset): amber rail, NO verdict wash.
  await page.evaluate(() => window.WriteSysSuggestionModal.openHistory({
    owner_id: 'alice', reviewer_id: 'migration', status: 'unaccepted',
    committed_text: 'New external text.', suggested_text: 'What was accepted.',
    created_at: new Date().toISOString(),
  }));
  await page.waitForSelector('#suggestion-modal', { timeout: 3000 });
  check('unaccepted dialog: colored rail, no accept/reject wash', await page.evaluate(() => {
    const host = document.querySelector('#suggestion-modal .sgm-left');
    const b = document.querySelector('#suggestion-modal .pw-rail-left .sn-rail-btn');
    return !!b && b.classList.contains('pw-colored')
      && !host.classList.contains('rv-accepted') && !host.classList.contains('rv-rejected');
  }));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#suggestion-modal', { state: 'detached', timeout: 3000 });

  // --- Categories: reminder is non-task; tasks hold the built-ins ---
  const ttNames = await page.locator('#tt-chips .tt-chip > span:first-child').allInnerTexts();
  const ntNames = await page.locator('#nt-chips .tt-chip > span:first-child').allInnerTexts();
  check('non-task section holds reminder', ntNames.includes('reminder'), ntNames.join(','));
  check('task section does not', !ttNames.includes('reminder'), ttNames.join(','));
  check('task section has built-ins', ttNames.includes('write') && ttNames.includes('organize'));
  check('reminder is yellow', psql(`SELECT color FROM task_type WHERE name='reminder'`).trim() === 'yellow');

  // --- Chip anatomy: name first, then dot (right); EVERY chip deletable ---
  const firstChip = page.locator('#tt-chips .tt-chip').first();
  check('name precedes the dot', await firstChip.evaluate((el) =>
    [...el.children].findIndex(c => c.tagName === 'SPAN' && !c.className) <
    [...el.children].findIndex(c => c.classList.contains('color-dot-solo'))));
  const remChip = page.locator('#nt-chips .tt-chip', { hasText: 'reminder' });
  await remChip.click();
  check('even reminder arms for delete (no special names)',
    await remChip.evaluate((el) => el.classList.contains('tt-armed')) &&
    await remChip.locator('.tt-del').isVisible());
  await page.mouse.click(10, 400); // disarm without deleting

  // --- Palette: horizontal pill, 7 distinct options, on-screen ---
  await firstChip.locator('.color-dot-solo').hover();
  const pal = firstChip.locator('.dot-palette.visible');
  await pal.waitFor({ timeout: 3000 });
  check('palette has 7 color options', await pal.locator('.dot-option').count() === 7);
  const box = await pal.boundingBox();
  check('palette is horizontal', box && box.width > box.height, box && `${Math.round(box.width)}x${Math.round(box.height)}`);
  check('palette is compact (not sticky-note sized)', box && box.height < 45, box && `h=${Math.round(box.height)}`);
  const vp = page.viewportSize();
  check('palette fully on screen', box && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height);
  check('no sticky-note palette on this page', await page.locator('.sticky-note-palette').count() === 0);
  await page.mouse.move(10, 400); // close the palette before working the chips

  // --- Delete: click chip → dot becomes ×; × soft-deletes ---
  await page.fill('#tt-input', TDEL);
  await page.keyboard.press('Enter');
  const delChip = page.locator('#tt-chips .tt-chip', { hasText: TDEL });
  await delChip.waitFor({ timeout: 4000 });
  await delChip.click();
  check('armed chip hides the dot', !(await delChip.locator('.color-dot-solo').isVisible()));
  check('armed chip shows the ×', await delChip.locator('.tt-del').isVisible());
  await delChip.locator('.tt-del').click();
  await until(() => psql(`SELECT deleted || '|' || is_task FROM task_type WHERE name = '${TDEL}'`).trim() === 'true|true');
  await page.locator('.tt-chip', { hasText: TDEL }).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  check('deleted chip is gone from settings', await page.locator('.tt-chip', { hasText: TDEL }).count() === 0);
  const delRow = psql(`SELECT deleted || '|' || is_task FROM task_type WHERE name = '${TDEL}'`).trim();
  check('soft delete: row survives, deleted=true', delRow === 'true|true', delRow);

  // --- Revive: re-adding the name (in the OTHER category) restores it ---
  await page.fill('#nt-input', TDEL);
  await page.keyboard.press('Enter');
  await page.locator('#nt-chips .tt-chip', { hasText: TDEL }).waitFor({ timeout: 4000 });
  const revRow = psql(`SELECT deleted || '|' || is_task FROM task_type WHERE name = '${TDEL}'`).trim();
  check('re-adding revives into non-task', revRow === 'false|false', revRow);
  psql(`DELETE FROM task_type WHERE name = '${TDEL}'`);

  // --- Manual order: PUT /api/task-types/order rules the chips ---
  const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
  const reordered = originalOrder.filter(n => n !== 'write');
  reordered.splice(originalOrder.indexOf('reminder') + 1, 0, 'write'); // write → first task
  const orderStatus = await page.evaluate(async ({ names, csrf }) => {
    const r = await fetch('api/task-types/order', {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ names }),
    });
    return r.status;
  }, { names: reordered, csrf });
  check('reorder endpoint accepts', orderStatus === 200, `status=${orderStatus}`);
  await page.reload();
  await page.waitForSelector('.tt-chip');
  const ttAfter = await page.locator('#tt-chips .tt-chip > span:first-child').allInnerTexts();
  check('manual order rules the chips (write now first task)', ttAfter[0] === 'write', ttAfter.join(','));

  // --- Recolor e2e: add a TASK type, pick blue, store must be blue ---
  await page.fill('#tt-input', TT);
  await page.keyboard.press('Enter');
  const chip = page.locator('#tt-chips .tt-chip', { hasText: TT });
  await chip.waitFor({ timeout: 4000 });
  await chip.locator('.color-dot-solo').hover();
  await chip.locator('.dot-palette.visible').waitFor({ timeout: 3000 });
  await chip.locator('.dot-option[data-color="blue"]').click();
  await until(() => psql(`SELECT color FROM task_type WHERE name = '${TT}'`).trim() === 'blue');
  const stored = psql(`SELECT color FROM task_type WHERE name = '${TT}'`).trim();
  check('clicking blue stores blue', stored === 'blue', `stored=${stored}`);
  const painted = await chip.locator('.color-dot-current').evaluate((el) => el.style.background);
  check('dot painted with the picked color', painted.includes('--highlight-blue'), painted);

  // A soft-deleted TASK type a note will hold on to (semantics check below).
  psql(`INSERT INTO task_type (name, built_in, is_task) VALUES ('${TKEEP}', false, true)`);

  // --- Pad: new note is UNTYPED ('n/a'): no priority/star; dropdown plain ---
  await page.goto(HOME_URL);
  await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]'); await page.click('.card-ghost[data-ghost="scratchpad"]');
  await page.waitForSelector('.spm-overlay .ProseMirror');
  const pm = page.locator('.spm-editor .ProseMirror');
  // Late in a long run the editor can still be settling when this clicks:
  // wait for the view to HAVE focus, for the typed text to land in the doc,
  // then select — and say what the page sees if the selection never comes
  // (2026-11-29: a sequence-only timeout here, green alone).
  const padState = () => page.evaluate(() => { const v = window.WriteSysScratchpad && window.WriteSysScratchpad.view; return { focused: !!(v && v.hasFocus()), text: v ? v.state.doc.textContent.slice(0, 40) : null, empty: v ? v.state.selection.empty : null, active: document.activeElement ? (document.activeElement.tagName + '.' + document.activeElement.className).slice(0, 50) : null, overlays: document.querySelectorAll('.spm-overlay').length }; });
  await pm.click();
  await page.waitForFunction(() => { const v = window.WriteSysScratchpad && window.WriteSysScratchpad.view; return !!v && v.hasFocus(); }, null, { timeout: 10000 }).catch(async () => { await pm.click(); });
  await page.keyboard.type('Recolor me via task type.');
  await page.waitForFunction(() => { const v = window.WriteSysScratchpad && window.WriteSysScratchpad.view; return !!v && /Recolor me via task type\./.test(v.state.doc.textContent); }, null, { timeout: 10000 }).catch(async () => { console.log('   typed text missing:', JSON.stringify(await padState())); });
  const selectAll = async () => { await page.keyboard.press('Home'); await page.keyboard.down('Shift'); await page.keyboard.press('End'); await page.keyboard.up('Shift'); };
  await selectAll();
  try { await waitForPadSelection(page, 5000); } catch (e) {
    console.log('   selection empty after Shift+End:', JSON.stringify(await padState()), '— retrying once');
    await pm.click(); await selectAll(); await waitForPadSelection(page);
  }
  await page.locator('.sn-note-colorbar .sn-note-colorbtn').first().click(); // yellow
  await page.locator('.sn-note-ref[data-note-id]').first().waitFor({ timeout: 5000 });
  await page.locator('.sn-note-float .sticky-note').first().waitFor({ timeout: 5000 });
  const noteId = await page.locator('.sn-note-ref').first().getAttribute('data-note-id');
  const float = page.locator('.sn-note-float .sticky-note');
  check('new note is n/a', (await float.locator('.dim-type .dim-label').innerText()).trim() === 'n/a');
  check('untyped note stores NULL', psql(`SELECT COALESCE(task_type,'<null>') FROM note WHERE note_id = ${noteId}`).trim() === '<null>');
  check('untyped: no priority chip', await float.locator('.dim-priority').count() === 0);
  check('untyped: no star', !(await float.locator('.points-star').isVisible()));
  await float.locator('.dim-type').click();
  const popup = page.locator('.note-linkpop');
  await popup.waitFor({ timeout: 4000 });
  const labels = await popup.locator('button[data-v]').allInnerTexts();
  check('dropdown labels are plain words (no ●)', labels.every(l => !l.includes('●')), labels.join(','));
  check('dropdown leads with n/a', labels[0] && labels[0].trim() === 'n/a');
  check('dropdown offers non-task types too', labels.some(l => l.trim() === 'reminder'));
  const trimmed = labels.map(l => l.trim());
  check('non-tasks come before tasks in the dropdown',
    trimmed.indexOf('reminder') < trimmed.indexOf('write'), trimmed.join(','));
  await popup.locator(`button[data-v="${TT}"]`).click();
  await until(() => psql(`SELECT color FROM note WHERE note_id = ${noteId}`).trim() === 'blue');
  const noteColor = psql(`SELECT color FROM note WHERE note_id = ${noteId}`).trim();
  check('note recolored to the type’s stored color (blue)', noteColor === 'blue', `color=${noteColor}`);
  const hasBlueClass = await float.evaluate((el) => el.classList.contains('color-blue'));
  check('float shows blue', hasBlueClass);

  // --- Picking n/a again untypes the note (back to NULL, chips retract) ---
  await float.locator('.dim-type').click();
  await popup.waitFor({ timeout: 4000 });
  await popup.locator('button[data-v=""]').click();
  await until(() => psql(`SELECT COALESCE(task_type,'<null>') FROM note WHERE note_id = ${noteId}`).trim() === '<null>');
  check('picking n/a clears the type (NULL)', psql(`SELECT COALESCE(task_type,'<null>') FROM note WHERE note_id = ${noteId}`).trim() === '<null>');
  check('n/a retracts priority chip', await float.locator('.dim-priority').count() === 0);

  // --- Soft-delete semantics on a note: value kept, never offered again ---
  await float.locator('.dim-type').click();
  await popup.waitFor({ timeout: 4000 });
  await popup.locator(`button[data-v="${TKEEP}"]`).click();
  await until(() => psql(`SELECT COALESCE(task_type,'') FROM note WHERE note_id = ${noteId}`).trim() === TKEEP);
  psql(`UPDATE task_type SET deleted = true WHERE name = '${TKEEP}'`);
  await page.reload();
  // The modal deep-links — reload usually reopens the same pad by itself;
  // fall back to the landing grid card when it doesn't.
  try {
    await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 4000 });
  } catch (e) {
    await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]');
    await page.locator('.card-scratchpad').first().click();
    await page.waitForSelector('.spm-overlay .ProseMirror');
  }
  await page.locator('.sn-note-ref').first().click();
  const float2 = page.locator('.sn-note-float .sticky-note');
  await float2.waitFor({ timeout: 5000 });
  const typeLabel = (await float2.locator('.dim-type .dim-label').innerText()).trim();
  check('note KEEPS its soft-deleted type', typeLabel === TKEEP, typeLabel);
  check('deleted type still counts as a task (star visible)', await float2.locator('.points-star').isVisible());
  await float2.locator('.dim-type').click();
  const popup2 = page.locator('.note-linkpop');
  await popup2.waitFor({ timeout: 4000 });
  check('dropdown no longer offers the deleted type', await popup2.locator(`button[data-v="${TKEEP}"]`).count() === 0);
  await popup2.locator('button[data-v="write"]').click();
  await until(() => psql(`SELECT task_type FROM note WHERE note_id = ${noteId}`).trim() === 'write');
  const changed = psql(`SELECT task_type FROM note WHERE note_id = ${noteId}`).trim();
  check('changing away from a deleted type sticks', changed === 'write', changed);

  // --- Daily task rules: builder wears the note's chips; add + delete ---
  await page.goto(SETTINGS_URL);
  await page.waitForSelector('#dr-editor .rules-builder .dim-type', { timeout: 6000 });
  const builder = await page.evaluate(() => ({
    type: document.querySelector('#dr-editor .rules-builder .dim-type .dim-label').textContent,
    blocked: !!document.querySelector('#dr-editor .rules-builder .blocked-chip'),
    colorDot: !!document.querySelector('#dr-editor .rules-builder .color-dot-solo'),
    dotSize: (document.querySelector('#dr-editor .rules-builder .color-dot-current') || {}).offsetWidth || 0,
    blockedSize: (document.querySelector('#dr-editor .rules-builder .blocked-chip') || {}).offsetWidth || 0,
    tagInput: !!document.querySelector('#dr-editor .rules-builder .dr-tag-input'),
    count: !!document.querySelector('#dr-editor .rules-builder .dim-cap'),
  }));
  check('rule builder: type chip defaults to any', builder.type === 'any', builder.type);
  check('rule builder: blocked circle + color dot + tag + count present',
    builder.blocked && builder.colorDot && builder.tagInput && builder.count, JSON.stringify(builder));
  check('color dot matches the blocked icon diameter', builder.dotSize === builder.blockedSize,
    `${builder.dotSize} vs ${builder.blockedSize}`);
  await page.locator('#dr-editor .rules-builder .dim-priority').click();
  await page.waitForSelector('.dim-pop button[data-v="must"]');
  await page.locator('.dim-pop button[data-v="must"]').click();
  await page.waitForFunction(() => !document.querySelector('.dim-pop'), null, { timeout: 3000, polling: 100 });
  // The cap is a chip dropdown (∞ / ≤ N) since 2026-11-25.
  await page.locator('#dr-editor .rules-builder .dim-cap').click();
  await page.waitForSelector('.dim-pop button[data-v="≤ 2"]');
  await page.locator('.dim-pop button[data-v="≤ 2"]').click();
  await page.waitForFunction(() => !document.querySelector('.dim-pop'), null, { timeout: 3000, polling: 100 });
  await page.locator('#dr-editor .dr-add').click();
  await page.waitForSelector('.dr-rule', { timeout: 5000 });
  const ruleRow = await page.locator('.dr-rule').first().innerText();
  check('rule listed (must ≤ 2 / day)', /must/.test(ruleRow) && /≤ 2 \/ day/.test(ruleRow), ruleRow.replace(/\n/g, ' '));
  await page.locator('.dr-rule .dr-del').first().click();
  await page.waitForFunction(() => document.querySelectorAll('.dr-rule').length === 0, null, { timeout: 5000 });
  check('rule deletable from the list', true);
  await page.goto(HOME_URL);
  try {
    await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 4000 });
  } catch (e) {
    await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]');
    await page.locator('.card-scratchpad').first().click();
    await page.waitForSelector('.spm-overlay .ProseMirror');
  }

  // --- Note actions: award / complete / delete → audit rows with undo ---
  const csrf2 = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
  const api = (method, path, body) => page.evaluate(async ({ method, path, body, csrf }) => {
    const r = await fetch(path, { method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: body ? JSON.stringify(body) : undefined });
    return r.status;
  }, { method, path, body, csrf: csrf2 });
  check('award 7 points', (await api('POST', `api/notes/${noteId}/points`, { points: 7 })) < 300);
  check('complete note', (await api('POST', `api/notes/${noteId}/complete`)) < 300);
  // A completed note leaves the UI (and the delete path), so the deleted
  // action gets its own note.
  const padId = psql(`SELECT scratchpad_id FROM scratchpad WHERE user_id='${TEST_USERNAME}' ORDER BY scratchpad_id DESC LIMIT 1`).trim();
  const delNoteId = await page.evaluate(async ({ padId, csrf }) => {
    const r = await fetch('api/notes', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ scratchpad_id: parseInt(padId, 10), color: 'yellow', body: 'Delete me please.' }) });
    return (await r.json()).note_id;
  }, { padId, csrf: csrf2 });
  check('delete note', (await api('DELETE', `api/notes/${delNoteId}`)) < 300);
  await page.goto(SETTINGS_URL);
  await page.waitForSelector('.na-row', { timeout: 5000 });
  const kinds = await page.locator('.na-row').evaluateAll(rows => rows.map(r => r.className));
  check('three action rows, newest first (deleted, completed, points)',
    kinds.length >= 3 && kinds[0].includes('na-deleted') && kinds[1].includes('na-completed') && kinds[2].includes('na-points'),
    kinds.join(';'));
  check('rows carry the note-UI icons', await page.locator('.na-row .na-icon svg').count() >= 3);
  check('rows wear the note color', kinds[0].includes('na-color-yellow') && kinds[2].includes('na-color-blue'), kinds.join(';'));
  check('preview shows the note body', (await page.locator('.na-row.na-points .na-prev').innerText()).includes('Recolor me'));
  check('deleted row previews its own note', (await page.locator('.na-row.na-deleted .na-prev').innerText()).includes('Delete me'));
  check('when column shows date + time', /[A-Za-z]+ \d+.*\d+:\d\d/.test(await page.locator('.na-row .na-when').first().innerText()),
    await page.locator('.na-row .na-when').first().innerText());

  // --- Editable date: move the points award to YESTERDAY ---
  const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('en-CA');
  await page.locator('.na-row.na-points .na-when').click();
  const dateInp = page.locator('.na-row.na-points .na-when input[type="date"]');
  await dateInp.waitFor({ timeout: 4000 });
  await dateInp.fill(yesterday);
  await dateInp.dispatchEvent('change');
  await until(() => psql(`SELECT to_char(scored_at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') FROM point_event WHERE note_id=${noteId}`).trim() === yesterday);
  const movedDate = psql(`SELECT to_char(scored_at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') FROM point_event WHERE note_id=${noteId}`).trim();
  check('points award moved to yesterday (date edit)', movedDate === yesterday, `moved=${movedDate} want=${yesterday}`);
  const shownWhen = await page.locator('.na-row.na-points .na-when').innerText();
  check('row re-renders with the new date', new RegExp(String(new Date(yesterday + 'T12:00:00').getDate())).test(shownWhen), shownWhen);
  await page.locator('.na-row.na-deleted .na-undo').first().click();
  await until(() => psql(`SELECT deleted_at IS NULL FROM note WHERE note_id=${delNoteId}`).trim() === 't');
  check('undo delete restores the note', psql(`SELECT deleted_at IS NULL FROM note WHERE note_id=${delNoteId}`).trim() === 't');
  await page.locator('.na-row.na-completed .na-undo').first().click();
  await until(() => psql(`SELECT completed_at IS NULL FROM note WHERE note_id=${noteId}`).trim() === 't');
  check('undo complete restores the note', psql(`SELECT completed_at IS NULL FROM note WHERE note_id=${noteId}`).trim() === 't');
  // --- Markers: display toggle (off by default) + slug → symbol rows ---
  psql(`DELETE FROM user_pref WHERE user_id='${TEST_USERNAME}' AND key='marker_display'`);
  await page.reload();
  await page.waitForSelector('#mk-display', { timeout: 8000 });
  check('display toggle defaults OFF (new user)',
    !(await page.locator('#mk-display').isChecked()));
  check('picker offers all 8 shapes (suits included)', await page.evaluate(() =>
    Object.keys(window.WriteSysMarkerSymbols.SHAPES).join(',')) === 'default,diamond,triangle-down,triangle-up,circle,square,spade,heart,club');
  await page.locator('#mk-display').check();
  await page.waitForFunction(() => document.getElementById('mk-status').textContent === '', null, { timeout: 5000 });
  check('toggle on persists',
    psql(`SELECT value FROM user_pref WHERE user_id='${TEST_USERNAME}' AND key='marker_display'`).trim() === 'on');
  await page.reload();
  await page.waitForSelector('#mk-display', { timeout: 8000 });
  // The box is ticked once the saved pref LOADS (async after render) —
  // under suite load an immediate read caught it before that.
  await page.waitForFunction(() => document.getElementById('mk-display').checked, null, { timeout: 8000 }).catch(() => {});
  check('reload keeps the toggle on', await page.locator('#mk-display').isChecked());
  await page.locator('#mk-display').uncheck();
  await page.waitForFunction(() => document.getElementById('mk-status').textContent === '', null, { timeout: 5000 });
  check('toggle off unsets the pref (absent = default)',
    psql(`SELECT count(*) FROM user_pref WHERE user_id='${TEST_USERNAME}' AND key='marker_display'`).trim() === '0');
  await page.locator('#mk-input').fill('#weird');
  await page.locator('#mk-input').press('Enter');
  await page.waitForSelector('.mk-row[data-slug="weird"]', { timeout: 5000 });
  check('Enter adds a marker row (※ default preselected, attention 0)',
    await page.locator('.mk-row[data-slug="weird"] .mk-shape.active[data-shape="default"]').count() === 1
    && await page.locator('.mk-row[data-slug="weird"] .mk-att').inputValue() === '0');
  await page.locator('.mk-row[data-slug="weird"] .mk-shape[data-shape="triangle-down"]').click();
  await page.waitForFunction(() =>
    document.querySelector('.mk-row[data-slug="weird"] .mk-shape.active')?.dataset.shape === 'triangle-down', null, { timeout: 5000 });
  check('picking a shape persists it',
    psql(`SELECT symbol FROM marker_symbol WHERE user_id='${TEST_USERNAME}' AND slug='weird'`).trim() === 'triangle-down');
  // Attention value: signed integer, PARTIAL update — the shape survives.
  await page.locator('.mk-row[data-slug="weird"] .mk-att').fill('-15');
  await page.locator('.mk-row[data-slug="weird"] .mk-att').dispatchEvent('change');
  await page.waitForFunction(() =>
    document.querySelector('.mk-row[data-slug="weird"] .mk-att').value === '-15', null, { timeout: 5000 });
  await until(() => psql(`SELECT attention FROM marker_symbol WHERE user_id='${TEST_USERNAME}' AND slug='weird'`).trim() === '-15');
  check('attention value persists (negative ok)',
    psql(`SELECT attention FROM marker_symbol WHERE user_id='${TEST_USERNAME}' AND slug='weird'`).trim() === '-15');
  check('attention edit leaves the shape alone (partial PUT)',
    psql(`SELECT symbol FROM marker_symbol WHERE user_id='${TEST_USERNAME}' AND slug='weird'`).trim() === 'triangle-down');
  await page.reload();
  await page.waitForSelector('.mk-row[data-slug="weird"]', { timeout: 8000 });
  check('reload restores the picked shape',
    await page.locator('.mk-row[data-slug="weird"] .mk-shape.active[data-shape="triangle-down"]').count() === 1);
  await page.locator('.mk-row[data-slug="weird"] .mk-remove').click();
  await page.waitForFunction(() => !document.querySelector('.mk-row[data-slug="weird"]'), null, { timeout: 5000 });
  check('remove reverts the slug to default (row gone, no DB row)',
    psql(`SELECT count(*) FROM marker_symbol WHERE user_id='${TEST_USERNAME}' AND slug='weird'`).trim() === '0');

  // Points row: view arrow opens the note as a MODAL (the old href
  // navigated the settings panel to a copy of the home page).
  await page.locator('.na-row.na-points .na-goto').first().click();
  const noteOverlay = page.locator('.na-note-overlay');
  await noteOverlay.waitFor({ timeout: 5000 });
  check('view arrow opens the note modal (darkened backdrop)',
    await noteOverlay.count() === 1);
  check('modal mounts the shared note component',
    await page.locator('.na-note-overlay .sticky-note').count() === 1);
  const rowPrev = (await page.locator('.na-row.na-points .na-prev').first().innerText()).trim();
  const modalBody = await page.locator('.na-note-overlay .sticky-note').innerText();
  check('modal shows the note body',
    rowPrev !== '' && modalBody.includes(rowPrev.slice(0, 15)), `row=${rowPrev} modal=${modalBody}`);
  // The component carries its own typography (notes/note-widget.css): the
  // Caveat FACE must be genuinely loaded here — settings.html once lacked
  // the font link, so the modal silently fell back to Helvetica while
  // still computing "Caveat" in the stack.
  await page.evaluate(() => document.fonts.load('18px Caveat'));
  check('handwriting face loaded in settings (no silent fallback)',
    await page.evaluate(() => document.fonts.check('18px Caveat')));
  await page.keyboard.press('Escape');
  await noteOverlay.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
  check('Escape closes the note modal', await noteOverlay.count() === 0);
  check('settings page did NOT navigate away',
    await page.locator('#na-rows').count() === 1);
  // "edit N points" → inline number input; a nonzero value EDITS in place.
  const editLabel = (await page.locator('.na-row.na-points .na-undo').first().innerText()).trim();
  check('points button reads "edit N points"', editLabel === 'edit 7 points', editLabel);
  await page.locator('.na-row.na-points .na-undo').first().click();
  const ptsInp = page.locator('.na-row.na-points .na-points-input');
  check('click swaps in a number input', await ptsInp.count() === 1);
  await ptsInp.fill('3');
  await ptsInp.press('Enter');
  await until(() => psql(`SELECT points FROM point_event WHERE note_id=${noteId}`).trim() === '3');
  check('nonzero edit updates the event in place',
    psql(`SELECT points FROM point_event WHERE note_id=${noteId}`).trim() === '3');
  check('button relabels after the edit',
    (await page.locator('.na-row.na-points .na-undo').first().innerText()).trim() === 'edit 3 points');
  // Zero unawards: the event is hard-deleted.
  await page.locator('.na-row.na-points .na-undo').first().click();
  await page.locator('.na-row.na-points .na-points-input').fill('0');
  await page.locator('.na-row.na-points .na-points-input').press('Enter');
  await until(() => psql(`SELECT count(*) FROM point_event WHERE note_id=${noteId}`).trim() === '0');
  check('zero unawards (event hard-deleted)', psql(`SELECT count(*) FROM point_event WHERE note_id=${noteId}`).trim() === '0');
  check('all three rows undone (table empty)', await page.locator('#na-rows .na-row').count() === 0);

  // Back into the pad for the sketch checks below.
  await page.goto(HOME_URL);
  try {
    await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 4000 });
  } catch (e) {
    await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]');
    await page.locator('.card-scratchpad').first().click();
    await page.waitForSelector('.spm-overlay .ProseMirror');
  }

  // --- Sketch notes: untyped too (no default anywhere) ---
  await page.evaluate(() => window.WriteSysScratchpad.insertSketch());
  await page.waitForSelector('.sn-widget .sn-note-solo', { timeout: 10000 });
  await until(() => psql(`SELECT count(*) FROM note WHERE user_id = '${TEST_USERNAME}' AND sketch_id IS NOT NULL`).trim() !== '0');
  const sketchType = psql(`SELECT COALESCE(task_type,'<null>') FROM note WHERE user_id = '${TEST_USERNAME}' AND sketch_id IS NOT NULL ORDER BY note_id DESC LIMIT 1`).trim();
  check('sketch note starts untyped (NULL)', sketchType === '<null>', sketchType);
  await page.locator('.sn-widget .sn-note-solo').first().dispatchEvent('mousedown');
  const sfloat = page.locator('.sn-note-float .sticky-note');
  await sfloat.waitFor({ timeout: 10000 });
  check('sketch float shows n/a', (await sfloat.locator('.dim-type .dim-label').innerText()).trim() === 'n/a');
  check('sketch note is NOT a task (no star)', !(await sfloat.locator('.points-star').isVisible()));
  check('sketch note has no priority chip', await sfloat.locator('.dim-priority').count() === 0);

  // Restore the pre-test manual order.
  await page.goto(SETTINGS_URL);
  await page.waitForSelector('.tt-chip');
  await page.evaluate(async ({ names, csrf }) => {
    await fetch('api/task-types/order', {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ names }),
    });
  }, { names: originalOrder, csrf: await page.evaluate(() => sessionStorage.getItem('csrf_token')) });

  wipeTypes();
  await cleanupTestNotes();
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
