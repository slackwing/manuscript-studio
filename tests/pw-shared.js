// Preloaded via NODE_OPTIONS by test-all.sh: transparently reroutes
// chromium.launch() to the suite's shared browser server (MS_TEST_WS).
// Tests stay untouched — browser.close() on a connected browser only
// disconnects, leaving the server for the next test. Standalone runs
// (no MS_TEST_WS) launch their own browser exactly as before.
//
// Coverage (opt-in): with MS_JS_COVERAGE_DIR set, every page a test opens
// records V8 JS coverage, flushed to <dir>/<test>-<pid>-<n>.json when the
// page/browser closes or the process exits. scripts/js-coverage-report.js
// merges the files into a per-file function-coverage table.
const pw = require('playwright');
const fs = require('fs');
const path = require('path');

const COVERAGE_DIR = process.env.MS_JS_COVERAGE_DIR || '';

const origLaunch = pw.chromium.launch.bind(pw.chromium);
pw.chromium.launch = async function patchedLaunch(opts) {
  const browser = process.env.MS_TEST_WS
    ? await pw.chromium.connect(process.env.MS_TEST_WS)
    : await origLaunch(opts);
  return COVERAGE_DIR ? withCoverage(browser) : browser;
};

// ---- coverage ------------------------------------------------------------
const tracked = new Set(); // pages with coverage running
let seq = 0;
const testName = path.basename(process.argv[1] || 'test', '.js');

async function startOn(page) {
  try {
    await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false });
    tracked.add(page);
  } catch (e) { /* not a Chromium page / already closed */ }
  return page;
}

async function flush(page) {
  if (!tracked.delete(page)) return;
  let entries;
  try { entries = await page.coverage.stopJSCoverage(); } catch (e) { return; }
  // Keep it small: no sources (the report reads them from web/), app scripts only.
  const slim = entries
    .filter((e) => /\.(m?js)(\?|$)/.test(e.url) && !/\/vendor\//.test(e.url))
    .map((e) => ({ url: e.url, functions: e.functions }));
  if (!slim.length) return;
  fs.mkdirSync(COVERAGE_DIR, { recursive: true });
  fs.writeFileSync(path.join(COVERAGE_DIR, `${testName}-${process.pid}-${seq++}.json`), JSON.stringify(slim));
}
const flushAll = () => Promise.all([...tracked].map(flush));

function wrapContext(context) {
  const newPage = context.newPage.bind(context);
  context.newPage = async (...a) => startOn(await newPage(...a));
  context.on('page', (p) => { if (!tracked.has(p)) startOn(p); }); // popups
  return context;
}

function withCoverage(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => wrapContext(await newContext(...a));
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    wrapContext(page.context());
    return startOn(page);
  };
  const close = browser.close.bind(browser);
  browser.close = async (...a) => { await flushAll(); return close(...a); };
  return browser;
}

if (COVERAGE_DIR) {
  // Tests end with process.exit(code), often without closing the browser:
  // flush first, then really exit.
  const realExit = process.exit.bind(process);
  let exiting = false;
  process.exit = (code) => {
    if (exiting) return;
    exiting = true;
    flushAll().catch(() => {}).finally(() => realExit(code));
  };
}
