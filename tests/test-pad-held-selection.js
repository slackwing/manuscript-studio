// Pad edits made while the pad waits on the server land where they belong:
//   - note from a selection: text typed during the create round trip moves
//     the selected words; the note still replaces exactly those words
//     (Pad F6 — it used to replace the stale positions);
//   - closing the pad while it is still loading leaves no editor behind:
//     no overlay, no #scratchpad= hash, no window.WriteSysScratchpad
//     (Pad F7 — the late editor used to adopt the closed modal's place).
const { chromium } = require('playwright');
const { TEST_URL, cleanupTestNotes, loginAsTestUser, waitForPadSelection } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;

(async () => {
  let failed = false;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    await cleanupTestNotes();
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await loginAsTestUser(page);
    await page.goto(HOME_URL);
    await page.waitForSelector('.card-ghost[data-ghost="scratchpad"]');
    await page.click('.card-ghost[data-ghost="scratchpad"]');
    await page.waitForSelector('.spm-overlay .ProseMirror');
    const padId = await page.evaluate(() => window.WriteSysScratchpad.scratchpadId);

    // ---- note from a selection, with typing during the round trip ----
    await page.locator('.spm-editor .ProseMirror').click();
    await page.keyboard.type('alpha beta gamma');
    await page.keyboard.press('Home');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.down('Shift'); for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight'); await page.keyboard.up('Shift');
    await waitForPadSelection(page, 10000, 'beta');
    check('“beta” is selected', await page.evaluate(() => {
      const s = window.WriteSysScratchpad.view.state;
      return s.doc.textBetween(s.selection.from, s.selection.to) === 'beta';
    }));
    let release;
    const gate = new Promise((r) => { release = r; });
    const slowCreate = async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await gate;
      return route.continue();
    };
    await page.route('**/api/notes', slowCreate);
    await page.locator('.sn-note-colorbar .sn-note-colorbtn').first().click();
    // While the create is in flight: type at the start of the paragraph.
    await page.locator('.spm-editor .ProseMirror').click();
    await page.keyboard.press('Home');
    await page.keyboard.type('NEW ');
    release();
    await page.waitForSelector('.sn-note-ref', { timeout: 15000 });
    await page.unroute('**/api/notes', slowCreate);
    const after = await page.evaluate(() => {
      const v = window.WriteSysScratchpad.view;
      let refText = null;
      v.state.doc.descendants((n) => { if (n.type.name === 'noteRef') refText = n.attrs.text; });
      return { plain: v.state.doc.textContent, refText };
    });
    check('the note replaced exactly the selected word', after.refText === 'beta', JSON.stringify(after));
    check('…and the text typed meanwhile is intact', after.plain === 'NEW alpha  gamma', JSON.stringify(after));

    // ---- closing a pad while it loads leaves nothing behind ----
    await page.evaluate(() => window.WriteSysScratchpadModal.close());
    await page.waitForSelector('.spm-overlay', { state: 'detached', timeout: 10000 });
    let releaseLoad;
    const loadGate = new Promise((r) => { releaseLoad = r; });
    const slowLoad = async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      await loadGate;
      return route.continue();
    };
    await page.route(`**/api/scratchpads/${padId}`, slowLoad);
    await page.evaluate((id) => { window.WriteSysScratchpadModal.open(id); }, padId);
    await page.waitForSelector('.spm-overlay', { timeout: 10000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.spm-overlay', { state: 'detached', timeout: 10000 });
    releaseLoad();
    await page.waitForResponse((r) => r.url().includes(`/api/scratchpads/${padId}`) && r.request().method() === 'GET', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500); // the late editor's mount would run now
    await page.unroute(`**/api/scratchpads/${padId}`, slowLoad);
    const left = await page.evaluate(() => ({
      overlay: !!document.querySelector('.spm-overlay'),
      hash: location.hash,
      hook: !!window.WriteSysScratchpad,
    }));
    check('closed while loading: no overlay, no #scratchpad= hash, no live editor', !left.overlay && !/scratchpad=/.test(left.hash) && !left.hook, JSON.stringify(left));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await cleanupTestNotes().catch(() => {});
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
