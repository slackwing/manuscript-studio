// Zones and the Quality view e2e (docs/specs/ZONES_PLAN.md): real pagination,
// real overlays. Injects a two-chapter manuscript with four zones — one
// beside an anchor, one opening mid-paragraph, one running across pages —
// and checks the margin glyphs, the numbering, the Quality toggle (and its
// exclusivity with Attention), each band's reach, the seams between zones,
// the chapter break that ends one, and the see-attention gate.
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, waitForPagination, paginationStamp, waitForRepagination } = require('./test-utils');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail !== '' ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

// Synthetic text only (H2).
const P = (tag, n, first = '\n\t') => Array.from({ length: n }, (_, i) => ({
  id: `${tag}-${i}`,
  text: `${i === 0 ? first : ''}Sentence ${tag} ${i} walks the reader a little further down the long lane.`,
}));
const S = (id, text) => [{ id, text }];
const SENTENCES = [
  ...S('c1', '&chapter#one{1}{One}'),
  ...P('u1', 5, '\n\n'),                      // before any zone: no band
  ...S('z1', '\n\n&zone{2,2,1}{the rhythm}'),  // 5 → middle of the left margin
  ...P('p1', 8), ...P('p2', 6),
  ...S('a1', '\n\n&anchor#mid{Middle}'),
  ...S('z2', '&zone{0,0,0}'),                  // 0 → middle of the right margin
  ...P('p3', 5),
  ...S('z3', '&zone{3,3,1}'),                  // 7, opening mid-paragraph
  ...P('p4', 6, ''),
  ...S('c2', '\n\n&chapter#two{2}{Two}'),      // ends zone 3
  ...P('u2', 4, '\n\n'),                      // after the break, before zone 4: no band
  ...S('z4', '\n\n&zone{1,1,1}'),              // 3, long enough to cross a page
  ...P('p5', 30), ...P('p6', 30),
];

const render = async (page, sentences = SENTENCES) => {
  const prev = await paginationStamp(page);
  await page.evaluate(async (sentences) => {
    const R = window.WriteSysRenderer;
    R.currentSentences = sentences.map((s) => ({ ...s, sentence_id: s.id }));
    R.sentenceMap = Object.fromEntries(sentences.map((s) => [s.id, s.text]));
    await R.renderManuscript();
  }, sentences);
  await waitForRepagination(page, prev);
};

// Everything measured in a page's own unscaled coordinates — the space the
// overlay SVG draws in.
const measure = (page) => page.evaluate(() => {
  const pages = [...document.querySelectorAll('.pagedjs_pages .pagedjs_page')];
  const local = (pi, r) => {
    const pr = pages[pi].getBoundingClientRect();
    const s = pr.width / pages[pi].offsetWidth;
    return { top: (r.top - pr.top) / s, bottom: (r.bottom - pr.top) / s, left: (r.left - pr.left) / s, right: (r.right - pr.left) / s };
  };
  const pageIdx = (el) => pages.indexOf(el.closest('.pagedjs_page'));
  const geo = pages.map((p, pi) => {
    const area = p.querySelector('.pagedjs_area');
    const a = local(pi, area.getBoundingClientRect());
    const pr = p.getBoundingClientRect();
    return { W: p.offsetWidth, H: p.offsetHeight, mL: a.left, mR: p.offsetWidth - a.right, top: pr.top, s: pr.width / p.offsetWidth };
  });
  const bands = [...document.querySelectorAll('.quality-overlay path')].map((path) => {
    const pts = [...path.getAttribute('d').matchAll(/([-\d.]+) ([-\d.]+)/g)].map((m) => [+m[1], +m[2]]);
    return {
      zone: +path.dataset.zone, total: +path.dataset.total, page: pageIdx(path),
      fill: path.getAttribute('fill'),
      minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])),
      firstX: pts[1][0], lastX: pts[pts.length - 2][0], // the inner edge's ends
      top: Math.min(...pts.map((p) => p[1])), bottom: Math.max(...pts.map((p) => p[1])),
    };
  });
  const lines = (prefix) => [...document.querySelectorAll(`.pagedjs_pages .sentence[data-sentence-id^="${prefix}-"]`)]
    .flatMap((el) => [...el.getClientRects()].filter((r) => r.height > 1).map((r) => ({ page: pageIdx(el), ...local(pageIdx(el), r) })));
  const glyphs = [...document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')].map((g) => {
    const pi = pageIdx(g);
    const sheet = pages[pi].getBoundingClientRect();
    const r = g.getBoundingClientRect();
    return { id: g.dataset.sentenceId, title: g.title, page: pi, box: local(pi, r), outsideSheet: r.right <= sheet.left + 0.5, color: getComputedStyle(g).color };
  });
  const anchor = document.querySelector('.pagedjs_pages .cmd-anchor-glyph[data-slug="mid"]');
  const heading2 = document.querySelector('.pagedjs_pages .cmd-chapter[data-slug="two"]');
  return {
    geo, bands, glyphs,
    anchor: anchor && { page: pageIdx(anchor), box: local(pageIdx(anchor), anchor.getBoundingClientRect()) },
    heading2: heading2 && { page: pageIdx(heading2), box: local(pageIdx(heading2), heading2.getBoundingClientRect()) },
    lines: { u1: lines('u1'), u2: lines('u2'), p1: lines('p1'), p4: lines('p4'), p5: lines('p5'), p6: lines('p6') },
    overlayDisplay: [...document.querySelectorAll('.quality-overlay')].map((o) => getComputedStyle(o).display),
    attentionFills: window.WriteSysAttention.FILLS,
  };
});

