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
 * The band's inner edge is a mild sine wave — decoration, no data. Its
 * colour steps red → green by tier; the WIDTH carries the exact total, so
 * colour is only a second cue (and the glyph's tooltip has the numbers).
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
  // Tiers by total, highest first. Hues are the author's; `band` is the
  // translucent fill behind the text, `ink` the glyph while Quality is on.
  TIERS: [
    { min: 5, name: 'green', band: 'rgba(25,140,75,0.36)', ink: '#2e8b57' },
    { min: 4, name: 'lime', band: 'rgba(120,185,45,0.40)', ink: '#6f9e2a' },
    { min: 3, name: 'yellow', band: 'rgba(245,200,10,0.50)', ink: '#c99a06' },
    { min: 2, name: 'orange', band: 'rgba(245,125,25,0.40)', ink: '#e07018' },
    { min: 0, name: 'red', band: 'rgba(210,45,40,0.32)', ink: '#c0392b' },
  ],
  WAVE: { amplitude: 2.5, wavelength: 36, step: 2 }, // px, page-local

  // The glyph: a small band with a wavy inner edge — the view in miniature.
  GLYPH_SVG: '<svg width="9" height="13" viewBox="0 0 9 13" aria-hidden="true">'
    + '<path fill="currentColor" d="M9 0H4.5C3 1.1 3 2.15 4.5 3.25S6 5.4 4.5 6.5S3 8.65 4.5 9.75S6 11.9 4.5 13H9z"/></svg>',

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
  // [{zi, top, bottom}]). A zone that closed the one before it on the same
  // page meets it at the middle of the gap between them, so a zone runs
  // unbroken; a line both share belongs to the later zone (its glyph is
  // there). A zone closed by a heading ends at its own last line.
  bands(zones) {
    const byPage = new Map();
    zones.forEach((z, zi) => {
      for (const [pi, box] of z.boxes) {
        if (!byPage.has(pi)) byPage.set(pi, []);
        byPage.get(pi).push({ zi, top: box.top, bottom: box.bottom });
      }
    });
    for (const list of byPage.values()) {
      list.sort((a, b) => a.zi - b.zi);
      for (let k = 1; k < list.length; k++) {
        const prev = list[k - 1];
        const cur = list[k];
        const adjacent = cur.zi === prev.zi + 1 && zones[prev.zi].closedBy === 'zone';
        if (prev.bottom > cur.top) prev.bottom = cur.top;
        else if (adjacent) {
          const seam = (prev.bottom + cur.top) / 2;
          prev.bottom = seam;
          cur.top = seam;
        }
      }
    }
    return byPage;
  },

  // bandPath: from the sheet's right edge W in to x, the inner edge waving
  // with y (phase from the page top, so neighbouring zones stay in step).
  bandPath(x, top, bottom, W) {
    const { amplitude, wavelength, step } = this.WAVE;
    const at = (y) => x + amplitude * Math.sin((2 * Math.PI * y) / wavelength);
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
    const ink = tier ? ` style="--zone-ink:${tier.ink}"` : '';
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
    const sel = ['.cmd-zone-glyph', '.sentence', ...HEADING.split(', ')]
      .map((s) => `.pagedjs_pages ${s}`).join(', ');
    for (const el of document.querySelectorAll(sel)) {
      if (el.classList.contains('cmd-zone-glyph')) {
        if (open) open.closedBy = 'zone';
        const spec = this.spec([el.dataset.scores || '', ...(el.dataset.notes ? [el.dataset.notes] : [])]);
        open = { el, spec, boxes: new Map(), closedBy: 'end' };
        zones.push(open);
        continue;
      }
      if (el.matches(HEADING)) {
        if (open) open.closedBy = 'break';
        open = null;
        continue;
      }
      if (!open || el.closest(HEADING) || el.matches('.fn-body, .fn-call, .cmd-anchor-glyph')) continue;
      for (const r of el.getClientRects()) {
        if (r.width <= 1 || r.height <= 1) continue;
        const pi = pageOf(r.left + r.width / 2, r.top + r.height / 2);
        if (pi < 0) continue;
        const s = scaleOf(pi);
        const top = (r.top - pageRects[pi].top) / s;
        const bottom = top + r.height / s;
        const box = open.boxes.get(pi);
        if (box) {
          box.top = Math.min(box.top, top);
          box.bottom = Math.max(box.bottom, bottom);
        } else {
          open.boxes.set(pi, { top, bottom });
        }
      }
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
    for (const [pi, list] of this.bands(zones)) {
      const drawn = list.filter((b) => zones[b.zi].spec.valid && b.bottom > b.top);
      if (!drawn.length) continue;
      const page = pages[pi];
      const W = page.offsetWidth;
      const H = page.offsetHeight;
      const area = page.querySelector('.pagedjs_area') || page.querySelector('.pagedjs_page_content');
      const s = scaleOf(pi);
      const ar = area ? area.getBoundingClientRect() : pageRects[pi];
      const mL = (ar.left - pageRects[pi].left) / s;
      const mR = (pageRects[pi].right - ar.right) / s;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'quality-overlay');
      // The canvas reaches a sheet-width left of the sheet: totals past
      // TARGET run off the page into the gutter.
      svg.setAttribute('viewBox', `${-W} 0 ${2 * W} ${H}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.style.cssText = `position:absolute;top:0;left:${-W}px;width:${2 * W}px;height:${H}px;`
        + 'z-index:-1;pointer-events:none;';
      svg.innerHTML = drawn.map((b) => {
        const { total } = zones[b.zi].spec;
        const d = this.bandPath(this.edgeX(total, W, mL, mR), b.top, b.bottom, W);
        return `<path d="${d}" fill="${this.tierFor(total).band}" data-zone="${b.zi + 1}" data-total="${total}"/>`;
      }).join('');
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
