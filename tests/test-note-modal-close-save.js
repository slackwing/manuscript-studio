// Closing the note modal right after typing (inside the 1 s save debounce)
// must not lose the words on the page: the landing reloads on close, and
// that reload used to race the still-pending save — the tile came back
// with the old text while the server got the new one a moment later
// (notes review F11).
const { chromium, firefox } = require('playwright');
const { execSync } = require('child_process');
const { TEST_URL, TEST_USERNAME, loginAsTestUser, cleanupTestNotes, seedNote } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;
const psql = (sql) => execSync(
  `PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "${sql.replace(/"/g, '\\"')}"`,
  { encoding: 'utf8' }).trim();

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  // Both engines: Chromium blurs a focused element that is removed (which
  // saved the text by luck); Firefox does not — the bug showed there.
  for (const [name, engine] of [['chromium', chromium], ['firefox', firefox]]) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await cleanupTestNotes();
    const id = seedNote({ user_id: TEST_USERNAME, color: 'yellow', body: 'Before.' });
    await loginAsTestUser(page);
    await page.goto(HOME_URL);
    const tileText = () => page.locator(`.note-tile .sticky-note[data-note-id="${id}"] .note-input`).inputValue().catch(() => null);
    await page.waitForSelector(`.note-tile .sticky-note[data-note-id="${id}"]`, { timeout: 10000 });
    await page.evaluate((nid) => window.WriteSysNoteModal.open(nid, { focus: true }), id);
    const ta = page.locator(`.nm-overlay .sticky-note[data-note-id="${id}"] .note-input`);
    await ta.waitFor({ timeout: 10000 });
    await ta.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' After.');
    await page.keyboard.press('Escape'); // well inside the save debounce
    await page.waitForSelector('.nm-overlay', { state: 'detached', timeout: 5000 });
    // The tile behind the modal is its own mount: it shows the new words only
    // once the close's reload has run — after the save, or never.
    const until = async (fn, ms = 6000) => {
      const end = Date.now() + ms;
      for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 100)); }
    };
    const body = () => psql(`SELECT body FROM note WHERE note_id = ${id}`);
    check(`${name}: the server has the words typed before closing`, await until(() => body() === 'Before. After.'), body());
    check(`${name}: …and the tile behind the modal shows them`, await until(async () => (await tileText()) === 'Before. After.'), JSON.stringify(await tileText()));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await cleanupTestNotes().catch(() => {});
    await browser.close();
  }
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
