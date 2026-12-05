// Notes on the landing: the note tiles, the All-notes filters, the deep link to a note, and the card a note is born from.
// Methods of window.WriteSysHome (home.mjs assembles them; `this` is that object).

// Each tile's note object and how to re-mount it (watchNotes).
const liveTiles = new WeakMap();

export const notes = {
  // ---- All-notes search filters -----------------------------------------
  // The SAME criteria chip-row the settings Daily-task-rules builder uses
  // (note-criteria.mjs buildCriteriaRow) plus a literal text search. Filtering
  // is client-side over the already-loaded notes; only the GRID re-renders,
  // so the text input keeps focus while typing.
  mountNoteFilters(root) {
    const grid = root.querySelector('[data-note-grid]');
    if (!grid) return;
    if (!this.noteFilter) {
      this.noteFilter = { task_type: null, priority: null, impact: null, blocked: null, color: null, tags: [], text: '' };
    }
    const bar = document.createElement('div');
    bar.className = 'nf-bar';
    bar.innerHTML = '<div id="nf-crit" class="dr-row nf-crit"></div>'
      + '<input type="text" id="nf-text" class="nf-text" placeholder="search text (literal)">';
    grid.parentNode.insertBefore(bar, grid);
    const txt = bar.querySelector('#nf-text');
    txt.value = this.noteFilter.text;
    txt.addEventListener('input', () => {
      this.noteFilter.text = txt.value;
      this.applyNoteFilter();
    });
    this.renderNoteCritRow();
    this.applyNoteFilter();
  },

  renderNoteCritRow() {
    const host = document.getElementById('nf-crit');
    if (!host) return;
    window.WriteSysNoteWidget.buildCriteriaRow(host, this.noteFilter, () => {
      this.renderNoteCritRow();
      this.applyNoteFilter();
    });
  },

  applyNoteFilter() {
    const grid = document.querySelector('[data-note-grid]');
    if (!grid) return;
    const f = this.noteFilter;
    const W = window.WriteSysNoteWidget;
    const needle = f.text.trim().toLowerCase();
    const matches = (this.data.notes || []).filter(n =>
      W.criteriaMatches(f, n)
      && (!needle || (n.body || '').toLowerCase().includes(needle)));
    grid.innerHTML = '';
    if (!matches.length) grid.innerHTML = '<div class="home-empty">No matching notes.</div>';
    matches.forEach(n => grid.appendChild(this.noteCardEl(n)));
    if (grid.dataset.noteGhost) this.mountNoteGhost(grid, 'notes');
  },

  // A note in a grid (2026-11-29): the tile is THE live note — the shared
  // component, every chip and control, bound to the API (note-controller.mjs
  // mountLiveNote: the same mount the modal and the veil use) — followed by
  // a caption with where it lives, which opens the note modal (placements).
  // No frame of its own: the rounded card is for manuscripts / scratchpads /
  // boards. Someone else's note keeps its text theirs (lockBody).
  noteCardEl(n) {
    const ctx = n.context || 'no context';
    const tile = document.createElement('div');
    tile.className = `note-tile color-${this.esc(n.color)}`;
    if (n.completed_at) tile.classList.add('note-done'); // All-notes shows completed
    tile.dataset.noteId = n.note_id;
    if (n.scratchpad_id) tile.dataset.scratchpadId = n.scratchpad_id;
    if (n.manuscript_id) tile.dataset.manuscriptId = n.manuscript_id;
    if (n.sentence_id) tile.dataset.sentenceId = n.sentence_id;

    const W = window.WriteSysNoteWidget;
    const slot = document.createElement('div');
    slot.className = 'note-tile-note';
    tile.appendChild(slot);
    if (W && W.mountLiveNote) {
      const me = (window.currentSession && window.currentSession.username) || '';
      const mount = () => W.mountLiveNote(slot, n, {
        lockBody: !!(n.owner && me && n.owner !== me),
        onGone: () => { tile.remove(); this.forgetNote(n.note_id); this.afterTileGone(); },
        onPinned: () => {},
      });
      mount();
      liveTiles.set(tile, { note: n, mount });
    } else {
      const body = document.createElement('p');
      body.className = 'note-readonly-body';
      body.textContent = n.body || n.default_body || '(empty note)';
      slot.appendChild(body);
    }

    const foot = document.createElement('div');
    foot.className = 'note-tile-foot';
    const ctxBtn = document.createElement('span');
    ctxBtn.className = 'note-tile-ctx';
    ctxBtn.textContent = ctx;
    ctxBtn.title = 'Open';
    ctxBtn.setAttribute('role', 'button');
    ctxBtn.tabIndex = 0;
    // The caption opens the note modal (placements); the note itself is
    // live — clicks in it edit.
    const open = () => { if (window.WriteSysNoteModal) window.WriteSysNoteModal.open(n.note_id); };
    ctxBtn.addEventListener('click', open);
    ctxBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    foot.appendChild(ctxBtn);
    tile.appendChild(foot);
    return tile;
  },

  // A note deleted / completed from its tile leaves the lists the views
  // re-render from, so a filter change cannot bring it back as a live tile.
  forgetNote(noteId) {
    const drop = (list) => (list || []).filter((x) => x.note_id !== noteId);
    if (this.data && this.data.notes) this.data.notes = drop(this.data.notes);
    if (this.board && this.board.notes) this.board.notes = drop(this.board.notes);
  },

  // A tile left the grid (deleted / completed): the section counts and the
  // board's count follow.
  afterTileGone() {
    const grid = document.querySelector('#home-root .board-page [data-note-grid]');
    const count = document.querySelector('#home-root .board-head .home-count');
    if (grid && count) count.textContent = String(grid.querySelectorAll('.note-tile').length);
  },

  // Fills a view's note grid with the shared component's tiles; the "+"
  // creator follows the last card where the view has one (a free note; on
  // a board, a note born on the board — the server prescribes what the
  // board asks of it).
  fillNoteGrid(root, notes, view) {
    const grid = root.querySelector('[data-note-grid]');
    if (!grid) return;
    if (grid.dataset.noteGhost) setTimeout(() => this.mountNoteGhost(grid, view), 0); // after the cards
    // The daily board is at most 4 across (4 × 4 = its 16).
    if (view === 'daily') grid.classList.add('daily-grid');
    if (!notes.length) {
      if (!grid.dataset.noteGhost) grid.outerHTML = '<div class="home-empty">Nothing here yet.</div>';
      return;
    }
    notes.forEach((n) => {
      const card = this.noteCardEl(n);
      if (view === 'daily' && n.done_today) this.markDailyDone(card);
      grid.appendChild(card);
    });
  },

  // Daily tasks: a note awarded points today dims under a big green check
  // (still clickable) — the points grid's daily green (2026-12-04; it was
  // gold, which read as the grid's gold "other" points).
  markDailyDone(card) {
    if (card.classList.contains('daily-done')) return;
    card.classList.add('daily-done');
    const ov = document.createElement('div');
    ov.className = 'daily-check';
    ov.innerHTML = '<svg width="64" height="64" viewBox="0 0 24 24">'
      + '<path d="M4.5 13l5 5L20 6.5" fill="none" stroke="#fff" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>'
      + '<path d="M4.5 13l5 5L20 6.5" fill="none" stroke="#74b355" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>'
      + '</svg>';
    card.appendChild(ov);
  },

  // A note changed or was scored through any surface on this page — a tile,
  // the note modal over the tiles — and every tile of it follows at once
  // (notes review F11; before, only the reload when the modal closed did):
  //   changed  a tile holding ANOTHER copy takes the fields and re-mounts
  //            (the tile it was changed on already shows it); the tile's
  //            colour class follows either way
  //   scored   the daily board puts its green check on the note; the
  //            landing's points grid fetches today's total again
  watchNotes() {
    const W = window.WriteSysNoteWidget;
    if (this._watchingNotes || !W || !W.subscribe) return;
    this._watchingNotes = true;
    W.subscribe((ev) => {
      const tiles = [...document.querySelectorAll(`#home-root .note-tile[data-note-id="${CSS.escape(String(ev.id))}"]`)];
      if (ev.type === 'changed') {
        tiles.forEach((tile) => {
          const live = liveTiles.get(tile);
          if (!live) return;
          if (live.note !== ev.origin) { Object.assign(live.note, ev.fields); live.mount(); }
          if (ev.fields.color) tile.className = tile.className.replace(/\bcolor-\S+/, `color-${live.note.color}`);
        });
      } else if (ev.type === 'scored') {
        if (this.view() === 'daily') {
          tiles.forEach((tile) => {
            const live = liveTiles.get(tile);
            if (live) live.note.done_today = true;
            this.markDailyDone(tile);
          });
        }
        if (this.points) this.refreshPoints();
      }
    });
  },

  // ?note=<id> (the settings table's go-to arrow): scroll to the note's
  // tile and flash it — once; a later re-render must not yank the scroll.
  followNoteDeepLink(root) {
    const target = new URLSearchParams(window.location.search).get('note');
    if (!target || this._noteDeepLinked) return;
    const card = root.querySelector(`.note-tile[data-note-id="${CSS.escape(target)}"]`);
    if (!card) return;
    this._noteDeepLinked = true;
    card.scrollIntoView({ block: 'center' });
    card.classList.add('note-flash');
    setTimeout(() => card.classList.remove('note-flash'), 2400);
  },

  // The note creator after a grid's last tile (2026-11-29): the grey
  // UNCREATED note — the same component the manuscript margin uses
  // (note-uncreated.mjs buildUncreatedNote), here born FREE on the landing or
  // ON THE BOARD, where its defaults are the board's prescription (what the
  // board asks of a note: colour, tags, dims — previewed on the card before
  // the note exists). Typing / a colour / a type creates it; the note then
  // opens in the modal, caret after what was typed.
  mountNoteGhost(grid, view) {
    const W = window.WriteSysNoteWidget;
    if (!grid || !W || grid.querySelector('.uncreated-note')) return;
    const hasNotes = !!grid.querySelector('.note-tile');
    const el = W.buildUncreatedNote({
      variant: hasNotes ? 'subsequent' : 'first',
      defaults: view === 'board' ? this.boardDefaults() : {},
      onCreate: (text, dims, ta) => (view === 'board' ? this.createBoardNote(text, dims, ta) : this.createFreeNote(text, dims, ta)),
    });
    el.classList.add('note-ghost');
    grid.appendChild(el);
  },

  // Characters typed during the create round trip landed in the ghost's
  // textarea (which is about to be replaced) — keep them.
  async settleTyped(noteId, text, textarea) {
    const live = textarea && typeof textarea.value === 'string' ? textarea.value : null;
    if (live === null || live === (text || '') || !live.trim()) return;
    try { await window.WriteSysNoteAPI.update(noteId, { body: live }); }
    catch (e) { console.warn(`note ${noteId}: text typed while it was created not saved:`, e && e.message ? e.message : e); }
  },

  // A free note, born on the landing (2026-11-25): placed nowhere. Since
  // 2026-11-29 it is born from the grey uncreated note — with what was
  // typed / the colour / the type picked there — and opens in the modal,
  // caret after the text.
  async createFreeNote(text, dims = {}, textarea = null) {
    const api = window.WriteSysNoteAPI;
    if (!api) return null;
    const ctx = dims.task_type ? { task_type: dims.task_type, impact: dims.impact || 'n/a' } : {};
    const made = await api.create({ color: dims.color || 'yellow', body: text && text.trim() ? text : null, priority: dims.priority || 'none', ctx });
    await this.settleTyped(made.note_id, text, textarea);
    await this.reload();
    if (window.WriteSysNoteModal) window.WriteSysNoteModal.open(made.note_id, { focus: true });
    return made;
  },
};
