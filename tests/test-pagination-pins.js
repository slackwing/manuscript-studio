// Pagination is the product: the fixture book's pages, pinned. For every
// page — which sentences open and close it, how many it holds, its margin
// boxes (folio, running heads) and its footnotes — and the page box itself.
// Sentences are named by their place in the book (ids differ per suite
// worker: each fixture copy has its own commit). A change that moves a line
// to another page fails here; regenerate the golden only for a deliberate
// change:  UPDATE_GOLDEN=1 node tests/test-pagination-pins.js
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');

const GOLDEN = path.join(__dirname, 'fixtures', 'pagination-golden.json');

function capture() {
  const order = new Map(window.WriteSysRenderer.currentSentences.map((s, i) => [s.id, i]));
  const at = (el) => (el ? order.get(el.dataset.sentenceId) : null);
  const pages = [...document.querySelectorAll('.pagedjs_pages > .pagedjs_page')];
  const box = pages[0] ? pages[0].getBoundingClientRect() : null;
  return {
    pageBox: box && [Math.round(box.width), Math.round(box.height)],
    pages: pages.map((p) => {
      const sents = [...p.querySelectorAll('.pagedjs_page_content .sentence[data-sentence-id]')];
      const margins = [...p.querySelectorAll('.pagedjs_margin-content')]
        .map((m) => getComputedStyle(m, '::after').content)
        .filter((c) => c && c !== 'none' && c !== 'normal' && c !== '""');
      const notes = [...p.querySelectorAll('.pagedjs_footnote_area .fn-body')];
      return {
        first: at(sents[0]),
        last: at(sents[sents.length - 1]),
        sentences: new Set(sents.map((s) => s.dataset.sentenceId)).size,
        margins,
        footnotes: notes.map((n) => at(n.closest('[data-sentence-id]') || n)),
      };
    }),
  };
}

(async () => {
  let failed = false;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);
    const got = await page.evaluate(capture);
    if (process.env.UPDATE_GOLDEN) {
      fs.writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n');
      console.log(`golden written: ${got.pages.length} pages`);
    } else {
      const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const ok = (name, a, b) => { console.log(`${same(a, b) ? '✅' : '❌'} ${name}${same(a, b) ? '' : ` — got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`}`); if (!same(a, b)) failed = true; };
      ok('the page box', got.pageBox, want.pageBox);
      ok('the page count', got.pages.length, want.pages.length);
      let moved = 0;
      want.pages.forEach((w, i) => {
        const g = got.pages[i];
        if (!same(g, w)) {
          if (moved++ < 5) console.log(`   page ${i + 1}: got ${JSON.stringify(g)}\n           want ${JSON.stringify(w)}`);
        }
      });
      ok('every page opens, closes, holds, folios and footnotes as pinned', moved, 0);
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
