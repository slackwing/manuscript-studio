// The note modal (notes/note-modal.js, 2026-11-25): a note card on the
// landing / a board opens the FULL note centred over a greyed page, editable,
// with one card per placement tiled under it in a forming square (cols =
// ⌈√n⌉). Hovering a manuscript card shows the sentence as the book sets it;
// clicking goes to that sentence; a pad card opens the pad. Escape closes.
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, TEST_MANUSCRIPT_ID, loginAsTestUser, cleanupTestNotes } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;
const psql = (sql) => execSync(`PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`, { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('=== note modal ===\n');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('   PAGEERROR', e.message.slice(0, 160)));
  let failed = 0;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };

  await cleanupTestNotes();
  await loginAsTestUser(page);
  await page.goto(HOME_URL);
  await page.waitForSelector('#home-root .home-section', { timeout: 20000 });
  const mig = psql(`SELECT max(migration_id) FROM migration WHERE manuscript_id=${TEST_MANUSCRIPT_ID} AND status='done'`);
  const sidAt = (ord) => psql(`SELECT sentence_id FROM sentence WHERE migration_id=${mig} AND ordinal=${ord}`);
  const s2 = sidAt(2), s5 = sidAt(5), s7 = sidAt(7), s9 = sidAt(9);
  const seeded = await page.evaluate(async ({ s2, s5 }) => {
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
    const pad = await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'Modal pad' }) })).json();
    const n = await (await fetch('api/notes', { method: 'POST', headers: H, body: JSON.stringify({ scratchpad_id: pad.scratchpad_id, color: 'green', body: 'Modal note' }) })).json();
    for (const sid of [s2, s5]) await fetch(`api/notes/${n.note_id}/sentences/${encodeURIComponent(sid)}`, { method: 'PUT', headers: H });
    return { padId: pad.scratchpad_id, noteId: n.note_id };
  }, { s2, s5 });
  check('seeded a note on a pad and two sentences', seeded.noteId > 0, JSON.stringify(seeded));
  await page.reload();
  await page.waitForSelector(`#home-root .note-tile[data-note-id="${seeded.noteId}"]`, { timeout: 20000 });

  // ---- open: the modal, not the context ----
  await page.click(`#home-root .note-tile[data-note-id=\"${seeded.noteId}\"] .note-tile-ctx`);
  await page.waitForSelector('.nm-overlay .nm-note .note-input', { timeout: 10000 });
  await page.waitForSelector('.nm-overlay .nm-cards .nm-card', { timeout: 10000 });
  const opened = await page.evaluate(() => {
    const ov = document.querySelector('.nm-overlay');
    const ta = ov.querySelector('.nm-note .note-input');
    const cards = [...ov.querySelectorAll('.nm-card')];
    const grid = ov.querySelector('.nm-cards');
    return {
      greyed: getComputedStyle(ov).backgroundColor !== 'rgba(0, 0, 0, 0)', value: ta.value, focused: document.activeElement === ta,
      cards: cards.map((c) => [...c.classList].find((k) => /^nm-card-/.test(k)) + ':' + c.querySelector('.card-title').textContent),
      cols: grid.style.getPropertyValue('--nm-cols'), noTabChange: !location.hash.includes('manuscript'),
    };
  });
  check('clicking a note card greys the page and shows the full note, editable and focused', opened.greyed && opened.value === 'Modal note' && opened.focused && opened.noTabChange, JSON.stringify(opened));
  check('one card per placement — 2 manuscript + 1 pad — in a 2-column forming square', opened.cards.length === 3 && opened.cards.filter((c) => c.startsWith('nm-card-manuscript')).length === 2 && opened.cards.some((c) => c === 'nm-card-pad:Modal pad') && opened.cols === '2', JSON.stringify(opened.cards) + ' cols=' + opened.cols);
  const msNames = opened.cards.filter((c) => c.startsWith('nm-card-manuscript')).map((c) => c.split(':')[1]);
  // AGENTS.md N15: the components are used AS THEY ARE — the sticky note at
  // its fixed width, the tiles the landing's square cards (a sticky note's width).
  const shapes = await page.evaluate(() => {
    const note = document.querySelector('.nm-overlay .nm-note .sticky-note').getBoundingClientRect();
    const std = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sticky-note-width'));
    const cards = [...document.querySelectorAll('.nm-overlay .nm-card')].map((c) => { const r = c.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    const landing = document.querySelector('#home-root .card-grid .card').getBoundingClientRect();
    return { noteWidth: Math.round(note.width), std, cards, landing: [Math.round(landing.width), Math.round(landing.height)], kinds: [...document.querySelectorAll('.nm-overlay .nm-card')].map((c) => (c.classList.contains('card-manuscript') ? 'm' : (c.classList.contains('card-scratchpad') ? 's' : '?'))).join('') };
  });
  check('the sticky note keeps its fixed component width in the modal', shapes.noteWidth === Math.round(shapes.std), JSON.stringify({ noteWidth: shapes.noteWidth, std: shapes.std }));
  check('the placement tiles are the landing\'s square cards, manuscript / scratchpad kinds', shapes.cards.every(([w, h]) => w === shapes.landing[0] && h === shapes.landing[1] && w === h) && shapes.kinds === 'mms', JSON.stringify(shapes));
  check('the two manuscript cards both carry the manuscript\'s name', msNames[0] && msNames[0] === msNames[1], JSON.stringify(msNames));

  // ---- hover: the sentence as the book sets it ----
  const sText = psql(`SELECT text FROM sentence WHERE sentence_id='${s2}'`).replace(/\\n|\\t/g, ' ').replace(/\s+/g, ' ').trim();
  await page.hover('.nm-overlay .nm-card-manuscript');
  await page.waitForSelector('.nm-hint', { timeout: 5000 });
  const hint = await page.evaluate(() => {
    const h = document.querySelector('.nm-hint .nm-hint-page');
    const root = h && h.shadowRoot;
    const book = root && root.querySelector('.scratch-book');
    const r = document.querySelector('.nm-hint').getBoundingClientRect();
    return { text: book ? book.textContent.replace(/\s+/g, ' ').trim() : '', font: book ? getComputedStyle(book).fontFamily : '', onScreen: r.top >= 0 && r.bottom <= innerHeight, bookStyled: !!root && !!root.querySelector('link[href*="book.css"]') };
  });
  const probe = sText.replace(/[*_]/g, '').slice(0, 24);
  check('hovering a manuscript card shows the sentence, set in the book\'s typography', hint.text.includes(probe) && hint.bookStyled && /Georgia|serif/i.test(hint.font) && hint.onScreen, JSON.stringify({ probe, got: hint.text.slice(0, 50), font: hint.font }));
  await page.mouse.move(5, 5);
  await page.waitForSelector('.nm-hint', { state: 'detached', timeout: 3000 }).catch(() => {});

  // ---- edits save from the modal ----
  await page.click('.nm-overlay .nm-note .note-input');
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  let saved = false;
  for (let i = 0; i < 40 && !saved; i++) { await sleep(150); saved = psql(`SELECT body FROM note WHERE note_id=${seeded.noteId}`) === 'Modal note edited'; }
  check('typing in the modal saves the note', saved);
  await page.locator('.nm-overlay .nm-note .color-circle[data-color="blue"]').dispatchEvent('click');
  let blue = false;
  for (let i = 0; i < 40 && !blue; i++) { await sleep(150); blue = psql(`SELECT color FROM note WHERE note_id=${seeded.noteId}`) === 'blue'; }
  check('the palette recolours the note', blue);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 });
  await page.waitForFunction((id) => { const c = document.querySelector(`#home-root .note-tile[data-note-id="${id}"]`); return !!c && c.classList.contains('color-blue') && /Modal note edited/.test(c.textContent); }, seeded.noteId, { timeout: 15000 });
  check('Escape closes it and the card behind reflects the edits', true);

  // ---- 5 placements → 3 columns (3 + 2) ----
  await page.evaluate(async ({ id, s7, s9 }) => {
    const H = { 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
    for (const sid of [s7, s9]) await fetch(`api/notes/${id}/sentences/${encodeURIComponent(sid)}`, { method: 'PUT', headers: H });
  }, { id: seeded.noteId, s7, s9 });
  await page.click(`#home-root .note-tile[data-note-id=\"${seeded.noteId}\"] .note-tile-ctx`);
  await page.waitForFunction(() => document.querySelectorAll('.nm-overlay .nm-card').length === 5, null, { timeout: 10000 });
  check('five placements tile as a 3-column forming square', (await page.evaluate(() => document.querySelector('.nm-cards').style.getPropertyValue('--nm-cols'))) === '3');

  // ---- a manuscript card goes to its sentence; a pad card opens the pad ----
  await page.click('.nm-overlay .nm-card-manuscript');
  await page.waitForSelector(`#ms-tab-panels iframe[src*="manuscript_id=${TEST_MANUSCRIPT_ID}"].active`, { timeout: 15000 });
  const framed = await page.evaluate(() => ({ src: document.querySelector('#ms-tab-panels iframe.active').getAttribute('src'), modalGone: !document.querySelector('.nm-overlay') }));
  check('a manuscript card opens the book at that sentence (and closes the modal)', framed.modalGone && framed.src.includes('note-sentence=' + encodeURIComponent(s2)), JSON.stringify(framed));
  await page.evaluate(() => window.WriteSysTabs.activate(null));
  await page.waitForSelector(`#home-root .note-tile[data-note-id="${seeded.noteId}"]`, { timeout: 15000 });
  await page.click(`#home-root .note-tile[data-note-id=\"${seeded.noteId}\"] .note-tile-ctx`);
  await page.waitForSelector('.nm-overlay .nm-card-pad', { timeout: 10000 });
  await page.click('.nm-overlay .nm-card-pad');
  await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 15000 });
  check('a pad card opens the scratchpad', !(await page.locator('.nm-overlay').count()));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.spm-overlay', { state: 'detached', timeout: 10000 }).catch(() => {});

  // ---- a SKETCH note: no placement row of its own — its sketch's pad shows as a tile ----
  await page.evaluate(() => window.WriteSysTabs.activate(null));
  await page.waitForSelector('#home-root .home-section', { timeout: 15000 });
  await page.click('.card-ghost[data-ghost="scratchpad"]');
  await page.waitForSelector('.spm-overlay .ProseMirror', { timeout: 15000 });
  const sketchNote = await page.evaluate(async () => {
    const ed = window.WriteSysScratchpad;
    const ctx = await ed.insertSketch();
    await ed.variationApi.saveText(ctx.variation.variation_id, 'A sketch with a note of its own.');
    await new Promise((r) => setTimeout(r, 800));
    const ids = [...document.querySelectorAll('.spm-editor .ProseMirror .sn-note-ref')].map((r) => parseInt(r.dataset.noteId, 10)).filter(Boolean);
    return ids[0] || null;
  });
  await page.keyboard.press('Escape');
  await page.waitForSelector('.spm-overlay', { state: 'detached', timeout: 10000 }).catch(() => {});
  check('a sketch got a note', !!sketchNote, String(sketchNote));
  if (sketchNote) {
    await page.waitForSelector(`#home-root .note-tile[data-note-id="${sketchNote}"]`, { timeout: 15000 });
    await page.click(`#home-root .note-tile[data-note-id=\"${sketchNote}\"] .note-tile-ctx`);
    await page.waitForSelector('.nm-overlay .nm-card', { timeout: 10000 });
    const sk = await page.evaluate(() => [...document.querySelectorAll('.nm-overlay .nm-card')].map((c) => (c.classList.contains('card-scratchpad') ? 's' : 'm') + ':' + ((c.querySelector('.nm-card-sub') || {}).textContent || '')));
    check('the sketch note\'s modal shows its sketch\'s pad as a "sketch" tile', sk.length === 1 && sk[0] === 's:sketch', JSON.stringify(sk));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 });
  }

  // ---- the modal covers ITS PANE, never the screen (AGENTS.md N16, 2026-11-29) ----
  {
    // Unsplit: the overlay fills Home's pane — below the chrome, full width, to the bottom.
    await page.click(`#home-root .note-tile[data-note-id=\"${seeded.noteId}\"] .note-tile-ctx`);
    await page.waitForSelector('.nm-overlay .nm-note .note-input', { timeout: 10000 });
    const solo = await page.evaluate(() => {
      const ovEl = document.querySelector('.nm-overlay');
      const ov = ovEl.getBoundingClientRect();
      const bar = document.getElementById('ms-tabs').getBoundingClientRect();
      const layer = document.getElementById('ms-pane-overlay');
      const lr = layer.getBoundingClientRect();
      return { inLayer: layer.contains(ovEl), top: Math.round(ov.top), layerTop: Math.round(lr.top), barBottom: Math.round(bar.bottom), width: Math.round(ov.width), vw: innerWidth, bottom: Math.round(ov.bottom), vh: innerHeight };
    });
    check('unsplit: the modal mounts in the Home pane layer and fills it — below the tab strip, full width, to the bottom',
      solo.inLayer && solo.top === solo.layerTop && solo.top >= solo.barBottom && solo.width === solo.vw && solo.bottom === solo.vh, JSON.stringify(solo));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 });

    // Split: two pads, split with a pad focused, then Home back in the left pane.
    await page.evaluate(async () => {
      const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': sessionStorage.getItem('csrf_token') || localStorage.getItem('csrf_token') };
      const a = (await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'pane pad A' }) })).json()).scratchpad_id;
      const b2 = (await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'pane pad B' }) })).json()).scratchpad_id;
      window.WriteSysTabs.openPad(a, 'pane pad A');
      window.WriteSysTabs.openPad(b2, 'pane pad B');
    });
    await page.waitForFunction(() => !document.getElementById('ms-split-btn').disabled, null, { timeout: 10000 });
    await page.click('#ms-split-btn');
    await page.waitForSelector('#ms-tabs.split', { timeout: 8000 });
    await page.evaluate(() => window.WriteSysTabs.activate(null)); // Home takes the left pane
    await page.waitForSelector('#ms-tab-panels.split.home-left', { timeout: 8000 });
    await page.waitForSelector(`#home-root .note-tile[data-note-id="${seeded.noteId}"]`, { timeout: 10000 });
    await page.click(`#home-root .note-tile[data-note-id=\"${seeded.noteId}\"] .note-tile-ctx`);
    await page.waitForSelector('.nm-overlay .nm-note .note-input', { timeout: 10000 });
    const split = await page.evaluate(() => {
      const ovEl = document.querySelector('.nm-overlay');
      const ov = ovEl.getBoundingClientRect();
      const seam = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--split-x')) / 100 * innerWidth;
      const right = document.querySelector('#ms-tab-panels .ms-panel.active.pane-right');
      const rr = right.getBoundingClientRect();
      const probeRight = document.elementFromPoint(Math.round((rr.left + rr.right) / 2), Math.round((rr.top + rr.bottom) / 2));
      const probeLeft = document.elementFromPoint(Math.round(ov.left + 40), Math.round(ov.top + 40));
      return { left: Math.round(ov.left), right: Math.round(ov.right), seam: Math.round(seam), rightPaneUncovered: probeRight === right, leftCovered: ovEl.contains(probeLeft), note: !!ovEl.querySelector('.sticky-note') };
    });
    check('split, Home left: the modal covers only the Home pane — up to the seam — and the right pane stays uncovered',
      split.left === 0 && Math.abs(split.right - split.seam) <= 1 && split.rightPaneUncovered && split.leftCovered && split.note, JSON.stringify(split));
    // The hover hint is placed inside the pane too.
    await page.hover('.nm-overlay .nm-card.nm-card-manuscript');
    await page.waitForSelector('.nm-overlay .nm-hint', { timeout: 5000 });
    const hinted = await page.evaluate(() => {
      const h = document.querySelector('.nm-overlay .nm-hint').getBoundingClientRect();
      const ov = document.querySelector('.nm-overlay').getBoundingClientRect();
      return { inside: h.left >= ov.left && h.right <= ov.right + 1 && h.top >= ov.top && h.bottom <= ov.bottom + 1, h: [h.left, h.top, h.right, h.bottom].map(Math.round), ov: [ov.left, ov.top, ov.right, ov.bottom].map(Math.round) };
    });
    check('the hover hint lands inside the pane', hinted.inside, JSON.stringify(hinted));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 });
    // Back to one pane for what follows.
    await page.evaluate(() => { localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); localStorage.removeItem('ms_pinned_tabs'); });
    await page.reload();
    await page.waitForSelector('#home-root .home-section', { timeout: 20000 });
  }

  // ---- a board's cards open the modal too ----
  const b = await page.evaluate(async () => window.WriteSysHome.api('api/boards', { method: 'POST', body: JSON.stringify({ name: 'Modal board' }) }));
  await page.evaluate((id) => window.WriteSysTabs.openBoard(id, 'Modal board'), b.board_id);
  await page.waitForSelector('#ms-tab-panels iframe[src*="view=board"].active', { timeout: 15000 });
  const frame = page.frames().find((f) => f.url().includes('view=board'));
  await frame.waitForSelector(`.board-page .note-tile[data-note-id="${seeded.noteId}"]`, { timeout: 20000 });
  await frame.evaluate((id) => document.querySelector(`.board-page .note-tile[data-note-id="${id}"] .note-tile-ctx`).click(), seeded.noteId);
  await frame.waitForSelector('.nm-overlay .nm-note .note-input', { timeout: 10000 });
  check('on a board, a card opens the same modal', (await frame.locator('.nm-overlay .nm-card').count()) === 5);
  await page.evaluate(async (id) => { await window.WriteSysHome.api(`api/boards/${id}`, { method: 'DELETE' }); await window.WriteSysTabs.close('board', id); }, b.board_id);
  await page.evaluate(() => { try { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); } catch (e) {} });
  await browser.close();
  console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
