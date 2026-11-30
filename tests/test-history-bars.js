/**
 * History bars (left margin) end-to-end test.
 *
 * Creates a fresh test repo with three commits' worth of edits, triggers
 * admin/sync between each commit, then loads the page and verifies:
 *   - left-margin .history-bar elements appear on edited sentences
 *   - hover shows the popup with prior versions
 *
 * The dev manuscript is large; we only need the FIRST sentence to have
 * history, so we edit a known prefix.
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const {
  TEST_URL,
  TEST_MANUSCRIPT_NAME,
  API_BASE_URL,
  SYSTEM_TOKEN,
  cleanupTestAnnotations,
  resetTestManuscript,
  loginAsTestUser, ensureWorkerUniquified } = require('./test-utils');

const REPO_PARENT = process.env.MANUSCRIPT_STUDIO_DEV_CONFIG_DIR
  || `${process.env.HOME}/.config/manuscript-studio-dev`;
const REPO_DIR = path.join(REPO_PARENT, 'repos', TEST_MANUSCRIPT_NAME);
const MANUSCRIPT_FILE = path.join(REPO_DIR, 'test.manuscript');

function git(...args) {
  return execSync(['git', '-C', REPO_DIR, '-c', 'user.email=test@example.com',
                   '-c', 'user.name=Test', ...args].join(' '),
                  { encoding: 'utf-8' });
}

// Sync the explicit current HEAD hash (not the "HEAD" literal). The server's
// pending-row dedup is by literal commit string, so passing a real SHA avoids
// collisions with the cleanup helper's "HEAD" sync that may still be in flight.
async function syncToHead() {
  const hash = git('rev-parse', 'HEAD').trim();
  const response = await fetch(`${API_BASE_URL}/admin/sync`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${SYSTEM_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ manuscript_name: TEST_MANUSCRIPT_NAME, commit_hash: hash }),
  });
  if (!response.ok) throw new Error(`sync ${response.status}: ${await response.text()}`);
  // Sync runs async; poll until the migration row for this hash hits 'done'.
  for (let i = 0; i < 80; i++) {
    await new Promise(r => setTimeout(r, 250));
    const status = execSync(
      `PGPASSWORD=manuscript_dev psql -h localhost -p 5433 -U manuscript_dev -d manuscript_studio_dev -At -c "SELECT status FROM migration WHERE commit_hash='${hash}' LIMIT 1"`,
      { encoding: 'utf-8' }
    ).trim();
    if (status === 'done') return;
    if (status === 'error') throw new Error(`migration for ${hash} ended in error`);
  }
  throw new Error(`migration for ${hash} did not finish in 20s`);
}

(async () => {
  console.log('=== History bars end-to-end ===\n');

  await cleanupTestAnnotations();

  // Reset the repo to the initial commit for idempotency — leftover commits
  // from a prior failed run cause duplicate-hash conflicts on sync.
  // cleanupTestAnnotations already re-bootstrapped the initial commit.
  const initialCommit = git('rev-list', '--max-parents=0', 'HEAD').trim();
  git('reset', '--hard', initialCommit); ensureWorkerUniquified(REPO_DIR);

  // Capture original content so we can restore at end.
  const originalContent = fs.readFileSync(MANUSCRIPT_FILE, 'utf-8');

  let failed = false;
  function assert(cond, msg) {
    if (cond) console.log(`✓ ${msg}`);
    else { console.log(`✗ ${msg}`); failed = true; }
  }

  let browser;
  try {
    // Edit the first prose paragraph three times, syncing after each.
    const lines = originalContent.split('\n');
    let firstProseIdx = lines.findIndex(l => l.trim() && !l.startsWith('#'));
    if (firstProseIdx < 0) throw new Error('could not find prose line');

    // Small per-version edits so the matcher pairs them. FOUR rounds — the
    // bars now reach 4-ago (lane 4).
    const versions = [
      'A short tweaked first sentence.',
      'A short tweaked first sentence here.',
      'A slightly longer tweaked first sentence here today.',
      'A slightly longer tweaked first sentence here again now.',
    ];

    for (let i = 0; i < versions.length; i++) {
      const newLines = [...lines];
      newLines[firstProseIdx] = versions[i];
      fs.writeFileSync(MANUSCRIPT_FILE, newLines.join('\n'));
      git('add', '-A');
      git('commit', '-q', '-m', `"history-test-v${i + 1}"`);
      const head = git('rev-parse', '--short', 'HEAD').trim();
      console.log(`commit v${i + 1}: ${head}`);
      await syncToHead();
    }

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });

    // loadHistory swallows endpoint failures with warn, so a 404 silently
    // looks like "no bars yet" in the assertions. Catch routing regressions here.
    const failedHistoryRequests = [];
    page.on('response', resp => {
      const url = resp.url();
      if (/\/migrations\/\d+\/history/.test(url) && !resp.ok()) {
        failedHistoryRequests.push(`${resp.status()} ${url}`);
      }
    });

    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.pagedjs_page', { timeout: 30000 });
    await page.waitForSelector('.sentence', { timeout: 10000 });
    await page.waitForTimeout(2500); // history.js fetch + render


    assert(failedHistoryRequests.length === 0,
      `History endpoint returned ok (failed: ${failedHistoryRequests.join(', ') || 'none'})`);

    const totalBars = await page.locator('.history-bar').count();
    assert(totalBars > 0, `Some history bars rendered (got ${totalBars})`);

    // Lane 1 must exist for the most recently edited sentence.
    const lane1 = await page.locator('.history-bar[data-lane="1"]').count();
    assert(lane1 > 0, `At least one lane-1 bar (got ${lane1})`);

    // Depth now reaches 4-ago: after four edit+sync rounds the edited
    // sentence carries a lane-4 bar (v1 vs the initial text).
    const lane4 = await page.locator('.history-bar[data-lane="4"]').count();
    assert(lane4 > 0, `At least one lane-4 bar (got ${lane4})`);

    // The ONE color rule (word-diff ratio, green/(green+red)):
    const colors = await page.evaluate(() => {
      const H = window.WriteSysHistory;
      return {
        appendMostly: H.diffColor('keep1 keep2 n1 n2 n3 n4 n5 n6 n7 n8', 'keep1 keep2'),
        removeMostly: H.diffColor('keep1 keep2', 'keep1 keep2 o1 o2 o3 o4 o5 o6 o7 o8'),
        rewriteHalf: H.diffColor('keep1 keep2 x y', 'keep1 keep2 a b'),
        exactly80: H.diffColor('keep1 keep2 n1 n2 n3 n4', 'keep1 keep2 gone'),
        identical: H.diffColor('same text here', 'same text here'),
        insert: H.diffColor('brand new sentence', null),
        whitespaceOnly: H.diffColor('a  b', 'a b'),
      };
    });
    assert(colors.appendMostly === 'green', `>=80% added words → green (${colors.appendMostly})`);
    assert(colors.removeMostly === 'red', `>=80% removed words → red (${colors.removeMostly})`);
    assert(colors.rewriteHalf === 'blue', `mixed change → blue (${colors.rewriteHalf})`);
    assert(colors.exactly80 === 'green', `exactly 0.80 → green (${colors.exactly80})`);
    assert(colors.identical === null, `identical → no bar (${colors.identical})`);
    assert(colors.insert === 'green', `insert → green (${colors.insert})`);
    assert(colors.whitespaceOnly === null, `whitespace-only → no bar (${colors.whitespaceOnly})`);

    const firstContainer = page.locator('.history-bar-container').first();
    await firstContainer.hover();
    await page.waitForSelector('#history-popup', { timeout: 3000 });
    const popupRows = await page.locator('#history-popup .history-popup-row').count();
    assert(popupRows >= 2, `Popup has >=2 rows (history + current) (got ${popupRows})`);
    const hasNow = await page.locator('#history-popup .history-popup-current').count();
    assert(hasNow === 1, `Popup includes current "now" row`);

    const editNone = await page.locator('#history-popup .history-popup-edit .history-popup-text').textContent();
    assert(editNone === '(none)', `Popup edit row shows (none) without a suggestion (got "${editNone}")`);

    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    const popupGone = await page.locator('#history-popup').count();
    assert(popupGone === 0, `Popup hides on mouseleave`);

    // ---- the EDIT bar: a mostly-added suggestion → green rightmost bar ----
    const sid = await page.evaluate(async (suffix) => {
      const el = document.querySelector('.history-bar-container');
      const id = el.dataset.sentenceId;
      const cur = window.WriteSysRenderer.sentenceMap[id];
      await window.WriteSysSuggestions.putSuggestion(id, cur + ' Plus a whole run of freshly suggested words appended.');
      return id;
    });
    await page.reload();
    await page.waitForSelector('.pagedjs_page', { timeout: 30000 });
    await page.waitForSelector(`.history-bar-container[data-sentence-id="${sid}"] .history-bar[data-lane="edit"]`,
      { timeout: 15000 });
    assert(true, 'EDIT bar renders for the suggested sentence');
    await page.locator(`.history-bar-container[data-sentence-id="${sid}"]`).first().hover();
    await page.waitForSelector('#history-popup', { timeout: 3000 });
    const editText = await page.locator('#history-popup .history-popup-edit .history-popup-text').textContent();
    assert(/freshly suggested words/.test(editText), `Popup edit row carries the suggestion (got "${editText.slice(0, 60)}…")`);

  } catch (e) {
    console.log(`✗ Test errored: ${e.message}`);
    failed = true;
  } finally {
    if (browser) await browser.close();

    // Leave the worker as the roster found it: the repo back at the
    // initial commit AND the DB re-bootstrapped from it. Resetting git
    // alone left the four tweaked versions as this sentence's history, so
    // the next test on this worker inherited it (test-suggestion-modal-e2e
    // S10 needs an unedited first sentence — 2026-10-18).
    try {
      git('reset', '--hard', initialCommit); ensureWorkerUniquified(REPO_DIR);
    } catch (e) {
      console.warn('restore failed (continuing):', e.message);
    }
    await resetTestManuscript();
  }

  if (failed) {
    console.log('\n❌ Test failed');
    process.exit(1);
  }
  console.log('\n✅ Test passed');
})().catch(err => {
  console.error('Unhandled error:', err);
  process.exit(1);
});
