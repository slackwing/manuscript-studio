/**
 * quality.js — zones and the Quality view (docs/specs/ZONES_PLAN.md).
 *
 *   &zone{<n>,<n>,…}[{<notes>}]
 *
 * A zone runs from its command to the next &zone or the next &chapter,
 * &part or &title — through paragraphs and past anchors. Zones are
 * numbered in reading order. The numbers score the zone; their TOTAL draws
 * a band in from the sheet's RIGHT edge (attention grows from the left):
 *
 *   total 0       → the middle of the right margin (thin, still visible)
 *   total TARGET  → the middle of the left margin
 *   linear between, and past it: 6 and 7 run off the sheet.
 *
 * The band's inner edge is a mild sine wave — decoration, no data. A zone
 * that runs on to the next page runs off the bottom of the sheet and in
 * from the top of the next, the wave in step, so it reads as one band (as
 * do two zones meeting at a page break). Its colour steps red → green by
 * tier in Attention's own green and red; the WIDTH carries the exact total,
 * so colour is only a second cue (and the glyph's tooltip has the numbers).
 *
 * The zone's glyph rides the left margin where anchors go: render-html.js
 * routes it exactly like an anchor and layoutMarginGlyphs stacks the two
 * side by side. Overlays are built after pagination from the final page
 * geometry (WriteSysPostPagination), hidden until the Quality toggle pins
 * them. Quality and Attention are exclusive views; both may be off. The
 * gate is Attention's: see-attention.
 */