const state = (page) => page.evaluate(() => ({
  held: document.documentElement.classList.contains('quality-held'),
  attnHeld: document.documentElement.classList.contains('attention-held'),
  quality: document.getElementById('mc-quality') && document.getElementById('mc-quality').getAttribute('aria-pressed'),
  attention: document.getElementById('mc-attention') && document.getElementById('mc-attention').getAttribute('aria-pressed'),
  qDisplay: (document.querySelector('.quality-overlay') && getComputedStyle(document.querySelector('.quality-overlay')).display),
  aDisplay: (document.querySelector('.attention-overlay') && getComputedStyle(document.querySelector('.attention-overlay')).display),
}));

(async () => {
  console.log('=== zones · Quality view e2e ===\n');
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  await loginAsTestUser(page);
  await page.goto(TEST_URL);
  await waitForPagination(page);

  // ---- a manuscript with no zones (the fixture has none) ----
  // Disabled is the toggle's "still building" look — a spinner. With no
  // zones the build is done, so the button must not spin forever.
  const bare = await page.evaluate(() => {
    const b = document.getElementById('mc-quality');
    return { exists: !!b, disabled: b && b.disabled, zones: document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph').length };
  });
  check('no zones: the Quality button is ready, not spinning',
    bare.exists && bare.zones === 0 && bare.disabled === false, JSON.stringify(bare));
  if (bare.exists && !bare.disabled) {
    await page.click('#mc-quality');
    const on = await state(page);
    check('no zones: Quality still toggles on (nothing to draw yet)', on.held && on.quality === 'true', JSON.stringify(on));
    await page.click('#mc-quality');
    const off = await state(page);
    check('…and off', !off.held && off.quality === 'false', JSON.stringify(off));
  }

  await render(page);
  await page.waitForFunction(() => document.querySelectorAll('.quality-overlay').length > 0, null, { timeout: 30000, polling: 100 });

  let m = await measure(page);

  // ---- glyphs ----
  check('one glyph per zone, numbered in reading order with the sum and notes',
    JSON.stringify(m.glyphs.map((g) => g.title)) === JSON.stringify([
      'Zone 1 · 2 + 2 + 1 = 5\nthe rhythm', 'Zone 2 · 0 + 0 + 0 = 0', 'Zone 3 · 3 + 3 + 1 = 7', 'Zone 4 · 1 + 1 + 1 = 3']),
    JSON.stringify(m.glyphs.map((g) => g.title)));
  check('the glyphs sit in the left gutter, off the sheet (where anchors go)',
    m.glyphs.every((g) => g.outsideSheet), JSON.stringify(m.glyphs.map((g) => g.box)));
  const g2 = m.glyphs[1];
  check('a zone beside an anchor: same line, side by side, not overlapping',
    m.anchor && m.anchor.page === g2.page && Math.abs(m.anchor.box.top - g2.box.top) < 8
    && (m.anchor.box.right <= g2.box.left + 0.5 || g2.box.right <= m.anchor.box.left + 0.5),
    JSON.stringify({ anchor: m.anchor && m.anchor.box, zone: g2.box }));
  const g3 = m.glyphs[2];
  const p4first = m.lines.p4[0];
  check('a zone opening mid-paragraph puts its glyph at its own line',
    p4first && g3.page === p4first.page && g3.box.top >= p4first.top - 6 && g3.box.top <= p4first.bottom,
    JSON.stringify({ glyph: g3.box, line: p4first }));
  check('the outline does not list zones',
    await page.evaluate(() => {
      const nav = document.querySelector('#outline-margin .outline-nav');
      return !!nav && /One/.test(nav.textContent) && !/zone/i.test(nav.textContent);
    }));

  // ---- the Zones tab: the outline by zone ----
  const tabs = await page.evaluate(() => [...document.querySelectorAll('#pane-tabs .pane-tab')]
    .filter((t) => t.style.display !== 'none').map((t) => t.dataset.pane));
  check('the Zones tab sits between Outline and Statistics',
    tabs.indexOf('zones') === tabs.indexOf('outline') + 1 && tabs.indexOf('stats') === tabs.indexOf('zones') + 1, JSON.stringify(tabs));
  await page.click('#pane-tabs .pane-tab[data-pane="zones"]');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('zones-margin')).display === 'block'
    && document.querySelector('#zones-margin .outline-zone .outline-page'), null, { polling: 100, timeout: 10000 });
  const zi = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.pagedjs_pages .pagedjs_page')];
    const pageNo = (el) => String(pages.indexOf(el.closest('.pagedjs_page')) + 1);
    const rows = [...document.querySelectorAll('#zones-margin .outline-item')];
    const zoneRows = rows.filter((r) => r.classList.contains('outline-zone'));
    const glyphs = [...document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')];
    return {
      texts: rows.map((r) => r.querySelector('.outline-text').textContent),
      zonePages: zoneRows.map((r) => r.querySelector('.outline-page').textContent),
      glyphPages: glyphs.map(pageNo),
      zoneTitles: zoneRows.map((r) => r.title),
      glyphTitles: glyphs.map((g) => g.title),
      outline: getComputedStyle(document.getElementById('outline-margin')).display,
      stats: getComputedStyle(document.getElementById('stats-margin')).display,
    };
  });
  check('it lists the chapters with their zones, numbered in reading order',
    JSON.stringify(zi.texts) === JSON.stringify(['1 — One', 'Zone 1', 'Zone 2', 'Zone 3', '2 — Two', 'Zone 4']), JSON.stringify(zi.texts));
  check('each zone row shows the page its glyph is on',
    zi.zonePages.length === 4 && JSON.stringify(zi.zonePages) === JSON.stringify(zi.glyphPages), JSON.stringify(zi));
  check('a zone row\'s tooltip is its glyph\'s (numbers and notes)',
    JSON.stringify(zi.zoneTitles) === JSON.stringify(zi.glyphTitles), JSON.stringify(zi.zoneTitles));
  check('one pane at a time: the outline and statistics step aside', zi.outline === 'none' && zi.stats === 'none', JSON.stringify(zi));
  await page.click('#zones-margin .outline-zone[data-zone="4"]');
  const scrolled = await page.waitForFunction(() => {
    const r = document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')[3].getBoundingClientRect();
    return r.top > 0 && r.bottom < innerHeight;
  }, null, { polling: 100, timeout: 5000 }).then(() => true, () => false);
  check('clicking a zone row brings its glyph into view', scrolled);
  await page.evaluate(() => document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')[2].scrollIntoView({ block: 'center' }));
  const follows = await page.waitForFunction(() => {
    const a = document.querySelector('#zones-margin .outline-item.active .outline-text');
    return a && a.textContent === 'Zone 3' ? true : null;
  }, null, { polling: 100, timeout: 5000 }).then(() => true, () => false);
  check('the reading-position caret follows the scroll (its own, not the outline\'s)', follows,
    await page.evaluate(() => (document.querySelector('#zones-margin .outline-item.active') || {}).textContent));
  // Each row wears its zone's ink, the glyph's colour (5 green, 0 red,
  // 7 green, 3 yellow) — the active row (Zone 3) too.
  const inks = await page.evaluate(() => {
    const flat = (c) => String(c).replace(/\s/g, '');
    const rows = [...document.querySelectorAll('#zones-margin .outline-zone')];
    const glyphs = [...document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')];
    return {
      rows: rows.map((r) => flat(getComputedStyle(r.querySelector('.outline-text')).color)),
      glyphs: glyphs.map((g) => flat(g.style.getPropertyValue('--zone-ink'))),
    };
  });
  check('each zone row wears its zone\'s colour, active or not',
    JSON.stringify(inks.rows) === JSON.stringify(['rgb(40,150,60)', 'rgb(180,45,42)', 'rgb(40,150,60)', 'rgb(205,165,30)'])
    && JSON.stringify(inks.rows) === JSON.stringify(inks.glyphs), JSON.stringify(inks));
  await page.click('#pane-tabs .pane-tab[data-pane="outline"]');
  check('back on Outline the Zones pane hides',
    await page.evaluate(() => getComputedStyle(document.getElementById('zones-margin')).display === 'none'
      && getComputedStyle(document.getElementById('outline-margin')).display === 'block'));

  // ---- the toggle ----
  const order = await page.evaluate(() => [...document.querySelectorAll('#mc-row-3 .mc-toggle')].map((b) => b.id));
  check('Quality sits between Attention and Footnotes',
    order.indexOf('mc-quality') === order.indexOf('mc-attention') + 1
    && order.indexOf('mc-footnotes') === order.indexOf('mc-quality') + 1, JSON.stringify(order));
  check('ready once the bands are built', await page.evaluate(() => !document.getElementById('mc-quality').disabled));
  check('bands hidden until Quality is on', m.overlayDisplay.length > 0 && m.overlayDisplay.every((d) => d === 'none'), JSON.stringify(m.overlayDisplay));

  await page.click('#mc-quality');
  let st = await state(page);
  check('Quality on: bands shown, button pressed', st.held && st.qDisplay === 'block' && st.quality === 'true', JSON.stringify(st));
  m = await measure(page);
  check('while Quality is on each glyph wears its tier\'s ink',
    JSON.stringify(m.glyphs.map((g) => g.color)) === JSON.stringify(['rgb(40, 150, 60)', 'rgb(180, 45, 42)', 'rgb(40, 150, 60)', 'rgb(205, 165, 30)']),
    JSON.stringify(m.glyphs.map((g) => g.color)));

  await page.click('#mc-attention');
  st = await state(page);
  check('Attention on releases Quality', !st.held && st.attnHeld && st.quality === 'false' && st.attention === 'true'
    && st.qDisplay === 'none', JSON.stringify(st));
  await page.click('#mc-quality');
  st = await state(page);
  check('Quality on releases Attention', st.held && !st.attnHeld && st.quality === 'true' && st.attention === 'false'
    && st.aDisplay === 'none' && st.qDisplay === 'block', JSON.stringify(st));
  await page.keyboard.down('Tab');
  await page.waitForFunction(() => document.documentElement.classList.contains('attention-held'), null, { polling: 100 });
  st = await state(page);
  check('holding Tab peeks at attention over the bands', st.aDisplay === 'block' && st.qDisplay === 'none', JSON.stringify(st));
  await page.keyboard.up('Tab');
  await page.waitForFunction(() => !document.documentElement.classList.contains('attention-held'), null, { polling: 100 });
  st = await state(page);
  check('releasing Tab brings the bands back', st.held && st.qDisplay === 'block', JSON.stringify(st));

  // ---- the bands ----
  const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;
  const zoneBands = (z) => m.bands.filter((b) => b.zone === z);
  const reach = (b) => { const g = m.geo[b.page]; return { W: g.W, mL: g.mL, mR: g.mR, x0: g.W - g.mR / 2, x5: g.mL / 2 }; };
  const b1 = zoneBands(1)[0];
  const b2 = zoneBands(2)[0];
  const b3 = zoneBands(3);
  const b4 = zoneBands(4);
  check('every band grows from the sheet\'s right edge', m.bands.every((b) => near(b.maxX, m.geo[b.page].W, 0.01)));
  check('total 5 reaches the middle of the left margin (±the wave)', b1 && near(b1.minX, reach(b1).x5), JSON.stringify({ b1, r: b1 && reach(b1) }));
  check('total 0 is a thin strip to the middle of the right margin', b2 && near(b2.minX, reach(b2).x0), JSON.stringify({ b2, r: b2 && reach(b2) }));
  check('total 7 runs off the sheet', b3.length && b3.every((b) => b.minX < 0), JSON.stringify(b3));
  const r4 = b4[0] && reach(b4[0]);
  check('total 3 lands linearly between', r4 && near(b4[0].minX, r4.x0 + (r4.x5 - r4.x0) * 3 / 5), JSON.stringify({ b4: b4[0], r4 }));
  check('colours by tier: Attention\'s green and red, yellow at the same shade',
    b1 && b2 && b1.fill === m.attentionFills.positive && b2.fill === m.attentionFills.negative
    && b3[0].fill === m.attentionFills.positive && b4[0].fill === 'rgba(205,165,30,0.24)',
    JSON.stringify({ fills: m.bands.map((b) => [b.zone, b.fill]), attention: m.attentionFills }));
  const p1first = m.lines.p1[0];
  check('a zone\'s band starts at its first line', b1 && near(b1.top, p1first.top, 1), JSON.stringify({ b1, p1first }));
  check('zones meet without a gap: zone 2 starts where zone 1 ends',
    b1 && b2 && b1.page === b2.page && near(b1.bottom, b2.top, 0.2), JSON.stringify({ b1, b2 }));
  const last3 = b3[b3.length - 1];
  const p4last = m.lines.p4[m.lines.p4.length - 1];
  check('the chapter break ends zone 3 at its last line',
    last3 && p4last && last3.page === p4last.page && near(last3.bottom, p4last.bottom, 1), JSON.stringify({ last3, p4last }));
  check('no band before the first zone or between the break and zone 4',
    [...m.lines.u1, ...m.lines.u2].every((l) => !m.bands.some((b) => b.page === l.page
      && b.top < (l.top + l.bottom) / 2 && b.bottom > (l.top + l.bottom) / 2)));
  const pages4 = new Set(b4.map((b) => b.page));
  check('a zone across a page break bands every page it covers', pages4.size >= 2, JSON.stringify([...pages4]));
  check('…to the last line of the manuscript',
    near(b4[b4.length - 1].bottom, m.lines.p6[m.lines.p6.length - 1].bottom, 1));
  // Across each break the band runs off one sheet and in from the next,
  // meeting itself in the gap between them, the wave in step.
  const joins = b4.slice(1).map((cur, k) => {
    const prev = b4[k];
    const gp = m.geo[prev.page];
    const gc = m.geo[cur.page];
    return {
      offBottom: prev.bottom > gp.H, offTop: cur.top < 0,
      meet: Math.abs((gp.top + prev.bottom * gp.s) - (gc.top + cur.top * gc.s)),
      sameMargins: gp.mL === gc.mL && gp.mR === gc.mR,
      wave: Math.abs(prev.lastX - cur.firstX),
    };
  });
  check('a zone crossing a page break shades across it: off one sheet, into the next, meeting in the gap',
    joins.length >= 1 && joins.every((j) => j.offBottom && j.offTop && j.meet < 1), JSON.stringify(joins));
  check('…with its wavy edge in step across the break',
    joins.every((j) => !j.sameMargins || j.wave < 0.6), JSON.stringify(joins));
  check('a zone a chapter ends does not run off its sheet',
    last3.bottom <= m.geo[last3.page].H, JSON.stringify(last3));

  // ---- a re-render keeps the view ----
  await render(page);
  await page.waitForFunction(() => document.querySelectorAll('.quality-overlay').length > 0, null, { timeout: 30000, polling: 100 });
  st = await state(page);
  check('a pinned Quality view survives a re-render', st.held && st.quality === 'true' && st.qDisplay === 'block', JSON.stringify(st));
  await page.click('#mc-quality');
  st = await state(page);
  check('both views can be off', !st.held && !st.attnHeld && st.quality === 'false' && st.attention === 'false', JSON.stringify(st));

  // ---- a zone typed inside its sentence's own text ----
  // (a suggested edit: "&zone{…} He walked…") — its glyph renders INSIDE
  // the sentence's span, which document order visits first. The band
  // must still start at that sentence, even when it runs across a page
  // break (2026-12-03: it began after the sentence / on the next page).
  const LONG = (tag, n, first = '\n\t') => Array.from({ length: n }, (_, i) => ({
    id: `${tag}-${i}`,
    text: `${i === 0 ? first : ''}Sentence ${tag} ${i} walks the reader a little further down the long lane, past the hedges and the gate and the old stone wall that leans.`,
  }));
  const base = [...S('k1', '&chapter#k{1}{K}'), ...S('kz', '\n\n&zone{1,1,0}'), ...LONG('q', 40, '\n\n')];
  await render(page, base);
  const straddler = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.pagedjs_pages .pagedjs_page')];
    const by = {};
    for (const el of document.querySelectorAll('.pagedjs_pages .sentence[data-sentence-id^="q-"]')) {
      (by[el.dataset.sentenceId] ||= new Set()).add(pages.indexOf(el.closest('.pagedjs_page')));
    }
    const hit = Object.entries(by).find(([, ps]) => ps.size > 1);
    return hit && hit[0];
  });
  check('fixture: a sentence runs across a page break', !!straddler);
  const inside = async (id, prefix) => {
    const ss = base.map((x) => (x.id === id ? { ...x, text: prefix + '&zone{2,2,1} ' + x.text.replace(/^\n[\n\t]/, '') } : x));
    await render(page, ss);
    await page.waitForFunction(() => document.querySelectorAll('.quality-overlay path[data-zone="2"]').length > 0, null, { timeout: 30000, polling: 100 });
    return page.evaluate((sid) => {
      const pages = [...document.querySelectorAll('.pagedjs_pages .pagedjs_page')];
      const local = (el, r) => { const p = el.closest('.pagedjs_page'); const pr = p.getBoundingClientRect(); return (r.top - pr.top) / (pr.width / p.offsetWidth); };
      const first = document.querySelector(`.pagedjs_pages .sentence[data-sentence-id="${sid}"]:not(.cmd-zone-glyph)`);
      const glyph = document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')[1];
      const bands = [...document.querySelectorAll('.quality-overlay path')].map((p) => ({
        zone: +p.dataset.zone, page: pages.indexOf(p.closest('.pagedjs_page')),
        top: Math.min(...[...p.getAttribute('d').matchAll(/([-\d.]+) ([-\d.]+)/g)].map((m) => +m[2])),
        bottom: Math.max(...[...p.getAttribute('d').matchAll(/([-\d.]+) ([-\d.]+)/g)].map((m) => +m[2])),
      }));
      return {
        nested: !!(glyph && glyph.parentElement.closest(`.sentence[data-sentence-id="${sid}"]`)),
        sentence: { page: pages.indexOf(first.closest('.pagedjs_page')), top: local(first, first.getClientRects()[0]) },
        z1: bands.filter((b) => b.zone === 1), z2: bands.filter((b) => b.zone === 2),
      };
    }, id);
  };
  if (straddler) {
    const x = await inside(straddler, '');
    const z2 = x.z2[0];
    check('a zone inside a sentence that crosses a page: the band starts at the sentence, on the earlier page',
      x.nested && z2 && z2.page === x.sentence.page && near(z2.top, x.sentence.top, 1), JSON.stringify(x));
    const z1last = x.z1[x.z1.length - 1];
    check('…and the zone before it ends there', z1last && z1last.page === x.sentence.page && z1last.bottom <= z2.top + 0.5, JSON.stringify(x));
  }
  const y = await inside('q-20', '\n\n');
  // (A zone that follows another meets it halfway across the paragraph
  // gap, so its band starts just above the sentence — never below.)
  const yz2 = y.z2[0];
  const yz1 = y.z1[y.z1.length - 1];
  check('a zone inside the sentence that opens a paragraph: the band covers that sentence\'s first line',
    y.nested && yz2 && yz2.page === y.sentence.page && yz2.top <= y.sentence.top + 1 && yz2.top >= y.sentence.top - 30
    && yz1 && near(yz1.bottom, yz2.top, 0.2), JSON.stringify(y));

  // ---- a zone opening on a placeholder (2026-12-06) ----
  // Its glyph sits on the lorem ipsum's first line and its band starts
  // there — written on one line with the placeholder or as its own
  // sentence (they skipped the lorem ipsum for the paragraph after it).
  for (const [how, mid] of [
    ['on one line', S('pz', '\n\n&zone{0,0,0} &placeholder{paragraphs}{s}')],
    ['as its own sentence', [...S('pz', '\n\n&zone{0,0,0}'), ...S('pp', '\n\n&placeholder{paragraphs}{s}')]],
  ]) {
    await render(page, [...S('k1', '&chapter#k{1}{K}'), ...P('w1', 3, '\n\n'), ...mid, ...P('w2', 3)]);
    await page.waitForFunction(() => document.querySelectorAll('.quality-overlay path[data-zone="1"]').length > 0, null, { timeout: 30000, polling: 100 });
    const ph = await page.evaluate(() => {
      const local = (el, y) => { const p = el.closest('.pagedjs_page'); const pr = p.getBoundingClientRect(); return (y - pr.top) / (pr.width / p.offsetWidth); };
      const g = document.querySelector('.pagedjs_pages .cmd-zone-glyph');
      const lorem = document.querySelector('.pagedjs_pages .cmd-placeholder .ph');
      const path = document.querySelector('.quality-overlay path[data-zone="1"]');
      if (!g || !lorem || !path) return { g: !!g, lorem: !!lorem, path: !!path };
      const line = lorem.getClientRects()[0];
      const gr = g.getBoundingClientRect();
      return {
        literal: [...document.querySelectorAll('.pagedjs_pages .sentence')].some((s) => s.textContent.includes('&placeholder')),
        glyphMid: local(g, (gr.top + gr.bottom) / 2), line: { top: local(lorem, line.top), bottom: local(lorem, line.bottom) },
        band: Math.min(...[...path.getAttribute('d').matchAll(/([-\d.]+) ([-\d.]+)/g)].map((m) => +m[2])),
      };
    });
    check(`a zone opening on a placeholder (${how}): its glyph on the lorem ipsum's first line`,
      ph.line && !ph.literal && ph.glyphMid > ph.line.top && ph.glyphMid < ph.line.bottom, JSON.stringify(ph));
    check(`…and its band starts there (${how})`, ph.line && near(ph.band, ph.line.top, 1), JSON.stringify(ph));
  }

  // ---- the gate ----
  await page.evaluate(() => {
    window.__saved = window.currentSession;
    window.currentSession = { accessible_manuscripts: [{ manuscript_id: 1, actions: ['see-manuscript'] }] };
  });
  await render(page);
  const gated = await page.evaluate(() => ({
    glyphs: document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph').length,
    spans: document.querySelectorAll('.pagedjs_pages .inline-cmd[data-kind="zone"]').length,
    overlays: document.querySelectorAll('.quality-overlay').length,
    button: !!document.getElementById('mc-quality'),
  }));
  check('without see-attention: no glyphs, no bands, no Quality button',
    gated.glyphs === 0 && gated.spans === 4 && gated.overlays === 0 && !gated.button, JSON.stringify(gated));
  await page.evaluate(() => window.WriteSysActions.applyBookPageGates());
  check('…and no Zones tab', await page.evaluate(() =>
    document.querySelector('#pane-tabs .pane-tab[data-pane="zones"]').style.display === 'none'));
  await page.evaluate(() => { window.currentSession = window.__saved; });

  await browser.close();
  console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
