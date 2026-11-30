// The passes after pagination (footnote numbers, attention overlays, phone
// scaling, note bars, …) run on the NEW page tree only. Paged.js fires its
// afterRendered hook while the previous tree is still in the document; the
// passes ran there and walked both trees (reader review F1–F4): footnote
// numbers continued from the old book into the new one after any re-render.
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');

(async () => {
  let failed = false;
  let checks = 0;
  const check = (n, ok, extra) => { checks++; console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed = true; };
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);

    // A book with NO chapter (the count never resets) and two footnotes.
    const render = () => page.evaluate(async () => {
      const R = window.WriteSysRenderer;
      const before = document.body.dataset.paginated;
      await R.renderManuscript();
      await new Promise((res) => {
        const tick = () => (document.body.dataset.paginated !== before ? res() : setTimeout(tick, 50));
        tick();
      });
      return {
        marks: [...document.querySelectorAll('.pagedjs_pages [data-footnote-call]')].map((c) => c.getAttribute('data-fn-mark')),
        trees: document.querySelectorAll('.pagedjs_pages').length,
      };
    });
    await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      const prose = 'The evening settled over the valley like a long held breath. ';
      const sentences = [];
      for (let i = 0; i < 12; i++) {
        let text = prose + `Sentence ${i} carries on.`;
        if (i === 2) text += '&footnote{First note.}';
        if (i === 7) text += '&footnote{Second note.}';
        sentences.push({ id: `rp-${i}`, sentence_id: `rp-${i}`, text: text + ' ' });
      }
      R.currentSentences = sentences;
      R.sentenceMap = Object.fromEntries(sentences.map((s) => [s.id, s.text]));
      if (window.WriteSysSuggestions) { window.WriteSysSuggestions.rows = []; window.WriteSysSuggestions.rebuildMaps(); }
    });
    const first = await render();
    check('first render numbers the notes 1, 2', JSON.stringify(first.marks) === '["1","2"]', JSON.stringify(first));
    const second = await render();
    check('a re-render numbers them 1, 2 again (not 3, 4)', JSON.stringify(second.marks) === '["1","2"]', JSON.stringify(second));
    check('…and one page tree is left', second.trees === 1, String(second.trees));
  } catch (e) {
    console.error(e);
    failed = true;
  } finally {
    await browser.close();
  }
  if (checks === 0) failed = true;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
