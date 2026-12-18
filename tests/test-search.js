// Search (internal/search, search.html): the top bar suggests TITLES only
// (exact phrase); Enter opens a search tab — 🔍 + the terms, a new tab every
// time. The page shows every note holding the phrase once per occurrence
// (the live note, scrolled to that occurrence and marked), then a card per
// occurrence in pads, sketches and the manuscript, newest first; a card opens
// its source as a tab at the spot (a pad flashes the words).
const { chromium } = require('playwright');
const {
  TEST_URL, TEST_MANUSCRIPT_ID, cleanupTestNotes, loginAsTestUser, seedNote, psql, tabFrame,
} = require('./test-utils');

const HOME_URL = new URL('home.html', TEST_URL).href;
const PHRASE = 'payload ridge'; // the test manuscript holds "the Payload ridge" once

(async () => {
  console.log('=== search ===\n');
  let failed = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) failed++;
  };

  await cleanupTestNotes();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1400, height: 1000 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  try {
    await loginAsTestUser(page);
    await page.goto(HOME_URL);
    await page.waitForSelector('.home-section', { timeout: 20000 });

    // --- seed: a pad whose PROSE holds the phrase deep down, a sketch in it,
    // a pad whose TITLE holds it, and a long note holding it twice ---
    const api = (method, url, body) => page.evaluate(async ([m, u, b]) => {
      const r = await window.WriteSysHttp[m](u, b);
      return r;
    }, [method, url, body]);
    const pad = (await api('post', 'api/scratchpads', { title: 'Ridge walk' })).scratchpad_id;
    const titled = (await api('post', 'api/scratchpads', { title: 'Payload Ridge plan' })).scratchpad_id;
    const sk = await api('post', 'api/sketches', { mode: 'new', scratchpad_id: pad });
    const variationId = sk.variation.variation_id;
    await api('put', `api/variations/${variationId}`, { text: 'The van stalled.\n\tThey climbed the payload ridge on foot.' });
    const filler = Array.from({ length: 40 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `Filler line ${i}.` }] }));
    const doc = {
      type: 'doc',
      content: [
        { type: 'sketch', attrs: { variationId } },
        ...filler,
        { type: 'paragraph', content: [{ type: 'text', text: 'At dusk we reached the Payload  Ridge again.' }] },
        ...filler,
      ],
    };
    await api('put', `api/scratchpads/${pad}`, { title: 'Ridge walk', doc });
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const noteId = seedNote({ body: ['first payload ridge here', ...lines, 'and payload ridge again', ...lines].join('\n') });
    // Newest first: the sketch was written after the pad, the manuscript long before.
    psql(`UPDATE variation SET created_at = now() + interval '1 minute' WHERE variation_id = ${variationId};`);

    // --- the top bar: titles only; Enter searches ---
    await page.fill('#gs-input', 'PAYLOAD   ridge');
    await page.waitForSelector('#gs-dropdown:not([hidden]) .gs-go.active', { timeout: 10000 });
    const drop = await page.evaluate(() => ({
      go: document.querySelector('.gs-go .gs-title').textContent,
      titles: [...document.querySelectorAll('.gs-item .gs-title')].map((t) => t.textContent),
    }));
    check('the dropdown lists the pad whose TITLE holds the phrase, not the one whose text does',
      drop.titles.length === 1 && drop.titles[0] === 'Payload Ridge plan', JSON.stringify(drop.titles));
    check('its first row is the search itself, selected', drop.go === 'PAYLOAD   ridge'.trim());
    await page.keyboard.press('Enter');
    const frame = await tabFrame(page, '#ms-tab-panels iframe[src*="search.html"].active', 20000);
    const tab = await page.evaluate(() => {
      const t = document.querySelector('.ms-tab-search');
      return t && { terms: t.querySelector('.ms-tab-terms').textContent, icon: !!t.querySelector('svg'), active: t.classList.contains('active') };
    });
    check('Enter opens a search tab: 🔍 + the terms', !!tab && tab.icon && tab.terms === 'PAYLOAD ridge' && tab.active, JSON.stringify(tab));

    // --- notes: one tile per occurrence, scrolled to it, marked ---
    await frame.waitForSelector('.note-tile .note-find-mark', { timeout: 20000 });
    // Revealed once the hand (Caveat) has loaded: the later copy sits scrolled.
    await frame.waitForFunction(() => {
      const boxes = [...document.querySelectorAll('.note-tile .note-container')];
      return document.fonts.status === 'loaded' && boxes.length === 2 && boxes[1].scrollTop > 0;
    }, null, { timeout: 10000, polling: 100 }).catch(() => {});
    const notes = await frame.evaluate(() => [...document.querySelectorAll('.note-tile')].map((t) => {
      const box = t.querySelector('.note-container');
      const mark = t.querySelector('.note-find-mark');
      const b = box.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      const ta = t.querySelector('.note-input');
      return {
        id: t.dataset.noteId, mark: mark.textContent, scrollTop: Math.round(box.scrollTop),
        visible: m.top >= b.top - 1 && m.bottom <= b.bottom + 1,
        unclipped: ta.clientHeight >= ta.scrollHeight - 1, // the text scrolls in its box, never inside the textarea
      };
    }));
    check('the note shows twice — once per occurrence', notes.length === 2 && notes.every((n) => n.id === String(noteId)), JSON.stringify(notes));
    check('each copy marks the phrase, in view in its own scrolled text',
      notes.length === 2 && notes.every((n) => n.mark.toLowerCase() === PHRASE && n.visible), JSON.stringify(notes));
    check('the whole text is there to scroll through (the textarea is never clipped)', notes.length === 2 && notes.every((n) => n.unclipped), JSON.stringify(notes));
    check('the second copy is scrolled further down than the first', notes.length === 2 && notes[1].scrollTop > notes[0].scrollTop + 100,
      notes.map((n) => n.scrollTop).join(' vs '));

    // --- cards: one per occurrence, newest first ---
    const cards = await frame.evaluate(() => [...document.querySelectorAll('.search-card')].map((c) => ({
      kind: [...c.classList].find((k) => /^search-card-(pad|sketch|manuscript)$/.test(k)),
      mark: c.querySelector('mark').textContent,
      text: c.querySelector('.search-card-text').textContent,
      href: c.getAttribute('href') || '',
    })));
    check('cards: the sketch, then the pad, then the manuscript',
      cards.map((c) => c.kind).join(',') === 'search-card-sketch,search-card-pad,search-card-manuscript', cards.map((c) => c.kind).join(','));
    const padCard = cards.find((c) => c.kind === 'search-card-pad');
    check('a card shows lines around the match, cut with an ellipsis',
      !!padCard && /^…/.test(padCard.text) && /Filler line 39\.\nAt dusk we reached the Payload {2}Ridge again\.\nFiller line 0\./.test(padCard.text.replace(/…/g, '')), padCard && JSON.stringify(padCard.text));

    // --- a second Enter is a second search tab ---
    await page.fill('#gs-input', PHRASE);
    await page.waitForSelector('#gs-dropdown:not([hidden]) .gs-go.active', { timeout: 10000 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.ms-tab-search').length === 2, null, { timeout: 10000, polling: 100 });
    check('each Enter opens its own search tab', true);
    await page.click('.ms-tab-search >> nth=0');
    const first = await tabFrame(page, '#ms-tab-panels iframe[src*="search.html"].active', 10000);

    // --- copies follow each other's edits ---
    const tas = await first.$$('.note-tile .note-input');
    await tas[0].click({ position: { x: 30, y: 10 } }); // the visible top — the text scrolls in its box
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' EDITED');
    await first.waitForFunction(() => {
      const t = document.querySelectorAll('.note-tile .note-input');
      return t.length === 2 && t[1].value.endsWith('EDITED') && !!t[1].closest('.note-tile').querySelector('.note-find-mark');
    }, null, { timeout: 15000, polling: 100 });
    check('an edit in one copy reaches the other, which still marks its occurrence', true);

    // --- the pad card opens the pad at the words and flashes them ---
    await first.click('.search-card-pad');
    const padFrame = await tabFrame(page, `#ms-tab-panels iframe[src*="scratchpad_id=${pad}"].active`, 20000);
    const flashed = async (f) => f.waitForFunction(() => {
      const h = window.CSS && CSS.highlights && CSS.highlights.get('ms-find-flash');
      if (!h) return null;
      const r = [...h][0];
      return r && r.toString();
    }, null, { timeout: 20000, polling: 100 }).then((h) => h.jsonValue()).catch(() => null);
    const padHit = await flashed(padFrame);
    check('the pad flashes the found words', !!padHit && padHit.replace(/\s+/g, ' ').toLowerCase() === PHRASE, String(padHit));
    const inView = await padFrame.evaluate(() => {
      const r = [...CSS.highlights.get('ms-find-flash')][0].getBoundingClientRect();
      const h = document.querySelector('.spm-editor').getBoundingClientRect();
      return r.top >= h.top && r.bottom <= h.bottom;
    }).catch(() => false);
    check('…scrolled into view', inView);

    // --- the sketch card: the same pad, the words inside the widget ---
    await padFrame.evaluate(() => CSS.highlights.delete('ms-find-flash'));
    await page.click('.ms-tab-search >> nth=0');
    await (await tabFrame(page, '#ms-tab-panels iframe[src*="search.html"].active', 10000)).click('.search-card-sketch');
    const sketchHit = await flashed(padFrame);
    check('the sketch card flashes the words inside the sketch widget', !!sketchHit && sketchHit.toLowerCase() === PHRASE, String(sketchHit));

    // --- the manuscript card opens the book at the sentence ---
    await page.click('.ms-tab-search >> nth=0');
    await (await tabFrame(page, '#ms-tab-panels iframe[src*="search.html"].active', 10000)).click('.search-card-manuscript');
    const book = await tabFrame(page, `#ms-tab-panels iframe[src*="manuscript_id=${TEST_MANUSCRIPT_ID}"].active`, 30000);
    await book.waitForSelector('.sentence', { timeout: 30000 });
    const at = await book.evaluate(() => decodeURIComponent((location.hash.match(/at=([^&]+)/) || [])[1] || ''));
    const holds = at && await book.evaluate((id) => {
      const s = document.querySelector(`.sentence[data-sentence-id="${CSS.escape(id)}"]`);
      return !!s;
    }, at);
    check('the manuscript card opens the book at the sentence (#at=)', !!holds, at);

    check('no page errors', errs.length === 0, errs.join(' | '));
  } catch (e) {
    console.error(e);
    failed++;
  } finally {
    await browser.close();
    await cleanupTestNotes();
  }
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