const WriteSysQuality = {
  TARGET: 5,
  // Tiers by total, highest first. Green and red are Attention's own fills
  // (attention.js FILLS — test-zone-units holds them equal); the steps
  // between are at the same translucency. A tier's `rgb` is its hue: the
  // band is it at `alpha` behind the text, the glyph's ink is it solid.
  TIERS: [
    { min: 5, name: 'green', rgb: '40,150,60', alpha: 0.24 },
    { min: 4, name: 'lime', rgb: '125,160,45', alpha: 0.24 },
    { min: 3, name: 'yellow', rgb: '205,165,30', alpha: 0.24 },
    { min: 2, name: 'orange', rgb: '200,105,35', alpha: 0.24 },
    { min: 0, name: 'red', rgb: '180,45,42', alpha: 0.22 },
  ],
  WAVE: { amplitude: 2.5, wavelength: 36, step: 2 }, // px, page-local

  // The glyph: a small band with a wavy inner edge — the view in miniature.
  // The wavy strip plus a bar on its right: a square, like the ⚓ beside it.
  GLYPH_SVG: '<svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true">'
    + '<path fill="currentColor" d="M7 0H2.5C1 1.1 1 2.15 2.5 3.25S4 5.4 2.5 6.5S1 8.65 2.5 9.75S4 11.9 2.5 13H7z"/>'
    + '<rect x="8.5" width="4.5" height="13" fill="currentColor"/></svg>',

  _pages: [], // [{el, svg}] — pages that received an overlay
  pinned: false,
  // True once the first build finished — the toggle is ready even when the
  // book has no zones yet (then it pins an empty view: the first zone
  // written shows at once).
  built: false,

  // ---- Pure: the command and the geometry (tests/test-zone-units.js) ----

  // spec(args): {scores, total, notes, valid}. The first group is a comma
  // list of whole numbers; an optional second group is free-text notes.
  spec(args) {
    const a = args || [];
    const parts = String(a[0] == null ? '' : a[0]).split(',').map((p) => p.trim());
    const valid = a.length >= 1 && a.length <= 2 && parts.every((p) => /^\d+$/.test(p));
    const scores = valid ? parts.map(Number) : [];
    return {
      scores,
      total: scores.reduce((sum, n) => sum + n, 0),
      notes: a.length > 1 ? String(a[1]).trim() : '',
      valid,
    };
  },

  tierFor(total) {
    return this.TIERS.find((t) => total >= t.min) || this.TIERS[this.TIERS.length - 1];
  },
  band(tier) { return `rgba(${tier.rgb},${tier.alpha})`; },
  ink(tier) { return `rgb(${tier.rgb})`; },

  // title(spec, n): the glyph's tooltip — "Zone 3 · 2 + 3 + 1 = 6", notes
  // on the next line. n is unknown until the page is laid out.
  title(spec, n) {
    const head = n ? `Zone ${n} · ` : 'Zone · ';
    if (!spec.valid) return `${head}unscored`;
    const sum = spec.scores.length > 1 ? `${spec.scores.join(' + ')} = ${spec.total}` : String(spec.total);
    return head + sum + (spec.notes ? `\n${spec.notes}` : '');
  },

  // edgeX: the band's inner edge in page-local x, for a sheet of width W
  // whose margins are mL / mR wide.
  edgeX(total, W, mL, mR) {
    const x0 = W - mR / 2;
    const xTarget = mL / 2;
    return x0 + (xTarget - x0) * (total / this.TARGET);
  },

  // bands(zones): zones in reading order, each {boxes: Map(pageIdx →
  // {top, bottom}), closedBy: 'zone' | 'break' | 'end'} → Map(pageIdx →
  // [{zi, page, top, bottom, toEdge, fromEdge}]). A zone runs unbroken into
  // the zone that closed it: on one page they meet at the middle of the gap
  // between them (a line both share belongs to the later zone — its glyph
  // is there); across a page break the earlier runs to the sheet's bottom
  // (toEdge) and the later in from the next sheet's top (fromEdge). A zone
  // running on to the next page does the same. A zone closed by a heading
  // ends at its own last line.
  bands(zones) {
    const segs = [];
    zones.forEach((z, zi) => {
      [...z.boxes.keys()].sort((a, b) => a - b).forEach((page) => {
        const { top, bottom } = z.boxes.get(page);
        segs.push({ zi, page, top, bottom, toEdge: false, fromEdge: false });
      });
    });
    for (let k = 1; k < segs.length; k++) {
      const prev = segs[k - 1];
      const cur = segs[k];
      const joined = cur.zi === prev.zi || (cur.zi === prev.zi + 1 && zones[prev.zi].closedBy === 'zone');
      if (cur.page === prev.page) {
        if (prev.bottom > cur.top) prev.bottom = cur.top;
        else if (joined) {
          const seam = (prev.bottom + cur.top) / 2;
          prev.bottom = seam;
          cur.top = seam;
        }
      } else if (joined && cur.page === prev.page + 1) {
        prev.toEdge = true;
        cur.fromEdge = true;
      }
    }
    const byPage = new Map();
    for (const seg of segs) {
      if (!byPage.has(seg.page)) byPage.set(seg.page, []);
      byPage.get(seg.page).push(seg);
    }
    return byPage;
  },

  // bandPath: from the sheet's right edge W in to x, the inner edge waving
  // with y. `phase` is the page's offset down the book, so the wave stays in
  // step between zones and across page breaks.
  bandPath(x, top, bottom, W, phase = 0) {
    const { amplitude, wavelength, step } = this.WAVE;
    const at = (y) => x + amplitude * Math.sin((2 * Math.PI * (y + phase)) / wavelength);
    const pts = [];
    for (let y = top; y < bottom; y += step) pts.push([at(y), y]);
    pts.push([at(bottom), bottom]);
    return `M${W} ${top.toFixed(1)}`
      + pts.map(([px, py]) => `L${px.toFixed(2)} ${py.toFixed(1)}`).join('')
      + `L${W} ${bottom.toFixed(1)}Z`;
  },

  // glyphHTML(cmd, {id, changed, inline}): the zone's mark. A zone that is
  // its own sentence passes its id (the glyph IS that sentence's fragment,
  // like an anchor's ⚓); inline=true for surfaces with no margin.
  glyphHTML(cmd, o = {}) {
    const spec = this.spec(cmd.args);
    const tier = spec.valid ? this.tierFor(spec.total) : null;
    const cls = ['cmd-anchor-glyph', 'cmd-zone-glyph',
      o.inline ? 'cmd-anchor-inline' : 'cmd-anchor-margin cmd-anchor-margin-inline'];
    if (o.id) cls.unshift('sentence');
    if (o.changed) cls.push('cmd-suggested');
    const idAttr = o.id ? ` data-sentence-id="${escapeHTML(o.id)}"` : '';
    const ink = tier ? ` style="--zone-ink:${this.ink(tier)}"` : '';
    return `<span class="${cls.join(' ')}"${idAttr} data-zone-tier="${tier ? tier.name : 'unscored'}"`
      + ` data-scores="${escapeHTML(String((cmd.args || [])[0] || ''))}" data-notes="${escapeHTML(spec.notes)}"`
      + `${ink} title="${escapeHTML(this.title(spec))}" aria-label="zone">${this.GLYPH_SVG}</span>`;
  },

  // ---- The page -------------------------------------------------------

  // pinGlyphTop (renderer.layoutMarginGlyphs): a zone's glyph marks the line
  // its zone's text starts on. Left at its static position it can sit a line
  // early — when the sentence before it fills its line, the next one wraps
  // past the out-of-flow glyph — so centre it on the first character after
  // it. hostRect / scale: the glyph's positioning parent, measured.
  pinGlyphTop(el, hostRect, scale) {
    el.style.top = '';
    const root = el.closest('p') || el.parentElement;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    walker.currentNode = el;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (el.contains(n) || n.parentElement.closest('.cmd-anchor-glyph')) continue;
      const i = n.data.search(/\S/);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + 1);
      const t = range.getClientRects()[0];
      if (!t) return;
      const g = el.getBoundingClientRect();
      el.style.top = `${(t.top + t.height / 2 - g.height / 2 - hostRect.top) / scale}px`;
      return;
    }
  },

  _gate() {
    return !!(window.WriteSysActions
      && window.WriteSysActions.has(window.WriteSysActions.currentManuscriptId(), 'see-attention'));
  },

  // _harvest: walk the paginated book in reading order. A zone glyph opens
  // a zone; a heading closes it; every prose fragment in between adds its
  // line boxes (page-local, unscaled — the SVG lives inside the scaled
  // page) to the zone's span on that page.
  _harvest() {
    const pages = [...document.querySelectorAll('.pagedjs_pages .pagedjs_page')];
    const pageRects = pages.map((p) => p.getBoundingClientRect());
    const scaleOf = (i) => pageRects[i].width / pages[i].offsetWidth || 1;
    const pageOf = (x, y) => pageRects.findIndex((r) =>
      y >= r.top - 1 && y <= r.bottom + 1 && x >= r.left - 1 && x <= r.right + 1);
    const HEADING = '.cmd-chapter, .cmd-part, .cmd-title';
    const zones = [];
    let open = null;
    const add = (zone, rects) => {
      for (const r of rects) {
        if (r.width <= 1 || r.height <= 1) continue;
        const pi = pageOf(r.left + r.width / 2, r.top + r.height / 2);
        if (pi < 0) continue;
        const s = scaleOf(pi);
        const top = (r.top - pageRects[pi].top) / s;
        const bottom = top + r.height / s;
        const box = zone.boxes.get(pi);
        if (box) {
          box.top = Math.min(box.top, top);
          box.bottom = Math.max(box.bottom, bottom);
        } else {
          zone.boxes.set(pi, { top, bottom });
        }
      }
    };
    // A zone typed INSIDE a sentence's text (a suggested edit: "&zone{…}
    // He walked…") puts its glyph inside that sentence's span, and
    // document order visits the span first — so such a sentence is
    // measured in pieces: up to its first zone glyph for the zone already
    // open, and from each glyph to the next (or the end) for the zone that
    // glyph opens (2026-12-03: the band began after the sentence, or on
    // the next page when the sentence ran across a break).
    const piece = (host, from, to) => {
      const range = document.createRange();
      if (from) range.setStartAfter(from); else range.setStart(host, 0);
      if (to) range.setEndBefore(to); else range.setEnd(host, host.childNodes.length);
      return range.getClientRects();
    };
    const nextGlyphIn = (host, after) => [...host.querySelectorAll('.cmd-zone-glyph')]
      .find((g) => after.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING) || null;
    const sel = ['.cmd-zone-glyph', '.sentence', ...HEADING.split(', ')]
      .map((s) => `.pagedjs_pages ${s}`).join(', ');
    for (const el of document.querySelectorAll(sel)) {
      if (el.classList.contains('cmd-zone-glyph')) {
        if (open) open.closedBy = 'zone';
        const spec = this.spec([el.dataset.scores || '', ...(el.dataset.notes ? [el.dataset.notes] : [])]);
        open = { el, spec, boxes: new Map(), closedBy: 'end' };
        zones.push(open);
        const host = el.parentElement && el.parentElement.closest('.sentence');
        if (host && !host.closest(HEADING)) add(open, piece(host, el, nextGlyphIn(host, el)));
        continue;
      }
      if (el.matches(HEADING)) {
        if (open) open.closedBy = 'break';
        open = null;
        continue;
      }
      if (!open || el.closest(HEADING) || el.matches('.fn-body, .fn-call, .cmd-anchor-glyph')) continue;
      const inner = el.querySelector('.cmd-zone-glyph');
      add(open, inner ? piece(el, null, inner) : el.getClientRects());
    }
    return { pages, pageRects, scaleOf, zones };
  },

  rebuild() {
    this._rebuild();
    this.built = true;
    // Every exit path: the Quality toggle waits on this to enable.
    document.dispatchEvent(new CustomEvent('ms:quality-rebuilt'));
  },

  _rebuild() {
    this.teardown();
    if (!this._gate()) { this.pinned = false; return; }
    const { pages, pageRects, scaleOf, zones } = this._harvest();
    zones.forEach((z, i) => { z.el.title = this.title(z.spec, i + 1); });
    // Page-local measures: the gap to the neighbouring sheet (a band that
    // runs across the break fills half of it, the next sheet's the other
    // half) and the page's offset down the book (the wave's phase).
    const local = (pi, px) => px / scaleOf(pi);
    const gapAbove = (pi) => (pi > 0 ? local(pi, pageRects[pi].top - pageRects[pi - 1].bottom) : 0);
    const gapBelow = (pi) => (pi + 1 < pages.length ? local(pi, pageRects[pi + 1].top - pageRects[pi].bottom) : 0);
    for (const [pi, list] of this.bands(zones)) {
      const drawn = list.filter((b) => zones[b.zi].spec.valid);
      if (!drawn.length) continue;
      const page = pages[pi];
      const W = page.offsetWidth;
      const H = page.offsetHeight;
      const area = page.querySelector('.pagedjs_area') || page.querySelector('.pagedjs_page_content');
      const ar = area ? area.getBoundingClientRect() : pageRects[pi];
      const mL = local(pi, ar.left - pageRects[pi].left);
      const mR = local(pi, pageRects[pi].right - ar.right);
      const padTop = Math.max(0, gapAbove(pi) / 2);
      const padBottom = Math.max(0, gapBelow(pi) / 2);
      const phase = local(pi, pageRects[pi].top - pageRects[0].top);
      const paths = drawn.map((b) => {
        const top = b.fromEdge ? -padTop : b.top;
        const bottom = b.toEdge ? H + padBottom : b.bottom;
        if (bottom <= top) return '';
        const { total } = zones[b.zi].spec;
        const d = this.bandPath(this.edgeX(total, W, mL, mR), top, bottom, W, phase);
        return `<path d="${d}" fill="${this.band(this.tierFor(total))}" data-zone="${b.zi + 1}" data-total="${total}"/>`;
      }).join('');
      if (!paths) continue;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'quality-overlay');
      // The canvas reaches a sheet-width left of the sheet (totals past
      // TARGET run off the page into the gutter) and half a gap above and
      // below it (bands crossing a page break).
      const h = H + padTop + padBottom;
      svg.setAttribute('viewBox', `${-W} ${-padTop} ${2 * W} ${h}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.style.cssText = `position:absolute;top:${-padTop}px;left:${-W}px;width:${2 * W}px;height:${h}px;`
        + 'z-index:-1;pointer-events:none;';
      svg.innerHTML = paths;
      // Behind the text, as attention does: the page is its own stacking
      // context and the negative-z child paints above the sheet, below
      // the prose.
      if (getComputedStyle(page).position === 'static') page.style.position = 'relative';
      page.style.zIndex = '0';
      page.appendChild(svg);
      this._pages.push({ el: page, svg });
    }
    if (this.pinned) document.documentElement.classList.add('quality-held');
  },

  // The Quality toggle. Pinning it releases Attention, and Attention
  // pinning releases it (init) — one view at a time, or none.
  setPinned(on) {
    this.pinned = !!on;
    if (this.pinned && window.WriteSysAttention && window.WriteSysAttention.pinned) {
      window.WriteSysAttention.setPinned(false);
    }
    document.documentElement.classList.toggle('quality-held', this.pinned);
    document.dispatchEvent(new CustomEvent('ms:quality-pinned', { detail: { pinned: this.pinned } }));
    return this.pinned;
  },
  togglePinned() { return this.setPinned(!this.pinned); },

  teardown() {
    for (const p of this._pages) p.svg.remove();
    this._pages = [];
    document.documentElement.classList.remove('quality-held');
  },

  init() {
    document.addEventListener('ms:attention-pinned', (e) => {
      if (e.detail && e.detail.pinned && this.pinned) this.setPinned(false);
    });
  },
};

if (typeof window !== 'undefined') {
  window.WriteSysQuality = WriteSysQuality;
  if (typeof document !== 'undefined' && document.addEventListener) WriteSysQuality.init();
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = WriteSysQuality;
}
