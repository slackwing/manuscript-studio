// The landing's cards — manuscript, pad, board, ghost — and a section around them. Strings, escaped here.
// Methods of window.WriteSysHome (home.mjs assembles them; `this` is that object).
export const cards = {
  esc(t) {
    return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  },

  when(iso) {
    // Under 24h → clock time; under ~10 months → "Jul 25"; older → +year.
    if (!iso) return '';
    const d = new Date(iso);
    const days = (Date.now() - d.getTime()) / 86400000;
    if (days < 1) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    if (days < 300) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  },

  manuscriptCard(m) {
    // The same ⚙ / daily-tasks buttons as the book chrome (icons + .mc-btn).
    const icons = window.WriteSysIcons;
    const updated = m.processed_at ? `updated ${this.when(m.processed_at)}` : 'not synced yet';
    const created = m.created_at ? `created ${this.when(m.created_at)}` : '';
    const words = m.word_count ? `${m.word_count.toLocaleString('en-US')} words` : '';
    return `<a class="card card-manuscript" href="./?manuscript_id=${m.manuscript_id}">
      <span class="card-kindbar"></span>
      <p class="card-title">${this.esc(m.display_name || m.name)}</p>
      <p class="card-sketch">${words}</p>
      <p class="ms-daily-row"><span class="mc-btn mc-settings ms-gear" data-settings="${m.manuscript_id}" title="Manuscript settings" role="button" tabindex="0">${icons.gear(13)}</span>
        <span class="mc-btn mc-daily ms-daily-link" data-daily="${m.manuscript_id}" title="Daily tasks" role="button" tabindex="0">${icons.dailyTasks(13)}</span></p>
      <p class="card-meta"><span>${this.esc(updated)}</span>${created ? `<span>${this.esc(created)}</span>` : ''}</p>
    </a>`;
  },

  // Ghost card (MANUSCRIPT_LIFECYCLE_PLAN §1): the creation affordance that
  // sits after the last card — faint outline, centered +, label on hover.
  // Both grids use the same component; only kind/label differ.
  ghostCard(kind) {
    const label = { manuscript: 'New manuscript', board: 'New board' }[kind] || 'New scratchpad';
    return `<button type="button" class="card card-ghost" data-ghost="${kind}" title="${label}">
      <span class="ghost-plus">+</span>
    </button>`;
  },

  scratchpadCard(s) {
    const badge = s.block_count
      ? `<span class="card-badge" title="${s.canonized_count} of ${s.block_count} sketches have been placed into a book (their text now lives in the manuscript)">⧉ ${s.canonized_count}/${s.block_count}</span>` : '';
    return `<div class="card card-scratchpad" data-scratchpad-id="${s.scratchpad_id}" tabindex="0" role="button">
      <span class="card-kindbar"></span>
      <button type="button" class="card-del" title="Delete scratchpad">${window.WriteSysIcons.trash(13)}</button>
      <p class="card-title">${this.esc(s.title)}</p>
      <p class="card-sketch">${this.esc(s.sketch || '')}</p>
      <p class="card-meta"><span>updated ${this.esc(this.when(s.updated_at))}</span>${badge}</p>
    </div>`;
  },

  // A board card (BOARDS_PLAN.md): the title the user set on the board
  // page (defaults to "Untitled M/D", like a pad) and how many notes it
  // shows now — no rule chips (2026-11-25). Clicking opens the board's tab.
  boardCard(b) {
    // A SYSTEM board (061 — a plug-in's, e.g. Mantras) has no delete: it
    // goes with its feature (settings → Plug-ins).
    return `<div class="card card-board${b.system ? ' card-system' : ''}" data-board-id="${b.board_id}" tabindex="0" role="button">
      <span class="card-kindbar"></span>
      ${b.system ? '' : `<button type="button" class="card-del" title="Delete board">${window.WriteSysIcons.trash(13)}</button>`}
      <p class="card-title">${this.esc(b.name)}</p>
      <p class="card-meta"><span>${b.note_count} ${b.note_count === 1 ? 'note' : 'notes'}</span></p>
    </div>`;
  },

  // opts.ghost ('manuscript'|'scratchpad') appends the ghost creation card
  // after the last real card — this replaced the old header "+" button.
  section(title, count, cardsHTML, opts = {}) {
    const ghost = opts.ghost ? this.ghostCard(opts.ghost) : '';
    return `<section class="home-section">
      <div class="home-section-head">
        <h2>${this.esc(title)}</h2><span class="home-count">${count}</span>
        ${opts.seeAll ? `<a class="home-seeall" href="home.html?view=${opts.seeAll}" data-view="${opts.seeAll}">See all →</a>` : ''}
      </div>
      ${opts.notes
        ? `<div class="card-grid" data-note-grid${opts.ghost === 'note' ? ' data-note-ghost="1"' : ''}></div>`
        : ((cardsHTML || ghost) ? `<div class="card-grid">${cardsHTML}${ghost}</div>` : '<div class="home-empty">Nothing here yet.</div>')}
    </section>`;
  },
};
