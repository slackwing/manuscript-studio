// A board (BOARDS_PLAN.md): its page, its notes, its defaults for a new note, creating and closing one.
// Methods of window.WriteSysHome (home.mjs assembles them; `this` is that object).
export const board = {
  // The board page (BOARDS_PLAN.md): name · Delete, the shared rules editor
  // (with the manuscript picker), then the notes it shows. A SYSTEM board
  // (061) has a fixed name (a plain heading), cannot be deleted and has no
  // rules of its own — its feature picks the notes (Mantras: tagged
  // "mantra"); the sort stays the user's.
  boardView() {
    const B = this.board || { board: { name: '' }, notes: [], rules: [], manuscripts: [] };
    const notes = B.notes || [];
    const sys = !!B.board.system;
    const html = `<section class="home-section board-page${sys ? ' board-system' : ''}" data-board-id="${B.board.board_id}"${sys ? ` data-system="${this.esc(B.board.system)}"` : ''}>
        <div class="home-section-head board-head">
          ${sys ? `<h2 class="board-title">${this.esc(B.board.name)}</h2>` : `<input class="board-name" value="${this.esc(B.board.name)}" placeholder="Untitled" aria-label="Board title">`}
          <span class="home-count">${notes.length}</span>
          <span class="board-sort" id="board-sort"></span>
          ${sys ? '' : '<button type="button" class="board-delete" title="Delete board">Delete</button>'}
        </div>
        ${sys ? '' : '<div class="settings-section board-rules" id="board-rules"></div>'}
        <div class="card-grid" data-note-grid data-note-ghost="1"></div>
      </section>`;
    return { html, notes };
  },

  // The board page: name saves on change (and renames the tab), Delete
  // closes the tab; the shared rules editor (picker on) refreshes the grid
  // after every change.
  wireBoardPage(root) {
    const B = this.board;
    const id = B.board.board_id;
    const nameEl = root.querySelector('.board-name');
    if (nameEl) nameEl.addEventListener('change', async () => {
      const name = nameEl.value.trim();
      if (!name) { nameEl.value = B.board.name; return; }
      try {
        await WriteSysHttp.put(`api/boards/${id}`, { name });
        B.board.name = name;
        this.renameTab(id, name);
      } catch (e) { nameEl.value = B.board.name; }
    });
    if (nameEl) nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameEl.blur(); });
    const delBtn = root.querySelector('.board-delete');
    if (delBtn) delBtn.addEventListener('click', async () => {
      if (!window.confirm(`Delete board "${B.board.name}"?`)) return;
      await WriteSysHttp.del(`api/boards/${id}`).catch(() => {});
      this.closeBoardTab(id);
    });
    // The sort (060), applied after the rules: recent | manuscript.
    const sortHost = root.querySelector('#board-sort');
    const W = window.WriteSysNoteWidget;
    const mountSort = () => {
      if (!sortHost || !W) return;
      sortHost.innerHTML = '';
      sortHost.appendChild(W.buildDimChip({
        cls: 'dim-sort',
        value: B.board.sort || 'recent',
        loadOptions: async () => ['recent', 'manuscript'].map((v) => ({ value: v, label: v })),
        onPick: async (v) => {
          try { await WriteSysHttp.put(`api/boards/${id}`, { sort: v }); B.board.sort = v; } catch (e) { /* unchanged */ }
          mountSort();
          this.refreshBoardNotes();
        },
      }));
    };
    mountSort();
    const RE = window.WriteSysRulesEditor;
    const host = root.querySelector('#board-rules');
    if (RE && host) {
      const cfg = RE.forBoard(id);
      cfg.manuscripts = {
        list: B.manuscripts || [],
        selected: (B.board.manuscript_ids || []).slice(),
        onChange: (ids) => WriteSysHttp.put(`api/boards/${id}`, { manuscript_ids: ids }),
      };
      cfg.onChange = () => this.refreshBoardNotes();
      this.boardEditor = RE.mount(host, cfg);
    }
  },

  async refreshBoardNotes() {
    const id = this.board && this.board.board && this.board.board.board_id;
    if (!id) return;
    try { this.board = await WriteSysHttp.get('api/boards/' + id); } catch (e) { return; }
    const grid = document.querySelector('#home-root .board-page [data-note-grid]');
    const count = document.querySelector('#home-root .board-head .home-count');
    if (!grid) return;
    grid.innerHTML = '';
    (this.board.notes || []).forEach((n) => grid.appendChild(this.noteCardEl(n)));
    if (count) count.textContent = String((this.board.notes || []).length);
    this.mountNoteGhost(grid, 'board');
  },

  // The board's prescription (GET api/boards/{id}) as the ghost's defaults.
  boardDefaults() {
    const p = (this.board && this.board.prescription) || {};
    return { color: p.color, tags: p.tags, task_type: p.task_type, priority: p.priority, impact: p.impact, blocked: p.blocked };
  },

  // A note born on the board: POST api/boards/{id}/notes — the server makes
  // a note that satisfies what the board asks (its first rule with quota,
  // inside its manuscript scope; a system board's pick; the caller's text
  // and picks where the board is silent) — then the board refreshes and
  // the note opens in the modal.
  async createBoardNote(text, dims = {}, textarea = null) {
    const id = this.board && this.board.board && this.board.board.board_id;
    if (!id) return null;
    const payload = Object.assign({},
      dims.color ? { color: dims.color } : {},
      text && text.trim() ? { body: text } : {},
      dims.task_type ? { task_type: dims.task_type, priority: dims.priority, impact: dims.impact } : {});
    const made = await WriteSysHttp.post(`api/boards/${id}/notes`, payload);
    await this.settleTyped(made.note_id, text, textarea);
    await this.refreshBoardNotes();
    if (window.WriteSysNoteModal) window.WriteSysNoteModal.open(made.note_id, { focus: true });
    return made;
  },

  renameTab(id, name) { window.WriteSysShell.rename('board', id, name); },

  closeBoardTab(id) {
    if (!window.WriteSysShell.close('board', id)) window.location.href = 'home.html';
  },

  // ---- Boards (BOARDS_PLAN.md) -------------------------------------------
  async createBoard() {
    const now = new Date();
    let b;
    try { b = await WriteSysHttp.post('api/boards', { name: `Untitled ${now.getMonth() + 1}/${now.getDate()}` }); } catch (e) { return; }
    await this.reload();
    if (window.WriteSysTabs) window.WriteSysTabs.openBoard(b.board_id, b.name);
  },
};
