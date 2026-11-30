// N16 — an overlay belongs to its pane. With the panes split and Home on
// the left, a dialog opened from Home covers the Home pane only: up to the
// seam, the right pane uncovered. The note modal and the settings dialog
// already did (test-note-modal); the manuscript dialog — create (the ghost
// card) and settings (a card's gear) — mounted on the shell's <body> and
// covered both panes (CSS review F7).
const { chromium } = require('playwright');
const { execSync } = require('child_process');
const { BASE_URL, loginAsTestUser } = require('./test-utils');

// SQL on stdin, one value per line (the test-utils helper prints a table).
const psql = (sql) => execSync('psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -v ON_ERROR_STOP=1',
  { input: sql, encoding: 'utf-8', env: Object.assign({}, process.env, { PGPASSWORD: 'manuscript_dev' }) }).trim();

const TITLE = 'overlay-in-pane pad';

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    await loginAsTestUser(page);
    await page.goto(new URL('home.html', BASE_URL).href);
    await page.evaluate(() => { localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); localStorage.removeItem('ms_pinned_tabs'); });
    await page.reload();
    await page.waitForSelector('#home-root .home-section', { timeout: 20000 });
    await page.evaluate(async (title) => {
      const a = (await window.WriteSysHttp.post('api/scratchpads', { title: title + ' A' })).scratchpad_id;
      const b = (await window.WriteSysHttp.post('api/scratchpads', { title: title + ' B' })).scratchpad_id;
      window.WriteSysTabs.openPad(a, 'A');
      window.WriteSysTabs.openPad(b, 'B');
    }, TITLE);
    await page.waitForFunction(() => !document.getElementById('ms-split-btn').disabled, null, { timeout: 10000, polling: 100 });
    await page.click('#ms-split-btn');
    await page.waitForSelector('#ms-tabs.split', { timeout: 8000 });
    await page.evaluate(() => window.WriteSysTabs.activate(null)); // Home takes the left pane
    await page.waitForSelector('#ms-tab-panels.split.home-left', { timeout: 8000 });

    const inPane = () => page.evaluate(() => {
      const ovEl = document.getElementById('msm-overlay');
      if (!ovEl) return { why: 'no #msm-overlay' };
      const ov = ovEl.getBoundingClientRect();
      const seam = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--split-x')) / 100 * innerWidth;
      const right = document.querySelector('#ms-tab-panels .ms-panel.active.pane-right');
      const rr = right.getBoundingClientRect();
      const probeRight = document.elementFromPoint(Math.round((rr.left + rr.right) / 2), Math.round((rr.top + rr.bottom) / 2));
      return { left: Math.round(ov.left), right: Math.round(ov.right), seam: Math.round(seam), rightPaneUncovered: probeRight === right };
    });
    const ok = (r) => r.left === 0 && Math.abs(r.right - r.seam) <= 1 && r.rightPaneUncovered;

    await page.evaluate(() => window.WriteSysManuscriptModal.openCreate());
    await page.waitForSelector('#msm-overlay', { timeout: 8000 });
    const create = await inPane();
    check('split, Home left: the new-manuscript dialog covers only the Home pane', ok(create), JSON.stringify(create));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#msm-overlay', { state: 'detached', timeout: 5000 }).catch(() => {});

    const mid = Number(psql("SELECT manuscript_id FROM manuscript ORDER BY manuscript_id LIMIT 1"));
    await page.evaluate((id) => window.WriteSysManuscriptModal.openSettings(id), mid);
    await page.waitForSelector('#msm-overlay', { timeout: 8000 });
    const settings = await inPane();
    check('…and so does a manuscript\'s settings dialog', ok(settings), JSON.stringify(settings));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    psql(`DELETE FROM scratchpad WHERE title LIKE '${TITLE}%'`);
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
