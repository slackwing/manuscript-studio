// The space between two formatted words survives pagination: "**bold**
// *italic*" renders "<b>bold</b> <em>italic</em>" — a whitespace-only text
// node BETWEEN two elements — and Paged.js drops such a bare node when it
// lays out the continuation of a paragraph split across pages, so
// "bold italic" read "bolditalic" on every page after the split
// (2026-11-09). The sentence separator had the same lesson (SENT_SEP).
//
// One long paragraph of synthetic sentences, each with bold + italic pairs,
// through the real renderer and Paged.js, in Chromium and Firefox. It is
// the CONTINUATION of a sentence cut by the page break that loses the space
// (reproduced: "Line 43 keeps " | "<b>bold43</b><em>ital43</em>…"), so every
// fragment holding both words of a pair must read "boldN italN" — a pair
// the break itself falls between is cut there, legitimately.
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');

let failed = false;
const check = (name, ok, detail = '') => { console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failed = true; };

(async () => {
  for (const kind of ['chromium', 'firefox']) {
  const browser = await require('playwright')[kind].launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await waitForPagination(page);

    await page.evaluate(async () => {
      const R = window.WriteSysRenderer;
      const before = document.body.dataset.paginated;
      const sentences = [{ id: 'is-ch', sentence_id: 'is-ch', text: '&chapter#one{One}' }];
      for (let i = 0; i < 90; i++) {
        const text = `${i === 0 ? '\n\t' : ''}Line ${i} keeps **bold${i}** *ital${i}* and __strong${i}__ _slant${i}_ beside each other, then runs on a little. `;
        sentences.push({ id: `is-${i}`, sentence_id: `is-${i}`, text });
      }
      R.currentSentences = sentences;
      R.sentenceMap = Object.fromEntries(sentences.map((s) => [s.id, s.text]));
      const S = window.WriteSysSuggestions;
      if (S) { S.rows = []; S.rebuildMaps(); }
      await R.renderManuscript();
      await new Promise((res) => {
        const tick = () => (document.body.dataset.paginated !== before ? res() : setTimeout(tick, 50));
        tick();
      });
    });

    const r = await page.evaluate(() => {
      const frags = [...document.querySelectorAll('.pagedjs_pages .sentence[data-sentence-id^="is-"]')];
      const ids = new Map();
      frags.forEach((f) => ids.set(f.dataset.sentenceId, (ids.get(f.dataset.sentenceId) || 0) + 1));
      const bad = [];
      for (const f of frags) {
        const i = f.dataset.sentenceId.slice(3);
        const text = f.textContent;
        for (const [a, b] of [[`bold${i}`, `ital${i}`], [`strong${i}`, `slant${i}`]]) {
          if (text.includes(a) && text.includes(b) && !text.includes(`${a} ${b}`)) bad.push(`${f.dataset.sentenceId}:${a}`);
        }
      }
      return {
        pages: document.querySelectorAll('.pagedjs_pages .pagedjs_page').length,
        split: [...ids.values()].filter((n) => n > 1).length,
        bad,
      };
    });
    check(`${kind}: the paragraph spans several pages, cutting sentences`, r.pages >= 3 && r.split >= 2, `${r.pages} pages, ${r.split} split sentences`);
    check(`${kind}: every bold + italic pair keeps its space, split sentences too`, r.bad.length === 0, r.bad.join(', '));
  } catch (e) {
    console.error('Test crashed:', e);
    failed = true;
  } finally {
    await browser.close();
  }
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
