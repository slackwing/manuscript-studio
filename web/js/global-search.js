/**
 * Global top-bar search. Typing suggests manuscripts and scratchpads whose
 * TITLE holds the phrase (the exact-phrase rule, search-phrase.js — the
 * same one the server searches with), over the /api/home payload. The first
 * row is the search itself: Enter on it opens a NEW search tab (the search
 * page, search.html — every Enter its own tab); arrowing down picks a
 * title instead. A manuscript opens as its tab; a scratchpad opens THE
 * scratchpad modal — over the landing page or an open manuscript alike.
 */
const WriteSysGlobalSearch = {
  data: null,
  fetchedAt: 0,
  activeIdx: 0,
  items: [],

  init() {
    this.input = document.getElementById('gs-input');
    this.dropdown = document.getElementById('gs-dropdown');
    if (!this.input || !this.dropdown) return;
    this.input.addEventListener('focus', () => { this.load(); if (this.input.value) this.render(); });
    this.input.addEventListener('input', () => this.render());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#global-search')) this.hide();
    });
  },

  async load(force = false) {
    if (!force && this.data && Date.now() - this.fetchedAt < 30000) return this.data;
    try {
      this.data = await WriteSysHttp.get('api/home');
      this.fetchedAt = Date.now();
    } catch (e) {
      console.warn('search index load failed', e);
      this.data = { manuscripts: [], scratchpads: [] };
    }
    return this.data;
  },

  esc(t) { return escapeHTML(t); }, // the one escaper (text-markers.js)

  // Titles holding the phrase, as the dropdown lists them (pure — no DOM).
  matches(q, data) {
    const re = window.WriteSysSearchPhrase.compile(q);
    if (!re) return { manuscripts: [], scratchpads: [] };
    const has = (t) => { re.lastIndex = 0; return re.test(t || ''); };
    return {
      manuscripts: (data.manuscripts || []).filter((m) => has(m.display_name) || has(m.name)).slice(0, 8),
      scratchpads: (data.scratchpads || []).filter((s) => has(s.title)).slice(0, 8),
    };
  },

  async render() {
    const q = this.input.value.trim();
    if (!q) { this.hide(); return; }
    await this.load();
    if (this.input.value.trim() !== q) return; // typed on while it loaded
    const { manuscripts: ms, scratchpads: sp } = this.matches(q, this.data);
    this.items = [
      { type: 'search', q },
      ...ms.map(m => ({ type: 'manuscript', id: m.manuscript_id, title: m.display_name || m.name })),
      ...sp.map(s => ({ type: 'scratchpad', id: s.scratchpad_id, title: s.title })),
    ];
    this.activeIdx = 0;
    let html = `<button type="button" class="gs-go" data-idx="0">${window.WriteSysIcons ? window.WriteSysIcons.search(13) : ''}`
      + `<span class="gs-title">${this.esc(q)}</span><span class="gs-meta">↵</span></button>`;
    if (ms.length) {
      html += '<div class="gs-group">Manuscripts</div>' + ms.map((m, i) =>
        this.itemHTML(1 + i, 'manuscript', m.display_name || m.name, `${(m.word_count || 0).toLocaleString('en-US')} words`)).join('');
    }
    if (sp.length) {
      html += '<div class="gs-group">Scratchpads</div>' + sp.map((s, i) =>
        this.itemHTML(1 + ms.length + i, 'scratchpad', s.title,
          new Date(s.updated_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))).join('');
    }
    this.dropdown.innerHTML = html;
    this.dropdown.hidden = false;
    this.dropdown.querySelectorAll('[data-idx]').forEach(btn => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => this.pick(parseInt(btn.dataset.idx, 10)));
    });
    this.highlight();
  },

  itemHTML(idx, type, title, meta) {
    const kind = type === 'manuscript' ? 'Book' : 'Pad';
    return `<button type="button" class="gs-item" data-idx="${idx}">
      <span class="gs-kind gs-kind-${type}">${kind}</span>
      <span class="gs-title">${this.esc(title)}</span>
      <span class="gs-meta">${this.esc(meta)}</span></button>`;
  },

  highlight() {
    this.dropdown.querySelectorAll('[data-idx]').forEach((el) =>
      el.classList.toggle('active', +el.dataset.idx === this.activeIdx));
  },

  onKey(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Enter searches even before the dropdown has drawn (a fast typist).
      if (this.dropdown.hidden || !this.items.length) this.search(this.input.value);
      else this.pick(this.activeIdx);
      return;
    }
    if (this.dropdown.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); this.activeIdx = Math.min(this.activeIdx + 1, this.items.length - 1); this.highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.activeIdx = Math.max(this.activeIdx - 1, 0); this.highlight(); }
    else if (e.key === 'Escape') { this.hide(); this.input.blur(); }
  },

  search(q) {
    q = String(q || '').trim();
    if (!q || !window.WriteSysTabs || !window.WriteSysTabs.openSearch) return;
    this.hide();
    this.input.value = '';
    this.input.blur();
    window.WriteSysTabs.openSearch(q);
  },

  pick(idx) {
    const item = this.items[idx];
    if (!item) return;
    if (item.type === 'search') { this.search(item.q); return; }
    this.hide();
    this.input.value = '';
    if (item.type === 'manuscript') {
      const href = `./?manuscript_id=${item.id}`;
      if (!(window.WriteSysTabs && window.WriteSysTabs.route(href, { name: item.title }))) window.location.href = href;
    } else if (window.WriteSysScratchpadModal) {
      window.WriteSysScratchpadModal.open(item.id);
    }
  },

  hide() {
    this.dropdown.hidden = true;
    this.items = [];
  },
};

if (typeof window !== 'undefined') {
  if (document.readyState !== 'complete') {
    document.addEventListener('DOMContentLoaded', () => WriteSysGlobalSearch.init());
  } else {
    WriteSysGlobalSearch.init();
  }
  window.WriteSysGlobalSearch = WriteSysGlobalSearch;
}
