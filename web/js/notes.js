const WriteSysNotes = {
  apiBaseUrl: 'api',
  currentSentenceId: null,
  currentSentenceText: '',
  notes: [],

  COLORS: window.WriteSysNoteWidget.COLORS, // the note's own list (note-model.mjs)

  DEFAULT_COLOR: 'yellow',

  // Auto-created notes commit only on interaction; until then, blurring
  // an empty textarea cancels the note ("never mind").
  neverMindState: {
    noteId: null,
    isCommitted: false
  },

  // Must match the matching CSS variables in book.css (see the "Gutter layout"
  // block there — these are the single source of truth for the symmetric
  // page-anchored gutters).
  SPACING: {
    PAGE_WIDTH: 576,
    ANNOTATION_WIDTH: 272,   // sticky-note content width (unchanged; notes keep their size)
    HORIZONTAL_GAP: 32,      // gap between the page edge and gutter content, BOTH sides
    GUTTER_BAND: 300,        // reserved band each side (outline / sticky) — the mirror width
  },

  // The desktop layout fits only when the centered page plus BOTH page-anchored
  // gutter bands (band + gap each side) fit the viewport. Below this the layout
  // switches to the mobile second-bar (see book.css @media). Keep this in sync
  // with the @media (max-width: …) there.
  //   2 × (GUTTER_BAND + HORIZONTAL_GAP) + PAGE_WIDTH = 2×332 + 576 = 1240
  DESKTOP_MIN_WIDTH: 1240,

  init() {
    document.addEventListener('click', (e) => {
      const noteMargin = document.getElementById('note-margin');
      const noteMarginInner = document.querySelector('.note-margin-inner');
      const appContainer = document.getElementById('app-container');
      const pagedPages = document.querySelector('.pagedjs_pages');

      // Grey-background clicks unselect the current sentence.
      const isGreyBackground =
        e.target === noteMargin ||
        e.target === noteMarginInner ||
        e.target === appContainer ||
        e.target === pagedPages ||
        e.target === document.body;

      if (isGreyBackground) {
        this.unselectSentence();
      }
    });

    this.initNoteMargin();

    // Click sentence-preview → scroll to the currently-selected sentence.
    const preview = document.getElementById('sentence-preview');
    if (preview) {
      preview.style.cursor = 'pointer';
      preview.addEventListener('click', () => this.scrollToCurrentSentence());
    }

    console.log('WriteSys Notes (Multi-Note) initialized');
  },

  scrollToCurrentSentence() {
    if (!this.currentSentenceId) return;
    const fragment = document.querySelector(`.sentence[data-sentence-id="${this.currentSentenceId}"]`);
    if (fragment) {
      fragment.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  },

  // Annotated sentences in DOM order — the ‹ i/n › nav space.
  annotatedOrdered() {
    const renderer = window.WriteSysRenderer;
    if (!renderer || !renderer.currentNotes) return [];
    const annotatedIds = new Set(
      renderer.currentNotes.map(a => a.sentence_id).filter(Boolean)
    );
    if (annotatedIds.size === 0) return [];
    const orderedIds = [];
    const seen = new Set();
    for (const el of document.querySelectorAll('.sentence[data-sentence-id]')) {
      const id = el.dataset.sentenceId;
      if (id && !seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
    return orderedIds.filter(id => annotatedIds.has(id));
  },

  gotoAnnotated(id) {
    const renderer = window.WriteSysRenderer;
    const fragments = document.querySelectorAll(`.sentence[data-sentence-id="${id}"]`);
    if (fragments.length === 0) return;
    document.querySelectorAll('.sentence.selected').forEach(s => s.classList.remove('selected'));
    fragments.forEach(f => f.classList.add('selected'));
    if (renderer) { renderer.currentSelectedSentenceId = id; if (renderer.rememberPosition) renderer.rememberPosition(id); }
    // sentenceMap has the full text; fragments[0] may only be a fragment.
    const fullText = (renderer && renderer.sentenceMap && renderer.sentenceMap[id])
      || fragments[0].textContent;
    this.showNotesForSentence(id, fullText);
    fragments[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  // The container with NO sentence selected (first load): just the nav in
  // its GO TO FIRST NOTE form, so the tour has an entry point.
  showIdleNoteNav() {
    if (this.currentSentenceId) return;
    const container = document.getElementById('sticky-notes-container');
    if (!container) return;
    if (!this.annotatedOrdered().length) { container.classList.remove('visible'); return; }
    container.innerHTML = '';
    this.renderNoteNav();
    container.classList.add('visible');
  },

  initNoteMargin() {
    const margin = document.getElementById('note-margin');
    if (!margin) return;

    // ONE source of truth for BOTH page-anchored gutters. The page is centered,
    // so the gutter each side is (winW − pageW)/2. Sticky notes sit
    // HORIZONTAL_GAP to the RIGHT of the page's right edge; the outline mirrors
    // that HORIZONTAL_GAP to the LEFT of the page's left edge — same gap, same
    // GUTTER_BAND width, mirror images. As the viewport widens, both stay glued
    // to the page and the extra space opens symmetrically at the far edges.
    // (On mobile the outline relocates to the second bar via CSS; this left
    // positioning is harmless there because #outline-margin.has-outline is
    // re-anchored by the @media rule.)
    const outline = document.getElementById('outline-margin');
    const stats = document.getElementById('stats-margin');
    const people = document.getElementById('people-margin');
    const chrome = document.getElementById('manuscript-chrome');
    const positionGutters = () => {
      const gutter = (window.innerWidth - this.SPACING.PAGE_WIDTH) / 2;
      // Right edge of the note band: gutter minus the gap and the band.
      margin.style.right = `${gutter - this.SPACING.HORIZONTAL_GAP - this.SPACING.ANNOTATION_WIDTH}px`;
      // Mirror on the left: the outline band's left edge. The manuscript-chrome
      // info header sits in the same band directly above the outline, so it
      // shares the exact same left — as does the stats pane, the outline's
      // tab-switched sibling in the same band.
      const leftBand = Math.max(0, gutter - this.SPACING.HORIZONTAL_GAP - this.SPACING.GUTTER_BAND);
      if (outline) outline.style.left = `${leftBand}px`;
      if (stats) stats.style.left = `${leftBand}px`;
      if (people) people.style.left = `${leftBand}px`;
      if (chrome) chrome.style.left = `${leftBand}px`;
      // Panes start where the chrome ACTUALLY ends — its height varies (name
      // wraps, push button loads async, tab row), so the old fixed top:142px
      // either overlapped the rule or left a random gap. Desktop only: the
      // mobile second-bar pins its own top in the @media block, and an
      // inline top would beat it.
      if (window.innerWidth >= this.DESKTOP_MIN_WIDTH && chrome) {
        const bottom = Math.ceil(chrome.getBoundingClientRect().bottom);
        for (const el of [outline, stats, people]) {
          if (!el) continue;
          el.style.top = `${bottom}px`;
          el.style.maxHeight = `calc(100vh - ${bottom + 20}px)`;
        }
      } else {
        for (const el of [outline, stats, people]) {
          if (!el) continue;
          el.style.top = '';
          el.style.maxHeight = '';
        }
      }
    };

    positionGutters();
    window.addEventListener('resize', positionGutters);
    // The chrome's height changes as async content lands (manuscript name,
    // push button) — re-anchor the panes whenever it does.
    if (window.ResizeObserver && chrome) {
      new ResizeObserver(positionGutters).observe(chrome);
    }
  },

  // Mark an auto-created note as committed so "never mind" won't delete it
  // on empty-blur. Pass null to commit whichever note is currently pending.
  commitPendingNote(noteId) {
    if (noteId == null) {
      if (this.neverMindState.noteId) {
        this.neverMindState.isCommitted = true;
      }
      return;
    }
    if (this.neverMindState.noteId === noteId) {
      this.neverMindState.isCommitted = true;
    }
  },

  // Mirror of a note insert into the renderer's authoritative
  // cache. Property edits (color/body/priority/flag) mutate the
  // note object in place, so they propagate without help; only
  // array-shape changes (push/filter) need this.
  _cacheAdd(note) {
    const r = window.WriteSysRenderer;
    if (r && Array.isArray(r.currentNotes)) r.currentNotes.push(note);
  },

  _cacheRemove(noteId) {
    const r = window.WriteSysRenderer;
    if (r && Array.isArray(r.currentNotes)) {
      r.currentNotes = r.currentNotes.filter(a => a.note_id !== noteId);
    }
  },

  // Reads from WriteSysRenderer.currentNotes (preloaded with the
  // manuscript) rather than fetching per click — clicks need to feel
  // instant. Local mutations (create/delete/complete/color/body/priority/
  // flag) keep currentNotes in sync, so the cache is the truth.
  showNotesForSentence(sentenceId, sentenceText) {
    this.commitPendingNote(null);

    this.currentSentenceId = sentenceId;
    this.currentSentenceText = sentenceText;

    const preview = document.getElementById('sentence-preview');
    if (preview) {
      const words = sentenceText.trim().split(/\s+/);
      let firstThreeWords = words.slice(0, 3).join(' ');
      firstThreeWords = firstThreeWords.replace(/\W+$/, '');
      preview.textContent = `${firstThreeWords}...`;
      preview.classList.add('visible');
    }

    const all = (window.WriteSysRenderer && window.WriteSysRenderer.currentNotes) || [];
    this.notes = all.filter(a => a.sentence_id === sentenceId);

    this.renderStickyNotes();
    // Don't auto-focus the first note. Sentence stays grey-selected
    // until the user explicitly clicks into a note's textarea — at
    // which point the focus listener tints the sentence in that
    // note's color. (The uncreated/empty note still gets focus when
    // there are no real notes; see renderStickyNotes.)
    if (this.notes.length === 0) {
      this.focusFirstNoteTextarea();
    }
  },

  // Drop cursor into the first note's textarea so the user can type immediately.
  focusFirstNoteTextarea() {
    const container = document.getElementById('sticky-notes-container');
    if (!container) return;
    const textarea = container.querySelector('.sticky-note .note-input');
    if (textarea) {
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    }
  },

  renderStickyNotes() {
    const container = document.getElementById('sticky-notes-container');
    if (!container) return;

    container.innerHTML = '';

    // The ‹ › flanking the preview: targets follow the selection.
    this.renderNoteNav();

    this.orderedNotes().forEach(note => {
      const noteElement = this.createStickyNoteElement(note);
      container.appendChild(noteElement);
    });

    // First note shows full grey UI; subsequent show gradient with a + sign.
    const isFirstNote = this.notes.length === 0;
    const addNewNote = this.createAddNewNoteElement(isFirstNote);
    container.appendChild(addNewNote);

    container.classList.add('visible');

    // scrollHeight is 0 on detached elements — re-run after DOM-attach so
    // pre-existing long notes open at full height instead of waiting for input.
    container.querySelectorAll('.note-input').forEach(t => this.autoResizeTextarea(t));

    // Mobile: the suggest-edit modal's floating note stack mirrors the margin.
    // Every mutation path (delete/complete/color/…) funnels through this
    // re-render, so refreshing the stack here keeps it in sync for free.
    this.refreshMobileNoteStack();
  },

  // ---- Mobile note stack (the margin is hidden ≤1239px) ----
  // The suggest-edit modal hosts the sentence's notes as floating cards
  // below it — the SAME shared widget + handler wiring as the margin
  // (createStickyNoteElement), just parented to a floating container.
  buildMobileNoteStack(sentenceId, sentenceText) {
    this.commitPendingNote(null);
    this.currentSentenceId = sentenceId;
    this.currentSentenceText = sentenceText || '';
    const all = (window.WriteSysRenderer && window.WriteSysRenderer.currentNotes) || [];
    this.notes = all.filter(a => a.sentence_id === sentenceId);
    const stack = document.createElement('div');
    stack.id = 'sgm-notes-stack';
    stack.className = 'sticky-note-grid'; // the shared multi-note layout
    this.populateMobileNoteStack(stack);
    return stack;
  },

  // The stack order, ONE rule for the margin and the mobile stack: position
  // order. (Hidden notes never reach this.notes — see noteHidden.)
  orderedNotes() {
    return [...this.notes];
  },

  populateMobileNoteStack(stack) {
    stack.innerHTML = '';
    this.orderedNotes().forEach(note => stack.appendChild(this.createStickyNoteElement(note)));
    // Same create affordance as the desktop margin: full grey UI when the
    // sentence has no notes yet, the gradient-fading + card otherwise —
    // mobile had no way to CREATE a note at all.
    stack.appendChild(this.createAddNewNoteElement(this.notes.length === 0));
    stack.querySelectorAll('.note-input').forEach(t => this.autoResizeTextarea(t));
  },

  refreshMobileNoteStack() {
    const stack = document.getElementById('sgm-notes-stack');
    if (!stack) return;
    this.populateMobileNoteStack(stack);
  },

  // ‹ › across annotated sentences, flanking the sentence preview in its
  // own quiet type (no counter). Nothing selected yet → the bare ‹ › pair
  // is the tour's entry point; next lands on the first note.
  // WRAPAROUND: prev from the first (or nothing selected) → the last; next
  // from the last → back to the first. Never disabled.
  renderNoteNav() {
    const row = document.getElementById('note-nav-row');
    if (!row) return;
    const prev = row.querySelector('.note-nav-prev');
    const next = row.querySelector('.note-nav-next');
    const list = this.annotatedOrdered();
    prev.hidden = next.hidden = !list.length;
    if (!list.length) return;
    const i = this.currentSentenceId ? list.indexOf(this.currentSentenceId) : -1;
    const prevTarget = i > 0 ? list[i - 1] : list[list.length - 1];
    const nextTarget = i < 0 ? list[0] : (list[i + 1] || list[0]);
    prev.title = 'Previous note';
    next.title = i < 0 ? 'First note' : 'Next note';
    prev.onclick = (e) => { e.stopPropagation(); this.gotoAnnotated(prevTarget); };
    next.onclick = (e) => { e.stopPropagation(); this.gotoAnnotated(nextTarget); };
  },

  // 052: a blank note shows its default text — derived from the sentence
  // AS ITS OWNER SEES IT. For YOUR notes the margin derives it live (a
  // suggested edit you just saved counts at once); someone else's keeps
  // the server's (their own suggestion is theirs to see).
  liveNoteDefault(sentenceId) {
    const ND = window.WriteSysNoteDefault;
    if (!ND) return null;
    const R = window.WriteSysRenderer;
    const S = window.WriteSysSuggestions;
    const committed = (R && R.sentenceMap && R.sentenceMap[sentenceId]) || '';
    const mine = S && S.bySentenceId ? S.bySentenceId[sentenceId] : undefined;
    const text = mine !== undefined && String(mine).trim() !== '' ? mine : committed;
    return ND.noteDefault(text) || null;
  },

  // The manuscript margin now renders notes through the SHARED note-widget
  // (web/notes/note-element.mjs) — the SAME component the scratchpad float and
  // landing cards use — so every note feature is delivered identically
  // everywhere. Margin-specific behavior (never-mind, focus tint, the cache +
  // rainbow-bar coupling) is wired via handlers/flags, not a forked component.
  createStickyNoteElement(note) {
    let saveTimeout;
    const W = window.WriteSysNoteWidget;
    // v3 multi-user (PERMISSIONS_PLAN §5): whose note is this, and what may
    // the viewer do to it? Owner → full control (minus points, which is the
    // pointer surface). Manager → chips/complete/tags live, TEXT locked,
    // no delete (hide is the non-destructive out). Otherwise read-only.
    const viewer = (window.currentSession && window.currentSession.username) || '';
    const isOwner = !viewer || note.user_id === viewer || !note.user_id;
    const mid = window.WriteSysActions ? window.WriteSysActions.currentManuscriptId() : 0;
    const canManage = isOwner || (window.WriteSysActions && window.WriteSysActions.has(mid, 'manage-others-notes'));
    const canPoint = window.WriteSysActions ? window.WriteSysActions.has(mid, 'award-points') : true;
    if (!isOwner) return this.createForeignNoteElement(note, !!canManage, canPoint);
    if (note.sentence_id) note.default_body = this.liveNoteDefault(note.sentence_id) || note.default_body || null;
    const noteEl = W.buildNoteElement(note, W.createNoteController(note, {
      ...this.marginNoteHooks(note),
      // Focus/blur tint the sentence in the note's color.
      onFocus: () => this.applyFocusHighlight(note.sentence_id, note.color),
      onBlur: () => this.clearFocusHighlight(note.sentence_id),
      // Never-mind: emptying a just-auto-created, uncommitted note deletes it.
      // Returning true tells the widget we handled this input (skip its save).
      onInput: (value) => {
        if (this.neverMindState.noteId === note.note_id &&
            !this.neverMindState.isCommitted &&
            value.trim().length === 0) {
          clearTimeout(saveTimeout);
          this.neverMindState.noteId = null;
          this.neverMindState.isCommitted = false;
          // deleteNote re-renders the panel; refocus the grey note AFTER that,
          // or the focus lands on a DOM node that's about to be replaced.
          this.deleteNote(note.note_id).then(() => {
            const fresh = document.querySelector('.sticky-note.uncreated-note.first-uncreated .note-input');
            if (fresh) fresh.focus();
          }, (err) => console.warn('emptied note not deleted:', err && err.message));
          return true;
        }
        return false;
      },
      // Any real interaction commits the note out of the never-mind window.
      onCommit: () => this.commitPendingNote(note.note_id),
      // A sentence note is trivially in its manuscript — the chip would be
      // noise. Flag it off here (the scratchpad float leaves it on).
      showManuscriptChip: false,
      onHidden: (hidden) => this.relayoutAfterHide(hidden, note.note_id),
    }), { showPoints: canPoint, allowHide: true });
    noteEl.dataset.annotationId = note.note_id;
    // A note on several sentences of this book: the trash takes it off THIS
    // one (removeOrDeleteNote decides against the live placements).
    if (this.placementRowsOf(note.note_id) > 1) {
      const trash = noteEl.querySelector('.note-trash');
      if (trash) trash.title = 'Remove from this sentence';
    }
    return noteEl;
  },

  // The eye's second click hid the note: it leaves MY book like a delete
  // does — the margin, the phone stack, the sentence's color bars and the
  // ‹ › tour. (Unhiding happens in Settings → Note actions; a reload
  // brings it back.)
  relayoutAfterHide(hidden, noteId) {
    if (hidden) {
      this.notes = this.notes.filter((a) => a.note_id !== noteId);
      this._cacheRemove(noteId);
    }
    this.renderStickyNotes();
    this.refreshMobileNoteStack();
    this.updateSentenceHighlights();
    const r = window.WriteSysRenderer;
    if (r && r.refreshRainbowBars) r.refreshRainbowBars();
  },

  // The margin's part of the one note controller (note-controller.mjs
  // createNoteController): the colour bars follow a saved recolour, which
  // also commits a just-made note out of its never-mind window; a re-render
  // keeps the writer's focus; the trash takes the note off THIS sentence
  // when it lives elsewhere too; a completed or deleted note leaves the
  // margin. The note object is the cache's own, so the controller's writes
  // to it are the cache's.
  marginNoteHooks(note) {
    const id = note.note_id;
    const sel = `.sticky-note[data-note-id="${id}"]`;
    return {
      el: () => document.querySelector(`#sticky-notes-container ${sel}`) || document.querySelector(sel),
      rerender: () => {
        const ta = document.querySelector(`#sticky-notes-container ${sel} .note-input`);
        const focused = !!ta && document.activeElement === ta;
        this.renderStickyNotes();
        const fresh = document.querySelector(`#sticky-notes-container ${sel} .note-input`);
        if (focused && fresh) { fresh.focus(); fresh.setSelectionRange(fresh.value.length, fresh.value.length); }
      },
      changed: (fields) => {
        if (!('color' in fields)) return;
        this.commitPendingNote(id);
        const r = window.WriteSysRenderer;
        if (r && r.refreshRainbowBars) r.refreshRainbowBars();
      },
      gone: () => this.noteLeft(id),
      remove: () => this.removeOrDeleteNote(note),
    };
  },

  // A note left this book (completed, deleted): out of the margin, the cache
  // and the sentence's colour bars. The reader stays where they were — no
  // jump to another noted sentence, even after the last note here (owner's
  // call, 2026-10-09).
  noteLeft(noteId) {
    this.notes = this.notes.filter((a) => a.note_id !== noteId);
    this._cacheRemove(noteId);
    this.renderStickyNotes();
    this.updateSentenceHighlights();
    const r = window.WriteSysRenderer;
    if (r && r.refreshRainbowBars) r.refreshRainbowBars();
  },

  // createForeignNoteElement renders SOMEONE ELSE's note: text locked, an
  // owner chip, the widget's eye (hide from MY view); chips/complete stay
  // live only for manage-others-notes holders.
  createForeignNoteElement(note, canManage, canPoint) {
    const W = window.WriteSysNoteWidget;
    // A manager's chips and completion are live (the same controller; no
    // trash — hiding is the non-destructive out); anyone else only hides.
    const handlers = canManage ? W.createNoteController(note, {
      ...this.marginNoteHooks(note),
      remove: null,
      showManuscriptChip: false,
      onHidden: (hidden) => this.relayoutAfterHide(hidden, note.note_id),
    }) : { showManuscriptChip: false, onHidden: (hidden) => this.relayoutAfterHide(hidden, note.note_id) };
    const noteEl = W.buildNoteElement(note, handlers, canManage
      ? { lockBody: true, showDelete: false, showPoints: canPoint, hideColorCircle: false, allowHide: true }
      : { readOnly: true, allowHide: true });
    noteEl.dataset.annotationId = note.note_id;
    noteEl.classList.add('note-foreign'); // diagonal-stripe "not yours" wash

    // Owner line — "admin hide" — margin-specific chrome.
    const ownerLine = document.createElement('span');
    ownerLine.className = 'note-owner-line';
    const chip = document.createElement('span');
    chip.className = 'note-owner-chip';
    chip.textContent = note.user_id;
    ownerLine.appendChild(chip);
    noteEl.appendChild(ownerLine);
    return noteEl;
  },

  // The grey create card is the SHARED uncreated note (note-uncreated.mjs
  // buildUncreatedNote, 2026-11-29) — the same component a board uses, with
  // the margin's own hooks: typing / a colour / a type creates the note on
  // the current sentence (handleAddNewNote), the ↗ chip places an existing
  // one. Typing arms never-mind (backspace to empty deletes the new note);
  // a colour or a type does not (owner's spec, 2026-10-18).
  createAddNewNoteElement(isFirstNote) {
    const W = window.WriteSysNoteWidget;
    const def = this.currentSentenceId && this.liveNoteDefault(this.currentSentenceId);
    return W.buildUncreatedNote({
      variant: isFirstNote ? 'first' : 'subsequent',
      placeholder: def || '',
      onCreate: async (text, dims, textarea) => {
        const typed = text && text.trim().length ? text : null;
        const color = dims.color || (dims.task_type ? (W.typeColor(dims.task_type) || this.DEFAULT_COLOR) : this.DEFAULT_COLOR);
        const made = await this.handleAddNewNote(color, typed, textarea,
          dims.task_type ? { task_type: dims.task_type, priority: dims.priority, impact: dims.impact } : null);
        if (made && made.note_id && !dims.task_type && !dims.color) {
          this.neverMindState.noteId = made.note_id;
          this.neverMindState.isCommitted = false;
        }
        return made;
      },
      onTagsList: (list, noteEl) => this.addUncreatedAttachChip(noteEl),
    });
  },

  // The grey card's ↗ chip (NOTE_UI_PLAN.md phase 3), right-aligned after
  // "n/a" and "+ tag": place an EXISTING note — from a pad, from elsewhere
  // in the book — on this sentence. Notes already on the sentence are left
  // out of the picker.
  addUncreatedAttachChip(noteEl) {
    const list = noteEl.querySelector('.tags-list');
    if (!list || !window.WriteSysNotePicker || !window.WriteSysIcons) return;
    const chip = document.createElement('div');
    chip.className = 'tag-chip dim-chip attach-chip';
    chip.title = 'Existing note…';
    chip.innerHTML = window.WriteSysIcons.goto(11);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      const sid = this.currentSentenceId;
      if (!sid) return;
      const all = (window.WriteSysRenderer && window.WriteSysRenderer.currentNotes) || [];
      const exclude = new Set(all.filter((n) => n.sentence_id === sid).map((n) => n.note_id));
      window.WriteSysNotePicker.open(chip, { exclude, onPick: (n) => this.attachExistingNote(n.note_id, sid) });
    });
    list.appendChild(chip);
  },

  // Place an existing note on `sentenceId` and show it in the margin.
  async attachExistingNote(noteId, sentenceId) {
    try {
      await window.WriteSysNoteAPI.attachSentence(noteId, sentenceId);
      const data = await WriteSysHttp.get(`${this.apiBaseUrl}/notes/sentence/${encodeURIComponent(sentenceId)}`);
      const row = (data.notes || []).find((n) => n.note_id === noteId);
      if (!row) return;
      row.sentence_id = sentenceId;
      this._cacheAdd(row);
      if (this.currentSentenceId === sentenceId) {
        this.notes.push(row);
        this.renderStickyNotes();
        this.updateSentenceHighlights();
      }
      if (window.WriteSysRenderer && window.WriteSysRenderer.refreshRainbowBars) {
        await window.WriteSysRenderer.refreshRainbowBars();
      }
    } catch (error) {
      console.error('Failed to place note:', error);
      alert('Failed to place note');
    }
  },

  // How many margin rows (sentence placements in this book) a note has.
  placementRowsOf(noteId) {
    const all = (window.WriteSysRenderer && window.WriteSysRenderer.currentNotes) || [];
    return all.filter((n) => n.note_id === noteId).length;
  },

  // The trash on a note that lives in more than one place (NOTE_UI_PLAN.md
  // phase 3): REMOVE it from this sentence — it stays everywhere else. On
  // its last placement the trash deletes, as always. Unknown placements
  // never mean "last one": a failed lookup rejects (the controller shows
  // the note not saved) and nothing is removed.
  async removeOrDeleteNote(note) {
    const p = await window.WriteSysNoteAPI.placements(note.note_id);
    const total = (p.sentences || []).length + (p.scratchpads || []).filter((s) => s.live).length;
    if (total <= 1 || !note.sentence_id) return this.deleteNote(note.note_id);
    await window.WriteSysNoteAPI.detachSentence(note.note_id, note.sentence_id);
    this.notes = this.notes.filter((a) => !(a.note_id === note.note_id && a.sentence_id === note.sentence_id));
    const r = window.WriteSysRenderer;
    if (r && Array.isArray(r.currentNotes)) {
      r.currentNotes = r.currentNotes.filter((a) => !(a.note_id === note.note_id && a.sentence_id === note.sentence_id));
    }
    this.renderStickyNotes();
    this.updateSentenceHighlights();
    if (r && r.refreshRainbowBars) await r.refreshRainbowBars();
  },

  autoResizeTextarea(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = textarea.scrollHeight + 'px';
  },

  async handleAddNewNote(color, initialNote = null, sourceTextarea = null, dims = null) {
    // Capture NOW: the user can click another sentence during the POST
    // round-trip below, repointing this.currentSentenceId — which used to
    // attach the local note object to the wrong sentence.
    const sentenceId = this.currentSentenceId;
    if (!sentenceId) return;

    try {
      const apiResponse = await WriteSysHttp.post(`${this.apiBaseUrl}/notes`, {
        sentence_id: sentenceId,
        color: color,
        body: initialNote,
        priority: (dims && dims.priority) || 'none',
        task_type: (dims && dims.task_type) || '',
        impact: (dims && dims.impact) || 'n/a',
        flagged: false
      });

      // Recover any characters typed during the POST round-trip — they
      // landed in the about-to-be-destroyed uncreated textarea.
      let liveText = initialNote;
      if (sourceTextarea && typeof sourceTextarea.value === 'string') {
        liveText = sourceTextarea.value;
      }

      const newNote = {
        note_id: apiResponse.note_id,
        sentence_id: sentenceId,
        color: color,
        // What the server has; text typed during the round trip is saved by
        // the note itself (below), so a failure there is shown and retried.
        body: initialNote,
        priority: (dims && dims.priority) || 'none',
        task_type: (dims && dims.task_type) || '',
        impact: (dims && dims.impact) || 'n/a',
        manuscript_id: apiResponse.manuscript_id || (window.WriteSysRenderer && window.WriteSysRenderer.manuscriptId) || null,
        flagged: false,
        tags: []
      };

      this._cacheAdd(newNote);

      // Only touch the side-panel when the user is still on the sentence
      // this note belongs to. If they clicked another sentence mid-flight,
      // this.notes already holds THAT sentence's notes — pushing here
      // (or re-rendering / stealing focus) would show the new note under
      // the wrong sentence. The cache add above is enough: re-selecting
      // the original sentence re-filters from the cache and shows it.
      if (this.currentSentenceId === sentenceId) {
        this.notes.push(newNote);
        this.renderStickyNotes();

        // Move in-flight text into the new real-note textarea and persist any
        // characters typed past what we already POSTed.
        const newTextarea = document.querySelector(
          `.sticky-note[data-annotation-id="${apiResponse.note_id}"] .note-input`
        );
        if (newTextarea) {
          newTextarea.value = liveText || '';
          this.autoResizeTextarea(newTextarea);
          newTextarea.focus();
          const end = newTextarea.value.length;
          newTextarea.setSelectionRange(end, end);
          if (sourceTextarea && (liveText || '') !== (initialNote || '')) {
            newTextarea.dispatchEvent(new Event('ms:save-now'));
          }
        }
      }

      this.updateSentenceHighlights();

      if (window.WriteSysRenderer && window.WriteSysRenderer.refreshRainbowBars) {
        await window.WriteSysRenderer.refreshRainbowBars();
      }

      return newNote;

    } catch (error) {
      console.error('Failed to create note:', error);
      alert('Failed to create note');
      return null;
    }
  },

  // No-op now. Sentence backgrounds are driven by note focus
  // (applyFocusHighlight / clearFocusHighlight) rather than note
  // list shape; existing callers from tag/priority/flag flows keep
  // calling this so they can be left in place during partial refactors.
  updateSentenceHighlights() {},

  applyFocusHighlight(sentenceId, color) {
    if (!sentenceId || !color) return;
    document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
      this.COLORS.forEach(c => fragment.classList.remove(`highlight-${c}`));
      fragment.classList.add(`highlight-${color}`);
    });
  },

  clearFocusHighlight(sentenceId) {
    if (!sentenceId) return;
    document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
      this.COLORS.forEach(c => fragment.classList.remove(`highlight-${c}`));
    });
  },

  // Deletes the note; rejects if the server refuses (callers show it).
  async deleteNote(noteId) {
    await window.WriteSysNoteAPI.remove(noteId);
    this.noteLeft(noteId);
  },

  unselectSentence() {
    const preview = document.getElementById('sentence-preview');
    if (preview) {
      preview.classList.remove('visible');
    }

    const container = document.getElementById('sticky-notes-container');
    if (container) {
      container.classList.remove('visible');
    }

    document.querySelectorAll('.sentence.selected').forEach(s => s.classList.remove('selected'));

    if (window.WriteSysRenderer) {
      window.WriteSysRenderer.currentSelectedSentenceId = null;
    }

    this.currentSentenceId = null;
    this.currentSentenceText = '';
    this.notes = [];
  },
};

// Attached BEFORE init() so other modules can reach it during init.
window.WriteSysNotes = WriteSysNotes;

if (document.readyState !== 'complete') {
  document.addEventListener('DOMContentLoaded', () => WriteSysNotes.init());
} else {
  WriteSysNotes.init();
}
