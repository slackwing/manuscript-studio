/**
 * The note modal (2026-11-25): a note card on the landing, the daily board
 * or a board no longer "opens in context" — with placements (NOTE_PLACEMENTS
 * _PLAN.md) a note has no single source. Instead the page greys out and the
 * FULL note (the shared widget — at the widget's own fixed width, growing
 * vertically — editable, saving through the note API) sits centred, with a
 * tiling of one card per placement under it — the landing's own square
 * .card of the manuscript kind per sentence it sits on, of the scratchpad
 * kind per pad — arranged in a forming square (cols = ⌈√n⌉: 4 → 2×2,
 * 5 → 3 + 2). Components are used AS THEY ARE (AGENTS.md N15); this file
 * adds only the column count. Hovering a manuscript
 * card shows the sentence as the book sets it (scratch-render: the real
 * pipeline in a shadow root), as if snipped from the page; clicking goes
 * there. Escape / the backdrop close it.
 *
 *   WriteSysNoteModal.open(noteId, { focus })   WriteSysNoteModal.close()
 *   → dispatches 'note-modal-closed' ({ noteId }) on document after a close.
 */
(function () {
  let overlay = null;
  let hint = null;
  let current = null;

  const api = () => window.WriteSysNoteAPI;
  // Where this document's page-covering overlays live: the pane (an iframe's
  // body, or the shell's Home overlay layer — tabs.js paneRoot). Positions
  // inside it are relative to it, not the window (hostBox).
  const paneHost = () => (window.WriteSysTabs && window.WriteSysTabs.paneRoot) ? window.WriteSysTabs.paneRoot() : document.body;
  const hostBox = () => {
    const h = overlay && overlay.parentElement;
    if (!h || h === document.body) return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const r = h.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };
  const csrf = () => (localStorage.getItem('csrf_token') || sessionStorage.getItem('csrf_token')) || '';

  function close() {
    if (!overlay) return;
    killHint();
    overlay.remove();
    overlay = null;
    document.removeEventListener('keydown', onKey, true);
    const id = current;
    current = null;
    document.dispatchEvent(new CustomEvent('note-modal-closed', { detail: { noteId: id } }));
  }
  function onKey(e) {
    if (e.key === 'Escape' && !document.querySelector('.note-linkpop')) { e.preventDefault(); close(); }
  }

  // The widget's handlers: every change goes to the API; delete / complete
  // close the modal (the page behind re-renders on 'note-modal-closed').
  function handlers(note, hostEl) {
    const A = api();
    return {
      onSaveText: (text) => { note.body = text.trim() || null; A.update(note.note_id, { body: text.trim() }).catch(() => {}); },
      onColor: (color) => {
        note.color = color;
        A.update(note.note_id, { color }).catch(() => {});
        rerender(note, hostEl);
      },
      onDims: (patch) => { Object.assign(note, patch); A.update(note.note_id, patch).catch(() => {}); window.WriteSysNoteWidget.updateDims(hostEl.firstElementChild, note); },
      onDelete: () => { A.remove(note.note_id).catch(() => {}); close(); },
      onComplete: () => { A.complete(note.note_id).catch(() => {}); close(); },
      onScorePoints: (points) => { A.scorePoints(note.note_id, points).catch(() => {}); },
      onAddTag: async (name) => { try { const r = await A.addTag(note.note_id, name); note.tags = (r && r.tags) || note.tags; } catch (e) { /* chips re-render from note */ } },
      onRemoveTag: async (tagId) => { try { await A.removeTag(note.note_id, tagId); note.tags = (note.tags || []).filter((t) => t.tag_id !== tagId); } catch (e) { /* ditto */ } },
      onLinkManuscript: async (mid) => { try { const r = await A.linkManuscript(note.note_id, mid); note.manuscript_id = r.manuscript_id || null; note.manuscript_name = r.manuscript_name || ''; } catch (e) { /* unchanged */ } },
      onUnlinkManuscript: async () => { try { await A.linkManuscript(note.note_id, 0); note.manuscript_id = null; note.manuscript_name = ''; } catch (e) { /* unchanged */ } },
      onPinned: () => {},
    };
  }

  function rerender(note, hostEl) {
    const W = window.WriteSysNoteWidget;
    const focused = document.activeElement && hostEl.contains(document.activeElement);
    hostEl.innerHTML = '';
    hostEl.appendChild(W.buildNoteElement(note, handlers(note, hostEl), { showDelete: true, showComplete: true }));
    const ta = hostEl.querySelector('.note-input');
    if (ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; if (focused) ta.focus(); }
  }

  const cols = (n) => window.WriteSysNoteWidget.squareCols(n); // the shared forming-square tiling

  // ---- the hover hint: the sentence as the book sets it ----
  function killHint() { if (hint) { hint.remove(); hint = null; } }
  function showHint(card, text) {
    killHint();
    if (!window.WriteSysScratchRender || !text) return;
    hint = document.createElement('div');
    hint.className = 'nm-hint';
    const page = document.createElement('div');
    page.className = 'nm-hint-page';
    hint.appendChild(page);
    overlay.appendChild(hint);
    window.WriteSysScratchRender.renderText(page, text);
    // Below the card when it fits, else above; clamped to the PANE (the
    // overlay's host box — window coordinates shifted to it).
    const r = card.getBoundingClientRect();
    const b = hostBox();
    const W = Math.min(440, b.width - 24);
    hint.style.width = W + 'px';
    const h = hint.offsetHeight || 120;
    const top = r.bottom + 8 + h <= b.top + b.height - 8 ? r.bottom + 8 : Math.max(b.top + 8, r.top - 8 - h);
    hint.style.top = (top - b.top) + 'px';
    hint.style.left = (Math.max(b.left + 12, Math.min(r.left + r.width / 2 - W / 2, b.left + b.width - W - 12)) - b.left) + 'px';
  }

  function placementCards(noteId, p) {
    const grid = document.createElement('div');
    grid.className = 'card-grid nm-cards';
    const items = [];
    (p.sentences || []).forEach((s) => items.push({ kind: 'manuscript', s }));
    (p.scratchpads || []).forEach((sp) => items.push({ kind: 'pad', sp }));
    if (!items.length) { grid.hidden = true; return grid; }
    grid.style.setProperty('--nm-cols', String(cols(items.length)));
    items.forEach((it) => {
      const card = document.createElement('div');
      // The landing's own card kinds — same frame, kind bar and title font.
      card.className = 'card nm-card nm-card-' + it.kind + (it.kind === 'manuscript' ? ' card-manuscript' : ' card-scratchpad');
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      const bar = document.createElement('span');
      bar.className = 'card-kindbar';
      card.appendChild(bar);
      const title = document.createElement('p');
      title.className = 'card-title';
      if (it.kind === 'manuscript') {
        title.textContent = it.s.manuscript_name || 'Manuscript';
        card.dataset.sentenceId = it.s.sentence_id;
        card.dataset.manuscriptId = it.s.manuscript_id;
        card.appendChild(title);
        if (!it.s.current) {
          const sub = document.createElement('p');
          sub.className = 'card-meta nm-card-sub';
          sub.textContent = 'earlier version';
          card.appendChild(sub);
        }
        card.addEventListener('mouseenter', () => showHint(card, it.s.text));
        card.addEventListener('mouseleave', killHint);
        card.addEventListener('focus', () => showHint(card, it.s.text));
        card.addEventListener('blur', killHint);
        const go = () => {
          const href = `./?manuscript_id=${it.s.manuscript_id}#note-sentence=${encodeURIComponent(it.s.sentence_id)}`;
          close();
          if (!(window.WriteSysTabs && window.WriteSysTabs.route(href))) window.location.href = href;
        };
        card.addEventListener('click', go);
        card.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      } else {
        title.textContent = it.sp.title || 'Scratchpad';
        card.dataset.scratchpadId = it.sp.scratchpad_id;
        card.appendChild(title);
        if (it.sp.sketch) {
          const sub = document.createElement('p');
          sub.className = 'card-meta nm-card-sub';
          sub.textContent = 'sketch';
          card.appendChild(sub);
        }
        const go = () => {
          close();
          if (window.WriteSysScratchpadModal) window.WriteSysScratchpadModal.open(it.sp.scratchpad_id, { noteId });
        };
        card.addEventListener('click', go);
        card.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      }
      grid.appendChild(card);
    });
    return grid;
  }

  async function open(noteId, opts = {}) {
    close();
    const A = api();
    const W = window.WriteSysNoteWidget;
    if (!A || !W) return;
    let note, placements;
    try {
      [note, placements] = await Promise.all([A.get(noteId), A.placements(noteId)]);
    } catch (e) { return; }
    if (!note) return;
    note.note_id = note.note_id || noteId;
    current = noteId;
    overlay = document.createElement('div');
    overlay.className = 'nm-overlay';
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    const box = document.createElement('div');
    box.className = 'nm-box';
    // The host is the widget's own slot (.sticky-note-grid: note-widget.css
    // gives a note in it the standard fixed width) — no width set here.
    const noteHost = document.createElement('div');
    noteHost.className = 'nm-note sticky-note-grid';
    box.appendChild(noteHost);
    box.appendChild(placementCards(noteId, placements || {}));
    overlay.appendChild(box);
    paneHost().appendChild(overlay); // the pane, never the screen (tabs.js paneRoot)
    rerender(note, noteHost);
    document.addEventListener('keydown', onKey, true);
    if (opts.focus !== false) {
      const ta = noteHost.querySelector('.note-input');
      if (ta) { ta.focus(); try { const n = ta.value.length; ta.setSelectionRange(n, n); } catch (e) { /* not a text control */ } }
    }
  }

  window.WriteSysNoteModal = { open, close, _cols: cols };
})();
