// The views (home.html?view=…) and putting one in place: the view table, the landing, the daily page, and wiring the cards.
// Methods of window.WriteSysHome (home.mjs assembles them; `this` is that object).
export const views = {
  // Puts the current view (home.html?view=…) in place and wires it.
  render() {
    const root = document.getElementById('home-root');
    const view = this.view();
    // CSS caps the landing's grids at 4 across off this (home.css).
    root.dataset.view = view;
    const { html, notes } = this.viewContent(view);
    root.innerHTML = html;
    // Note cards are built as elements (they mount the shared note
    // component), so a view's markup holds an empty grid they fill after.
    if (notes) this.fillNoteGrid(root, notes, view);
    if (view === 'notes') this.mountNoteFilters(root);
    this.renderPointsGrid();
    this.followNoteDeepLink(root);
    this.wireCards(root);
    if (view === 'board' && this.board && this.board.board) this.wireBoardPage(root);
  },

  // One view's markup, and the notes its grid shows (null: no note grid).
  viewContent(view) {
    const d = this.data;
    const back = '<a class="home-back" href="home.html">← Home</a>';
    const all = (title, list, card, ghost) =>
      back + this.section(title, list.length, list.map((x) => card.call(this, x)).join(''), { ghost });
    switch (view) {
      case 'manuscripts': return { html: all('All manuscripts', d.manuscripts || [], this.manuscriptCard, 'manuscript'), notes: null };
      case 'scratchpads': return { html: all('All scratchpads', d.scratchpads || [], this.scratchpadCard, 'scratchpad'), notes: null };
      case 'boards': return { html: all('All boards', d.boards || [], this.boardCard, 'board'), notes: null };
      case 'notes': {
        const nt = d.notes || [];
        return { html: back + this.section('All notes', nt.length, '', { notes: true, ghost: 'note' }), notes: nt };
      }
      case 'board': return this.boardView();
      case 'daily': return this.dailyView();
      default: return this.landingView();
    }
  },

  // The landing: points, then the first few of each kind with "See all".
  // Its notes are LIVE ones only; completed ones live in All notes.
  landingView() {
    const ms = this.data.manuscripts || [];
    const sp = this.data.scratchpads || [];
    const bd = this.data.boards || [];
    const live = (this.data.notes || []).filter((n) => !n.completed_at);
    const first = (list, card) => list.slice(0, this.RECENT).map((x) => card.call(this, x)).join('');
    const more = (list, kind) => (list.length > this.RECENT ? { seeAll: kind } : {});
    const html = (this.points ? `<section class="home-section" id="points-section">
          <div id="points-grid"></div>
        </section>` : '')
      + this.section('Manuscripts', ms.length, first(ms, this.manuscriptCard), { ghost: 'manuscript', ...more(ms, 'manuscripts') })
      + this.section('Scratchpads', sp.length, first(sp, this.scratchpadCard), { ghost: 'scratchpad', ...more(sp, 'scratchpads') })
      + this.section('Boards', bd.length, first(bd, this.boardCard), { ghost: 'board', ...more(bd, 'boards') })
      + this.section('Notes', live.length, '', { notes: true, ghost: 'note', ...more(live, 'notes') });
    return { html, notes: live.slice(0, this.RECENT) };
  },

  // The daily-tasks page: "Daily tasks for August 8, 2026 — The Argument".
  dailyView() {
    const daily = this.daily || { notes: [] };
    const notes = daily.notes || [];
    const dateStr = daily.date
      ? new Date(daily.date + 'T00:00:00Z').toLocaleDateString('en-US',
          { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      : '';
    const title = 'Daily tasks' + (dateStr ? ` for ${dateStr}` : '')
      + (daily.manuscript_name ? ` — ${daily.manuscript_name}` : '');
    return { html: '<a class="home-back" href="home.html">← Home</a>' + this.section(title, notes.length, '', { notes: true }), notes };
  },

  // The cards' controls. A card is an anchor, so a control inside it stops
  // the card's own navigation. "See all" / "← Home" are plain hrefs — the
  // tabs link router turns them into view changes with history entries.
  wireCards(root) {
    const key = (el, act) => {
      el.addEventListener('click', act);
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') act(e); });
    };
    // A manuscript card's "daily tasks" link and its gear (settings modal).
    root.querySelectorAll('.ms-daily-link').forEach((el) => key(el, (e) => {
      e.preventDefault();
      e.stopPropagation();
      const href = 'home.html?view=daily&manuscript_id=' + el.dataset.daily;
      if (!(window.WriteSysTabs && window.WriteSysTabs.route(href))) window.location.href = href;
    }));
    root.querySelectorAll('.ms-gear').forEach((el) => key(el, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (window.WriteSysManuscriptModal) window.WriteSysManuscriptModal.openSettings(parseInt(el.dataset.settings, 10));
    }));
    // Ghost cards: a pad or a board is made at once, a manuscript through
    // the creation modal (the note "+" is bound where it mounts).
    root.querySelectorAll('.card-ghost').forEach((g) => {
      if (g.dataset.ghost === 'note') return;
      g.addEventListener('click', () => {
        if (g.dataset.ghost === 'scratchpad') this.createPad();
        else if (g.dataset.ghost === 'board') this.createBoard();
        else if (window.WriteSysManuscriptModal) window.WriteSysManuscriptModal.openCreate();
      });
    });
    root.querySelectorAll('.card-board').forEach((card) => {
      const id = parseInt(card.dataset.boardId, 10);
      const name = card.querySelector('.card-title').textContent;
      const open = () => { if (window.WriteSysTabs) window.WriteSysTabs.openBoard(id, name); };
      card.addEventListener('click', (e) => { if (!e.target.closest('.card-del')) open(); });
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      const del = card.querySelector('.card-del');
      if (del) del.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!window.confirm(`Delete board "${name}"?`)) return;
        try { await WriteSysHttp.del(`api/boards/${id}`); } catch (err) { alert('Could not delete the board.'); return; }
        if (window.WriteSysTabs) await window.WriteSysTabs.close('board', id);
        this.reload();
      });
    });
    root.querySelectorAll('.card-scratchpad').forEach((card) => {
      const id = parseInt(card.dataset.scratchpadId, 10);
      card.addEventListener('click', (e) => {
        if (e.target.closest('.card-del')) return;
        window.WriteSysScratchpadModal.open(id);
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') window.WriteSysScratchpadModal.open(id);
      });
      card.querySelector('.card-del').addEventListener('click', async (e) => {
        e.stopPropagation();
        const title = card.querySelector('.card-title').textContent;
        if (!window.confirm(`Delete scratchpad "${title}"? (Soft-deleted — recoverable from the database.)`)) return;
        try { await WriteSysHttp.del(`api/scratchpads/${id}`); } catch (_) { /* the card stays on reload */ }
        this.reload();
      });
    });
  },

  async createPad() {
    const now = new Date();
    let pad;
    try {
      pad = await WriteSysHttp.post('api/scratchpads', { title: `Untitled ${now.getMonth() + 1}/${now.getDate()}` });
    } catch (_) { return; }
    await this.reload();
    window.WriteSysScratchpadModal.open(pad.scratchpad_id);
  },
};
