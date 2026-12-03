// Golden render corpus (reader review §8 test 1): every case in
// fixtures/render-cases.js rendered by the real page's
// renderSentencesToHTML must equal fixtures/render-golden.json — the
// characterization that lets the fragment renderer move out of renderer.js
// unchanged. MS_UPDATE_GOLDEN=1 re-captures (review the diff before
// committing it). The suggestion maps, viewer, gates, marker map and slug
// map are set per case and restored after.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');
const cases = require('./fixtures/render-cases');

const GOLDEN = path.join(__dirname, 'fixtures', 'render-golden.json');
const update = process.env.MS_UPDATE_GOLDEN === '1';

(async () => {
  let failed = false;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const got = await page.evaluate((cases) => {
      const S = window.WriteSysSuggestions;
      const A = window.WriteSysActions;
      const MS = window.WriteSysMarkerSymbols;
      const O = window.WriteSysOutline;
      const saved = {
        render: S.renderBySentenceId, rows: S.renderRowBySentence, stale: S.staleBySentence, viewer: S.viewer,
        has: A.has, display: MS.display, map: MS.map, slugMap: O && O.slugMap,
      };
      const out = {};
      try {
        for (const c of cases) {
          const gates = c.gates || { markers: false, glyphs: false };
          S.renderBySentenceId = c.sug || {};
          S.renderRowBySentence = c.rows || {};
          S.staleBySentence = c.stale || {};
          S.viewer = c.viewer || '';
          A.has = (mid, action) => (action === 'see-markers' ? gates.markers
            : action === 'manage-suggestions' ? gates.glyphs
              : action === 'see-attention' ? !!gates.zones : saved.has.call(A, mid, action));
          MS.display = !!gates.markers;
          MS.map = c.markerMap || {};
          if (O) O.slugMap = c.slugMap || {};
          out[c.name] = window.WriteSysRenderHTML.renderSentencesToHTML(c.sentences);
        }
      } finally {
        S.renderBySentenceId = saved.render; S.renderRowBySentence = saved.rows;
        S.staleBySentence = saved.stale; S.viewer = saved.viewer;
        A.has = saved.has; MS.display = saved.display; MS.map = saved.map;
        if (O) O.slugMap = saved.slugMap;
      }
      return out;
    }, cases);

    if (update) {
      fs.writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n');
      console.log(`✍️  captured ${Object.keys(got).length} cases into ${path.relative(process.cwd(), GOLDEN)}`);
    } else {
      const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
      for (const c of cases) {
        const ok = want[c.name] !== undefined && got[c.name] === want[c.name];
        console.log(`${ok ? '✅' : '❌'} ${c.name}`);
        if (!ok) {
          failed = true;
          console.log(`   want: ${want[c.name]}\n   got:  ${got[c.name]}`);
        }
      }
      const stale = Object.keys(want).filter((k) => !cases.some((c) => c.name === k));
      if (stale.length) { failed = true; console.log('❌ golden entries with no case:', stale); }
    }
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await browser.close();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
