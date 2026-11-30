// The shared uncreated note (note-uncreated.mjs buildUncreatedNote, 2026-11-29):
// the grey create card every host uses, which can be handed DEFAULTS — a
// board's prescription — and then looks like the note it will become: the
// colour tints it, the tags sit as chips, fixed dims are static chips; and
// typing / a colour / a type CREATES through onCreate. Without defaults it
// is the familiar grey card (rainbow circle, live type chip, "+ tag").
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');

(async () => {
  console.log('=== uncreated note with defaults ===\n');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  page.on('pageerror', (e) => console.log('   PAGEERROR', e.message.slice(0, 160)));
  let failed = 0;
  const check = (n, ok, extra) => { console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
  await loginAsTestUser(page);
  await page.goto(TEST_URL);
  await waitForPagination(page);

  const built = await page.evaluate(() => {
    const W = window.WriteSysNoteWidget;
    const host = document.createElement('div');
    host.className = 'sticky-note-grid';
    host.id = 'ud-host';
    host.style.cssText = 'position:fixed;left:20px;top:20px;z-index:99999;background:#fff;padding:10px';
    document.body.appendChild(host);
    window.__udCalls = [];
    const onCreate = async (text, dims, ta) => { window.__udCalls.push({ text, dims, live: ta.value }); return { note_id: 1 }; };
    const a = W.buildUncreatedNote({ variant: 'first', defaults: { color: 'blue', tags: ['puzzle', 'Keep'], task_type: 'hone', priority: 'must', impact: 'chapter', blocked: true }, placeholder: 'A puzzle…', onCreate });
    a.id = 'ud-a';
    const b = W.buildUncreatedNote({ variant: 'subsequent', onCreate });
    b.id = 'ud-b';
    host.appendChild(a); host.appendChild(b);
    const bg = (el) => getComputedStyle(el).backgroundColor;
    const blue = getComputedStyle(document.documentElement).getPropertyValue('--sticky-blue').trim();
    const probe = document.createElement('div'); probe.style.background = blue; document.body.appendChild(probe); const blueRGB = getComputedStyle(probe).backgroundColor; probe.remove();
    const chips = (el) => [...el.querySelectorAll('.tags-list > .tag-chip')].map((c) => c.className.replace('tag-chip', '').trim() + ':' + c.textContent.trim());
    return {
      aClass: a.className, aBg: bg(a), blueRGB, aChips: chips(a), aPlaceholder: a.querySelector('.note-input').placeholder,
      aCircle: a.querySelector('.sticky-note-color-circle').className, aPaletteDots: a.querySelectorAll('.sticky-note-palette .color-circle').length,
      aWidth: Math.round(a.getBoundingClientRect().width), std: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sticky-note-width')),
      bClass: b.className, bPlus: !!b.querySelector('.uncreated-plus'), bChips: chips(b), bCircle: b.querySelector('.sticky-note-color-circle').className,
      bTypeLive: !!b.querySelector('.tags-list .dim-type .dim-label'),
    };
  });
  check('with defaults: the card wears the colour it will be born in (blue, no grey)', /color-blue/.test(built.aClass) && /has-defaults/.test(built.aClass) && built.aBg === built.blueRGB, JSON.stringify({ cls: built.aClass, bg: built.aBg, blue: built.blueRGB }));
  check('with defaults: fixed type / priority / impact / blocked are static chips, the tags quiet chips, then "+ tag"',
    JSON.stringify(built.aChips) === JSON.stringify(['dim-chip dim-type:hone', 'dim-chip dim-priority:must', 'dim-chip dim-impact:chapter', 'dim-chip dim-blocked-ro:blocked', 'default-tag:puzzle', 'default-tag:Keep', 'new-tag:+ tag']), JSON.stringify(built.aChips));
  check('with defaults: the circle wears the colour; the palette offers the other five; the placeholder is the host\'s', /color-blue/.test(built.aCircle) && built.aPaletteDots === 5 && built.aPlaceholder === 'A puzzle…', JSON.stringify({ c: built.aCircle, dots: built.aPaletteDots, ph: built.aPlaceholder }));
  check('it is the standard sticky note width (N15)', built.aWidth === Math.round(built.std), `${built.aWidth} vs ${built.std}`);
  check('without defaults: the familiar grey + card — rainbow circle, a LIVE type chip, "+ tag"', /subsequent-uncreated/.test(built.bClass) && built.bPlus && /rainbow/.test(built.bCircle) && built.bTypeLive && built.bChips[built.bChips.length - 1] === 'new-tag:+ tag' && !/has-defaults/.test(built.bClass), JSON.stringify({ cls: built.bClass, chips: built.bChips, circle: built.bCircle }));

  // Typing creates once, with the text; the host can re-read the textarea.
  await page.click('#ud-a .note-input');
  await page.keyboard.type('Keep');
  await page.waitForFunction(() => window.__udCalls.length >= 1, null, { timeout: 3000 });
  await page.keyboard.type(' going');
  const typed = await page.evaluate(() => window.__udCalls);
  check('typing creates exactly once, on the first character, with the text so far; the textarea keeps taking keys for the host to recover',
    typed.length === 1 && typed[0].text === 'K' && JSON.stringify(typed[0].dims) === '{}' && typed[0].live === 'K' && (await page.inputValue('#ud-a .note-input')) === 'Keep going', JSON.stringify(typed));
  // A colour from the palette creates with that colour.
  await page.evaluate(() => { window.__udCalls = []; });
  await page.hover('#ud-b'); // the + card reveals its circle on hover
  await page.evaluate(() => document.querySelector('#ud-b .sticky-note-palette .color-circle[data-color="green"]').click());
  await page.waitForFunction(() => window.__udCalls.length >= 1, null, { timeout: 3000 });
  const coloured = await page.evaluate(() => window.__udCalls);
  check('a palette colour creates with that colour', coloured.length === 1 && coloured[0].dims.color === 'green', JSON.stringify(coloured));
  // A type from the live chip creates with the type (and its colour / can).
  const c = await page.evaluate(async () => {
    const W = window.WriteSysNoteWidget;
    window.__udCalls = [];
    const el = W.buildUncreatedNote({ variant: 'first', onCreate: async (text, dims) => { window.__udCalls.push({ text, dims }); return { note_id: 2 }; } });
    el.id = 'ud-c'; document.getElementById('ud-host').appendChild(el);
    return !!el.querySelector('.dim-type');
  });
  check('a fresh card without defaults has the live type chip', c);
  await page.click('#ud-c .dim-type');
  await page.waitForSelector('.dim-pop button', { timeout: 5000 });
  const picked = await page.evaluate(() => { const b = [...document.querySelectorAll('.dim-pop button')].find((x) => x.dataset.v && x.dataset.v !== ''); const v = b && b.dataset.v; if (b) b.click(); return v; });
  await page.waitForFunction(() => window.__udCalls.length >= 1, null, { timeout: 3000 });
  const typedType = await page.evaluate(() => window.__udCalls);
  check('picking a type creates with the type set', typedType.length === 1 && typedType[0].dims.task_type === picked && typedType[0].dims.impact === 'n/a', JSON.stringify({ picked, calls: typedType }));

  await browser.close();
  console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
