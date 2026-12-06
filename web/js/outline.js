/**
 * Left-margin document outline (TEX_COMMANDS_PLAN.md §5).
 *
 * Builds a Part -> Chapter -> Anchor nav for the left margin from the book
 * as you see it (suggestions included). Clicking an item scrolls to its sentence.
 * Non-fatal: an empty or failed outline just hides the panel.
 *
 * The Zones tab is the same outline with zones for leaves instead of
 * anchors (WriteSysZoneIndex at the end of the file — one implementation,
 * two instances).
 */
// Per-instance state: every outline instance OWNS these (an instance made
// with Object.create would otherwise read — and, for the timer, clear —
// the outline's own: the Zones caret never bound its scroll tracking).
const outlineState = () => ({
  el: null,
  itemNodes: [],
  itemStarts: [],
  caretEl: null,
  _pageInfoTimer: null,
  _scrollBound: false,
  _rafPending: false,
  _userScrolledOutline: false,
});

const WriteSysOutline = {
  ...outlineState(),
  apiBaseUrl: 'api',
  elId: 'outline-margin',
  leaf: 'anchor', // what hangs under the headings: 'anchor' | 'zone'
  // slug -> sentence_id, for resolving inline &reference targets.
  slugMap: {},

  init() {
    this.el = document.getElementById(this.elId);
  },

  // The outline is built here, from the effective (suggested-or-committed)
  // sentence fragments, so suggested structure previews in the nav.
  async loadForMigration(migrationID) {
    this.refresh();
  },

  // refresh rebuilds the outline from the renderer's current sentences with
  // suggestions overlaid — reusing the same fragment segmentation the renderer
  // uses, so the nav matches what's on the page. Call on load and re-render.
  refresh() {
    if (!this.el) return;
    const r = window.WriteSysRenderer;
    const cmd = window.WriteSysCommand;
    if (!r || !r.currentSentences || !cmd) {
      this.render({ parts: [], top_chapters: [], top_anchors: [] });
      return;
    }
    const sug = (window.WriteSysSuggestions && window.WriteSysSuggestions.renderBySentenceId) || {};
    this.render(this.buildOutline(r.currentSentences, sug, cmd));
  },

  // buildOutline — THE outline (the server's twin was removed 2026-11-30),
  // built over EFFECTIVE fragments (tests/test-outline-units.js):
  // for each sentence use its suggestion if present, segment into fragments,
  // and place title/part/chapter/anchor blocks into the tree. All fragments of
  // a sentence share its id (used as the scroll target).
  //
  // leaf 'zone' (the Zones tab): the leaves are the &zones instead — "Zone
  // 1", "Zone 2"… in reading order, the order quality.js numbers their
  // glyphs in — filed into the same `anchors` slots.
  buildOutline(sentences, sug, cmd, leaf = this.leaf) {
    const zones = leaf === 'zone';
    let zoneN = 0;
    const zoneRow = (c, id) => { zoneN++; return { description: `Zone ${zoneN}`, zone: zoneN, args: c.args || [], sentence_id: id }; };
    const o = { title: null, parts: [], top_chapters: [], top_anchors: [] };
    let curPart = -1, curChapter = -1;
    const canon = (window.WriteSysCanonicalize && window.WriteSysCanonicalize.canonicalize)
      ? window.WriteSysCanonicalize.canonicalize
      : (t) => t;
    const place = (a) => {
      if (curPart >= 0 && curChapter >= 0) o.parts[curPart].chapters[curChapter].anchors.push(a);
      else if (curPart >= 0) o.parts[curPart].anchors.push(a);
      else if (curChapter >= 0) o.top_chapters[curChapter].anchors.push(a);
      else o.top_anchors.push(a);
    };
    // An anchor introduces what FOLLOWS (the page rides its ⚓ onto the next
    // paragraph — across a heading too). So an anchor is held until the
    // next prose; a part/chapter heading arriving first opens its container
    // and the held anchors file there (2026-11-28: "The cobalt night" sat
    // right before a suggested chapter V and listed under IV).
    let held = [];
    const pushAnchor = (a) => { held.push(a); };
    const settle = () => { held.forEach(place); held = []; };
    for (const s of sentences) {
      const rawEff = (sug[s.id] !== undefined) ? sug[s.id] : s.text;
      const eff = canon(rawEff);
      // One sentence (a multi-paragraph suggestion) can carry SEVERAL
      // headings; each row remembers which one it is (`head`, 0-based) so
      // page numbers and clicks address THAT heading, not the sentence's
      // first (2026-11-28: "III The airport" and "V" shared a row — the
      // airport showed 1pp and V swallowed the placeholder's pages).
      let headN = 0;
      for (const f of cmd.segmentFragments(eff)) {
        if (f.kind !== 'command') {
          // A zone alone on its line is not prose: the page carries its
          // glyph onto the next paragraph (render-html zoneOnly), across a
          // heading too — so it is held like an anchor, and it settles
          // nothing.
          const t = String(f.text || '').trim();
          const lone = f.kind === 'prose' && t ? cmd.parse(t) : null;
          if (lone && lone.kind === 'zone' && lone.raw === t) {
            if (zones) pushAnchor(zoneRow(lone, s.id));
            continue;
          }
          if (f.kind === 'prose' && t) settle(); // prose: held anchors land here
          // INLINE anchors/sketches (mid-prose, e.g. the tight canonize form
          // "prev.\n&sketch#id{label}\n\tcontent") outline exactly like
          // their block twins. Inline zones likewise, in the Zones tab.
          if (f.kind === 'prose' && cmd.findInline) {
            for (const ic of cmd.findInline(f.text)) {
              if (zones) {
                if (ic.kind === 'zone') pushAnchor(zoneRow(ic, s.id));
                continue;
              }
              const inlineLabel = (ic.args && ic.args[0]) || '';
              // No label = not outline-worthy (same rule as the block twins);
              // a slug is NOT required — "&anchor{The cobalt night}" between
              // two sentences lists like its block twin (2026-11-28; the slug
              // requirement here kept Andrew's inline anchors out).
              if ((ic.kind === 'anchor' || ic.kind === 'sketch') && inlineLabel.trim()) {
                pushAnchor({ description: inlineLabel, slug: ic.slug, sentence_id: s.id });
              }
            }
          }
          continue;
        }
        const c = f.cmd;
        const label = c.args[0] || '';
        const desc = c.args[1] || '';
        if (c.kind === 'title') {
          o.title = { name: label, slug: c.slug, sentence_id: s.id, head: headN++ };
        } else if (c.kind === 'part') {
          o.parts.push({ label, description: desc, slug: c.slug, sentence_id: s.id, head: headN++, chapters: [], anchors: [] });
          curPart = o.parts.length - 1; curChapter = -1;
          settle(); // held anchors open THIS part
        } else if (c.kind === 'chapter') {
          const ch = { label, description: desc, slug: c.slug, sentence_id: s.id, head: headN++, anchors: [] };
          if (curPart >= 0) { o.parts[curPart].chapters.push(ch); curChapter = o.parts[curPart].chapters.length - 1; }
          else { o.top_chapters.push(ch); curChapter = o.top_chapters.length - 1; }
          settle(); // held anchors open THIS chapter
        } else if (zones) {
          // A placeholder stands in for prose: held zones land before it.
          if (c.kind === 'placeholder' && cmd.placeholderSpec(c.args).valid) settle();
        } else if (c.kind === 'anchor' || c.kind === 'placeholder' || c.kind === 'sketch') {
          // A placeholder lists exactly like an anchor — indistinguishable in
          // the outline — using its {label}; mis-syntaxed placeholders render
          // as prose and stay out of the outline.
          let description = label;
          if (c.kind === 'placeholder') {
            const spec = cmd.placeholderSpec(c.args);
            if (!spec.valid) continue;
            description = spec.label;
          }
          // No label = not outline-worthy — one rule for anchors,
          // placeholders, and sketches alike.
          if (!description.trim()) continue;
          // A placeholder stands in for prose: anchors held so far land
          // before it, and it is held like an anchor itself.
          if (c.kind === 'placeholder') settle();
          pushAnchor({ description, slug: c.slug, sentence_id: s.id });
        }
      }
    }
    settle(); // nothing followed: the anchors stay where they were
    return o;
  },

  render(outline) {
    if (!this.el) return;
    // Rebuild the slug -> sentence_id map from the outline so inline
    // references can resolve their targets (the anchor outline's job).
    if (this.leaf === 'anchor') this.slugMap = {};
    const note = (n) => { if (this.leaf === 'anchor' && n && n.slug) this.slugMap[n.slug] = n.sentence_id; };
    if (outline.title) note(outline.title);
    (outline.top_chapters || []).forEach(c => { note(c); (c.anchors || []).forEach(note); });
    (outline.top_anchors || []).forEach(note);
    (outline.parts || []).forEach(part => {
      note(part);
      (part.chapters || []).forEach(c => { note(c); (c.anchors || []).forEach(note); });
      (part.anchors || []).forEach(note);
    });

    const items = [];

    // The title stays OUT of the nav (its slug is still resolvable above —
    // the chrome strip already names the manuscript, so a title row here
    // was redundant).
    (outline.top_chapters || []).forEach(c => this.pushChapter(items, c));
    (outline.top_anchors || []).forEach(a => this.pushAnchor(items, a));
    (outline.parts || []).forEach(part => {
      const label = [part.label, part.description].filter(Boolean).join(' — ');
      items.push(this.item('outline-part', label || '(part)', part.sentence_id, part.head));
      (part.chapters || []).forEach(c => this.pushChapter(items, c));
      (part.anchors || []).forEach(a => this.pushAnchor(items, a));
    });

    if (items.length === 0) {
      this.el.innerHTML = '';
      this.el.classList.remove('has-outline');
      // Reset the cached DOM handles too — leaving stale itemNodes/caretEl
      // here made the NEXT renderManuscript reject inside updatePageInfo →
      // updateCaret (querying '.outline-nav' in an emptied container) when
      // the outline transitioned non-empty → empty in place.
      this.itemNodes = [];
      this.itemStarts = [];
      this.caretEl = null;
      return;
    }

    // One caret element that glides to the active row (positioned absolutely
    // within the nav; moved via translateY with a CSS transition).
    this.el.innerHTML = `<nav class="outline-nav">` +
      `<span class="outline-caret" aria-hidden="true">◂</span>` +
      items.join('') + `</nav>`;
    // Labels are heading text — curled like the pages they name.
    if (window.WriteSysTextMarkers && window.WriteSysTextMarkers.curlQuotes) {
      window.WriteSysTextMarkers.curlQuotes(this.el);
    }
    this.el.classList.add('has-outline');
    this.caretEl = this.el.querySelector('.outline-caret');

    this.itemNodes = Array.from(this.el.querySelectorAll('.outline-item'));
    this.itemNodes.forEach(node => {
      node.addEventListener('click', () => {
        const id = node.dataset.sentenceId;
        const target = this.rowElement(node);
        if (window.WriteSysRenderer && window.WriteSysRenderer.scrollToSentence) {
          window.WriteSysRenderer.scrollToSentence(target || id);
        } else if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });

    // Page numbers / counts are DOM-position-derived, so compute them after
    // paged.js has laid the pages out. A short delay lets pagination settle;
    // also re-run on window resize (re-pagination changes page numbers).
    this.schedulePageInfo();
    this.attachScrollTracking();
  },

  // rowElement finds the on-page element an outline row stands for: for a
  // heading row, the `data-head`-th heading (h1/h2/h3) carrying the row's
  // sentence id — a multi-paragraph suggestion can hold several headings in
  // ONE sentence; for a zone row, the n-th zone glyph in the book; else the
  // sentence's first element.
  rowElement(node) {
    const zone = node.dataset.zone;
    if (zone) return document.querySelectorAll('.pagedjs_pages .cmd-zone-glyph')[Number(zone) - 1] || null;
    const id = node.dataset.sentenceId;
    const head = node.dataset.head;
    if (head !== undefined && head !== '') {
      const heads = document.querySelectorAll(`.pagedjs_pages :is(h1, h2, h3) .sentence[data-sentence-id="${id}"]`);
      if (heads[Number(head)]) return heads[Number(head)];
    }
    return document.querySelector(`.sentence[data-sentence-id="${id}"]`);
  },

  // pageOfRow returns the 1-based page number of an outline row's element
  // (its .pagedjs_page's DOM index + 1), or 0 if not found/paginated yet.
  pageOfRow(node) {
    const el = this.rowElement(node);
    if (!el) return 0;
    const page = el.closest('.pagedjs_page');
    if (!page) return 0;
    const pages = Array.from(document.querySelectorAll('.pagedjs_page'));
    const idx = pages.indexOf(page);
    return idx < 0 ? 0 : idx + 1;
  },

  schedulePageInfo() {
    clearTimeout(this._pageInfoTimer);
    this._pageInfoTimer = setTimeout(() => this.updatePageInfo(), 250);
  },

  // updatePageInfo fills each item's right column with its start page and the
  // number of pages that section spans (start of the next item minus this
  // one). The last item spans through the final page.
  updatePageInfo() {
    if (!this.itemNodes || this.itemNodes.length === 0) return;
    const totalPages = document.querySelectorAll('.pagedjs_page').length;
    if (totalPages === 0) return;
    const starts = this.itemNodes.map(n => this.pageOfRow(n) || 0);
    const isLeaf = (n) => n.classList.contains('outline-anchor') || n.classList.contains('outline-zone');
    for (let i = 0; i < this.itemNodes.length; i++) {
      const start = starts[i];
      // The next SECTION row (title/part/chapter) with a known start page
      // determines where this section ends. Leaf rows (anchors, placeholders
      // — which list as anchors — and zones) are skipped: they live INSIDE a
      // chapter, so a chapter's page count runs past them to the next real
      // section.
      let nextStart = totalPages + 1;
      for (let j = i + 1; j < starts.length; j++) {
        if (isLeaf(this.itemNodes[j])) continue;
        if (starts[j] > 0) { nextStart = starts[j]; break; }
      }
      const span = Math.max(1, nextStart - start);
      const info = this.itemNodes[i].querySelector('.outline-pageinfo');
      // A zone row shows its page number alone (a zone can end mid-page, so
      // a page count would mislead).
      if (info && this.itemNodes[i].classList.contains('outline-zone')) {
        info.innerHTML = start ? `<span class="outline-page">${start}</span><span class="outline-count"></span>` : '';
        info.title = start ? `starts on page ${start}` : '';
        continue;
      }
      // Page number / count are shown for CHAPTERS only — title and part are
      // dividers, not page-addressable content sections.
      const isChapter = this.itemNodes[i].classList.contains('outline-chapter');
      if (info && isChapter) {
        // Two columns: page number (dark) then page count (light). Always
        // show the count column — even "1pp" — so the two columns stay
        // aligned across rows (omitting it would let the page number slide
        // into the count column's space).
        const pageCol = start ? `<span class="outline-page">${start}</span>` : '';
        const countCol = start ? `<span class="outline-count">${span}pp</span>` : '';
        info.innerHTML = pageCol + countCol;
        info.title = start ? `starts on page ${start}, spans ${span} page${span > 1 ? 's' : ''}` : '';
      } else if (info) {
        info.innerHTML = '';
        info.title = '';
      }
    }
    this.itemStarts = starts;
    this.updateCaret();
  },

  // attachScrollTracking wires scroll/resize listeners (once) that move the
  // reading-position caret to the section at the viewport center. Listens on
  // window AND document (capture) so it catches scrolling regardless of which
  // element the scroll originates on.
  attachScrollTracking() {
    if (this._scrollBound) return;
    this._scrollBound = true;
    // When the outline is a short scrollable bar (mobile), the user may want to
    // browse it independently of the reading position. So: scrolling the
    // OUTLINE itself sets a "user browsing" flag that stops the caret from
    // yanking the outline back (updateCaret respects _userScrolledOutline);
    // scrolling the PAGES clears it, so the outline resumes following the caret.
    const onScroll = (e) => {
      const inOutline = this.el && e.target && (e.target === this.el || (e.target.contains && this.el.contains(e.target)) || (this.el.contains && e.target.nodeType === 1 && this.el.contains(e.target)));
      if (inOutline) {
        this._userScrolledOutline = true;   // browsing the outline — don't fight it
        return;                              // caret needn't recompute on an outline scroll
      }
      // A page/window scroll: the reading position moved, so re-follow it.
      this._userScrolledOutline = false;
      if (this._rafPending) return;
      this._rafPending = true;
      requestAnimationFrame(() => { this._rafPending = false; this.updateCaret(); });
    };
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    document.addEventListener('scroll', onScroll, { passive: true, capture: true });
    window.addEventListener('resize', () => { this.schedulePageInfo(); }, { passive: true });
    // Run once now (in case content is already scrolled or short).
    this.updateCaret();
  },

  // updateCaret glides the single caret element to the row whose section
  // contains the page at the viewport center. The caret moves via translateY
  // (with a CSS transition) so it physically slides between rows rather than
  // fading out and in.
  updateCaret() {
    if (!this.itemNodes || this.itemNodes.length === 0 || !this.caretEl) return;
    const pages = Array.from(document.querySelectorAll('.pagedjs_page'));
    if (pages.length === 0) return;
    // Which page is at the vertical center of the viewport?
    const centerY = window.innerHeight / 2;
    let centerPageIdx = 0;
    for (let i = 0; i < pages.length; i++) {
      const r = pages[i].getBoundingClientRect();
      if (r.top <= centerY && r.bottom >= centerY) { centerPageIdx = i; break; }
      if (r.top > centerY) { centerPageIdx = Math.max(0, i - 1); break; }
      centerPageIdx = i;
    }
    const centerPage = centerPageIdx + 1;
    // The active row is the last item whose start page <= centerPage.
    const starts = this.itemStarts || [];
    let activeIdx = -1;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] > 0 && starts[i] <= centerPage) activeIdx = i;
    }
    this.itemNodes.forEach((n, i) => n.classList.toggle('active', i === activeIdx));

    if (activeIdx < 0) { this.caretEl.style.opacity = '0'; return; }
    // Keep the active row visible. On desktop the outline fills the tall left
    // gutter so it never scrolls; on mobile it's a short horizontal bar (#outline
    // -margin scrolls internally), so the active row must be nudged into view or
    // the caret drifts off-screen as you scroll the book. This is a no-op when
    // the container doesn't overflow.
    const active = this.itemNodes[activeIdx];
    // Only pull the outline back to the caret when the user isn't actively
    // browsing the outline (set in attachScrollTracking). A page scroll clears
    // that flag, so following resumes.
    if (!this._userScrolledOutline && this.el.scrollHeight > this.el.clientHeight + 1) {
      const cTop = this.el.scrollTop;
      const cBot = cTop + this.el.clientHeight;
      const rTop = active.offsetTop;
      const rBot = rTop + active.offsetHeight;
      if (rTop < cTop) this.el.scrollTop = rTop - 6;
      else if (rBot > cBot) this.el.scrollTop = rBot - this.el.clientHeight + 6;
    }
    // Glide the caret to vertically center on the active row (both measured
    // relative to the nav so translateY is nav-local). Null-safe: a scroll/
    // resize handler may fire after the outline emptied.
    const nav = this.el.querySelector('.outline-nav');
    if (!nav) return;
    const navTop = nav.getBoundingClientRect().top;
    const rowRect = active.getBoundingClientRect();
    const y = (rowRect.top + rowRect.height / 2) - navTop;
    this.caretEl.style.opacity = '1';
    this.caretEl.style.transform = `translateY(${y}px)`;
  },

  pushChapter(items, c) {
    const label = [c.label, c.description].filter(Boolean).join(' — ');
    items.push(this.item('outline-chapter', label || '(chapter)', c.sentence_id, c.head));
    (c.anchors || []).forEach(a => this.pushAnchor(items, a));
  },

  pushAnchor(items, a) {
    if (a.zone) {
      // The zone's glyph tooltip, numbers and notes (quality.js), and its
      // tier's ink — the colour of its band, solid (2026-12-06). An
      // unscored zone stays grey.
      const Q = window.WriteSysQuality;
      const spec = Q ? Q.spec(a.args) : null;
      const title = Q ? Q.title(spec, a.zone) : a.description;
      const ink = spec && spec.valid ? Q.ink(Q.tierFor(spec.total)) : '';
      items.push(this.item(ink ? 'outline-zone zone-inked' : 'outline-zone', a.description, a.sentence_id, undefined, { zone: a.zone, title, ink }));
      return;
    }
    const label = a.description || (a.slug ? '#' + a.slug : '(anchor)');
    items.push(this.item('outline-anchor', label, a.sentence_id));
  },

  item(cls, text, sentenceId, head, extra = {}) {
    // Columns: text | page# | page-count. The reading-position caret is a
    // single element in the nav (not per-item) that glides to the active row.
    // `head` (headings only): which heading of its sentence this row is;
    // `extra.zone` (zone rows): which zone; `extra.ink`: its tier's colour.
    const headAttr = (head === undefined || head === null) ? '' : ` data-head="${head}"`;
    const zoneAttr = extra.zone ? ` data-zone="${extra.zone}"` : '';
    const inkAttr = extra.ink ? ` style="--zone-ink:${escapeHTML(extra.ink)}"` : '';
    const titleAttr = extra.title ? ` title="${escapeHTML(extra.title)}"` : '';
    return `<a class="outline-item ${cls}" data-sentence-id="${escapeHTML(sentenceId)}"${headAttr}${zoneAttr}${inkAttr}${titleAttr}>` +
      `<span class="outline-text">${escapeHTML(text)}</span>` +
      `<span class="outline-pageinfo"></span>` +
      `</a>`;
  },
};

// The Zones tab: the outline with zones for leaves. Its own element and
// state (itemNodes, caret, scroll tracking) — everything else is the
// outline's.
const WriteSysZoneIndex = Object.assign(Object.create(WriteSysOutline), outlineState(), {
  elId: 'zones-margin',
  leaf: 'zone',
});

if (typeof window !== 'undefined') {
  window.WriteSysOutline = WriteSysOutline;
  window.WriteSysZoneIndex = WriteSysZoneIndex;
}
