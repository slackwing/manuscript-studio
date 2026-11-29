// &placeholder rendering end-to-end (PLACEHOLDER_PLAN.md v2): an inline
// sentences-unit placeholder renders as a grey lorem run inside its host
// sentence, a block paragraphs-unit placeholder renders N grey lorem
// paragraphs that are ONE sentence and lists in the outline exactly like an
// anchor, and a mis-syntaxed placeholder — including the old fourth
// {details} arg — prints as literal prose. Uses the suggestion preview path
// (same technique as test-structural-suggestion.js) so the fixture
// manuscript is untouched.
const { chromium } = require('playwright');
const {
  TEST_URL,
  cleanupTestAnnotations, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

(async () => {
  console.log('=== &placeholder rendering ===\n');
  let failed = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) failed++;
  };

  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1400, height: 1200 });
  page.on('dialog', async d => { try { await d.dismiss(); } catch (e) {} });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  const suggested = []; // sentence ids to clean up

  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await waitForPagination(page);

    // Four distinct prose sentences to suggest on (document order: the
    // chapter must precede the block placeholder so the placeholder's
    // outline row attaches to it; the fourth sits well after, for a
    // two-heading suggestion of its own).
    const targets = await page.evaluate(() => {
      const spans = Array.from(document.querySelectorAll('p .sentence'))
        .filter(s => s.textContent.trim().length > 20);
      const ids = [];
      for (const s of spans) {
        if (!ids.includes(s.dataset.sentenceId)) ids.push(s.dataset.sentenceId);
      }
      return [ids[0], ids[1], ids[2], ids[40]];
    });
    check('found four target sentences', targets.every(Boolean), targets.join(', '));
    if (!targets.every(Boolean)) throw new Error('not enough target sentences');
    const [chapterId, inlineId, blockId, twoHeadsId] = targets;

    const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
    const put = async (id, text) => {
      const status = await page.evaluate(async ({ id, csrf, text }) => {
        const r = await fetch(`api/sentences/${id}/suggestion`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ text }),
        });
        return r.status;
      }, { id, csrf, text });
      if (status === 200) suggested.push(id);
      return status;
    };

    // A chapter above the placeholders, so the outline has a section row
    // whose page count must run PAST the anchor-style placeholder row.
    const st0 = await put(chapterId, '&chapter{The Keg Party}');
    check('chapter suggestion PUT accepted', st0 === 200, `status ${st0}`);

    // Inline: sentences-unit placeholder mid-sentence, plus two mis-syntaxed
    // ones that must print as literal prose — a bad unit, and the old
    // four-arg form with {details}.
    const st1 = await put(inlineId,
      'She waited on the platform. &placeholder#reunion{sentences}{l}{Reunion beat} The end came quietly, and also &placeholder{words} stayed literal, as did &placeholder{sentences}{s}{}{legacy details}.');
    check('inline suggestion PUT accepted', st1 === 200, `status ${st1}`);

    // Block: paragraphs-unit placeholder as the sentence's whole text, WITH
    // a leading paragraph-indent marker — the first filler paragraph must
    // honor it (regression: markers were dropped for block placeholders).
    const st2 = await put(blockId,
      '\n\t&placeholder#the-argument{paragraphs}{s}{The argument}');
    check('block suggestion PUT accepted', st2 === 200, `status ${st2}`);

    // ONE sentence carrying TWO chapter headings with an xxl placeholder
    // between (a restructuring suggestion, 2026-11-28): the outline must
    // address each heading, not the sentence — or both rows share the first
    // heading's page and the second swallows the placeholder's pages.
    const st3 = await put(twoHeadsId,
      '\n&chapter{The Airport}\n\nArriving at the airport, I exited without looking.\n\n&placeholder{paragraphs}{xxl}\n\n&chapter{Basement Two}\n\n\tAfter the airport, the basement again.');
    check('two-heading suggestion PUT accepted', st3 === 200, `status ${st3}`);

    await page.reload();
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await waitForPagination(page);

    // --- inline form ---
    const inline = await page.evaluate((id) => {
      const span = document.querySelector(`.pagedjs_pages .sentence[data-sentence-id="${id}"]`);
      if (!span) return { found: false };
      const ph = span.querySelector('.ph');
      const phStyle = ph && getComputedStyle(ph);
      const text = ph ? ph.textContent : '';
      return {
        found: true,
        hasPh: !!ph,
        color: phStyle ? phStyle.color : '',
        lorem: /^Lorem ipsum dolor sit amet/.test(text),
        sentences: (text.match(/[.?](\s|$)/g) || []).length,
        unselectable: phStyle ? phStyle.userSelect === 'none' : false,
        chip: !!span.querySelector('.ph-chip'),
        literalUnit: /&placeholder\{words\}/.test(span.textContent),
        literalLegacy: /&placeholder\{sentences\}\{s\}\{\}\{legacy details\}/.test(span.textContent),
      };
    }, inlineId);
    check('inline .ph rendered inside host sentence', inline.found && inline.hasPh);
    // The host sentence is a suggestion preview, so the run reads suggested-blue.
    check('inline filler is visible lorem ipsum', inline.lorem === true);
    check('inline run has l = 5 sentences', inline.sentences === 5, String(inline.sentences));
    check('a suggested placeholder reads blue like other suggested text', inline.color === 'rgb(42, 111, 176)', inline.color);
    check('filler is unselectable', inline.unselectable === true);
    check('no details chip anywhere', inline.chip === false);
    check('mis-syntaxed &placeholder{words} prints as literal prose', inline.literalUnit === true);
    check('the old four-arg {details} form prints as literal prose', inline.literalLegacy === true);

    // --- block form ---
    const block = await page.evaluate((id) => {
      // paged.js may split the block across pages — query across fragments,
      // and only THIS placeholder's (the two-heading sentence has its own).
      const divs = Array.from(document.querySelectorAll('.pagedjs_pages .cmd-placeholder'))
        .filter(d => d.querySelector(`.sentence[data-sentence-id="${id}"]`));
      if (divs.length === 0) return { found: false };
      const phs = divs.flatMap(d => Array.from(d.querySelectorAll('p .ph')));
      const first = phs[0] ? getComputedStyle(phs[0]) : null;
      return {
        found: true,
        // A split paragraph clones its <p> across fragments, so >= 2.
        paragraphs: phs.length,
        color: first ? first.color : '',
        lorem: phs.every(p => /^(Lorem ipsum|Sed ut perspiciatis|At vero eos)/.test(p.textContent) || p.textContent.length > 0),
        firstLorem: phs[0] ? /^Lorem ipsum dolor/.test(phs[0].textContent) : false,
        oneSentence: phs.length > 0 && phs.every(p => p.dataset.sentenceId === id),
        overlay: !!document.querySelector('.pagedjs_pages .cmd-placeholder .ph-overlay, .pagedjs_pages .ph-chip-block'),
        carriesSentenceId: divs.some(d => !!d.querySelector(`.sentence[data-sentence-id="${id}"]`)),
      };
    }, blockId);
    check('block placeholder rendered', block.found === true);
    const indented = await page.evaluate(() =>
      !!document.querySelector('.pagedjs_pages .cmd-placeholder p:first-of-type.indented'));
    check('leading \\n\\t marker indents the first filler paragraph', indented === true);
    check('block has >= 2 lorem paragraphs (s = 2)', block.paragraphs >= 2, String(block.paragraphs));
    check('block starts at the start of the passage', block.firstLorem === true);
    check('suggested block reads blue', block.color === 'rgb(42, 111, 176)', block.color);
    check('every filler paragraph is the SAME sentence (one id)', block.oneSentence === true);
    check('no overlay chip', block.overlay === false);
    check('block region carries its sentence id', block.carriesSentenceId === true);

    // --- outline: placeholder lists exactly like an anchor ---
    const outline = await page.evaluate(() => {
      const item = Array.from(document.querySelectorAll('.outline-item.outline-anchor'))
        .find(n => /The argument/.test(n.textContent));
      return item ? { cls: item.className, text: item.textContent.trim() } : null;
    });
    check('outline lists the placeholder as an anchor row', !!outline, outline && outline.cls);

    // --- outline page count: a chapter's span runs PAST anchor rows ---
    await page.waitForTimeout(800); // updatePageInfo settles post-pagination
    const pageInfo = await page.evaluate(() => {
      const totalPages = document.querySelectorAll('.pagedjs_page').length;
      const ch = Array.from(document.querySelectorAll('.outline-item.outline-chapter'))
        .find(n => /The Keg Party/.test(n.textContent));
      const count = ch ? (ch.querySelector('.outline-count') || {}).textContent : null;
      const start = ch ? (ch.querySelector('.outline-page') || {}).textContent : null;
      return { totalPages, count, start };
    });
    // The chapter runs to the NEXT section row (The Airport) — the
    // anchor-style placeholder row inside it must not cut it off.
    const twoHeads = await page.evaluate(() => {
      const pages = Array.from(document.querySelectorAll('.pagedjs_page'));
      const pageOf = (el) => { const p = el && el.closest('.pagedjs_page'); return p ? pages.indexOf(p) + 1 : 0; };
      const row = (re) => {
        const n = Array.from(document.querySelectorAll('.outline-item.outline-chapter')).find(x => re.test(x.textContent));
        return n ? { id: n.dataset.sentenceId, head: n.dataset.head, start: parseInt((n.querySelector('.outline-page') || {}).textContent, 10), count: (n.querySelector('.outline-count') || {}).textContent } : null;
      };
      const h3 = (re) => Array.from(document.querySelectorAll('.pagedjs_pages h3.cmd-chapter')).find(h => re.test(h.textContent));
      return { airport: row(/The Airport/), basement: row(/Basement Two/), airportPage: pageOf(h3(/The Airport/)), basementPage: pageOf(h3(/Basement Two/)) };
    });
    const expectedSpan = (pageInfo.start && twoHeads.airport)
      ? `${Math.max(1, twoHeads.airport.start - parseInt(pageInfo.start, 10))}pp` : null;
    check('chapter page count runs past the placeholder row',
      !!pageInfo.count && pageInfo.count === expectedSpan,
      `count ${pageInfo.count}, start ${pageInfo.start}, airport starts ${twoHeads.airport && twoHeads.airport.start}`);

    // --- two headings in ONE sentence: each row addresses its own heading ---
    check('both headings of the two-heading sentence list as chapters, same sentence id, heads 0 and 1',
      !!twoHeads.airport && !!twoHeads.basement && twoHeads.airport.id === twoHeads.basement.id
        && twoHeads.airport.head === '0' && twoHeads.basement.head === '1', JSON.stringify(twoHeads));
    check('The Airport row starts on its own heading\'s page',
      !!twoHeads.airport && twoHeads.airport.start === twoHeads.airportPage, JSON.stringify(twoHeads));
    check('Basement Two row starts on ITS heading\'s page (after the xxl placeholder), not the sentence\'s first',
      !!twoHeads.basement && twoHeads.basement.start === twoHeads.basementPage && twoHeads.basementPage > twoHeads.airportPage, JSON.stringify(twoHeads));
    check('The Airport spans the placeholder\'s pages',
      !!twoHeads.airport && parseInt(twoHeads.airport.count, 10) === twoHeads.basementPage - twoHeads.airportPage && parseInt(twoHeads.airport.count, 10) >= 3,
      JSON.stringify(twoHeads));
    // Clicking the second row goes to ITS heading, not the sentence's first.
    await page.evaluate(() => {
      const n = Array.from(document.querySelectorAll('.outline-item.outline-chapter')).find(x => /Basement Two/.test(x.textContent));
      n.click();
    });
    await page.waitForTimeout(900);
    const clicked = await page.evaluate(() => {
      const flashed = document.querySelector('.pagedjs_pages .flash-highlight');
      const h = flashed && flashed.closest('h3');
      return h ? h.textContent.trim() : (flashed ? flashed.textContent.slice(0, 40) : null);
    });
    check('clicking the Basement Two row lands on the Basement Two heading', clicked === 'Basement Two', String(clicked));

    check('no page errors', errs.length === 0, errs.join('; '));
  } finally {
    try {
      const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
      for (const id of suggested) {
        await page.evaluate(async ({ id, csrf }) => {
          await fetch(`api/sentences/${id}/suggestion`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
        }, { id, csrf });
      }
    } catch (e) { /* best effort */ }
    await cleanupTestAnnotations();
    await browser.close();
  }

  console.log(failed === 0 ? '\n✅ Test passed' : `\n❌ ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch(err => { console.error('Test crashed:', err); process.exit(1); });
