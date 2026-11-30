// Inter-sentence separator: a real space WRAPPED IN A SPAN. Paged.js
// strips bare whitespace-only text nodes between sentence spans while
// paginating, so a naked ' ' join meant pages were MEASURED without their
// spaces; re-inserting them afterwards re-wrapped lines and pushed the
// tail of page-split paragraphs into the multicol phantom column — words
// invisibly parked beyond the page edge (the 2026-08 "missing words at a
// page boundary" bug). An element survives pagination, so what Paged.js
// measures is what the reader gets.
const SENT_SEP = '<span class="sent-sp"> </span>';

// The command diamond: an SVG lozenge (taller than wide), not the ◆ glyph —
// font metrics for U+25C6 differ per platform (Firefox/DejaVu drew it sunk
// to the baseline), an inline SVG centers identically everywhere. Color
// comes from CSS currentColor.
// markerWeightAttr: a marker's {weak} / {strong} argument scales its
// attention value (attention.js TUNING.WEAK_SCALE / STRONG_SCALE — 70% /
// 130%, 2026-09-11). It rides the DOM as data-weight on the same span
// that carries data-slug, so the harvest reads both together. Any other
// argument is just a tag and gets no weight.
const markerWeightAttr = (args) => {
  const w = (args || []).map((a) => String(a).trim().toLowerCase())
    .find((a) => a === 'weak' || a === 'strong');
  return w ? ` data-weight="${w}"` : '';
};

const CMD_DIAMOND_SVG = '<svg width="9" height="13" viewBox="0 0 9 13" aria-hidden="true">'
  + '<path fill="currentColor" d="M4.5 0 9 6.5 4.5 13 0 6.5z"/></svg>';

const WriteSysRenderer = {
  apiBaseUrl: 'api',
  currentSentences: [],
  currentNotes: [],
  currentMigrationID: null,
  currentCommitHash: null,
  currentSegmenter: null,
  sentenceMap: {}, // sentence id → full text (sentences may be split across pages)
  currentSelectedSentenceId: null,

  async init() {
    // Other pages (home) load this file purely for renderSentencesToHTML —
    // only the book page (which has the manuscript container) boots the app.
    if (!document.getElementById('manuscript-content')) return;

    console.log('WriteSys Renderer initialized');

    // Bind once at init, not per-render — saves trigger re-renders.
    window.addEventListener('resize', () => {
      this.applyResponsiveScaling();
      this.fitChromeTitle();
    });

    const urlParams = new URLSearchParams(window.location.search);
    const idStr = urlParams.get('manuscript_id');
    this.manuscriptId = idStr ? parseInt(idStr, 10) : null;

    if (window.WriteSysOutline) window.WriteSysOutline.init();
    // Marker shapes + the session's action list before first render — a
    // mapped slug must never flash the default diamond, and the marker/
    // glyph gates read actions synchronously. Bounded wait (4s), then
    // render regardless: no session = no glyphs, the safe default.
    if (window.WriteSysMarkerSymbols) await window.WriteSysMarkerSymbols.load();
    for (let i = 0; i < 40 && !window.currentSession; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }

    // Delegated click for inline references: scroll to the target sentence.
    // Attached once; survives re-renders since it's on document.
    document.addEventListener('click', (e) => {
      const ref = e.target.closest && e.target.closest('.inline-ref[data-ref-target]');
      if (ref) {
        e.preventDefault();
        this.scrollToSentence(ref.dataset.refTarget);
      }
    });

    if (!this.manuscriptId) {
      // The book page without a manuscript is nothing — the landing page is
      // where you pick one (HOME_PLAN.md).
      window.location.replace('home.html');
      return;
    }

    // After an in-place re-login (session-guard), any fetch this page made
    // while the session was dead came back 401 — the book would otherwise
    // sit on whatever it had (often nothing) until a manual refresh.
    document.addEventListener('ms:session-restored', () => this.refreshAfterRelogin());

    await this.loadLatestMigration();
  },

  // Re-fetch the book's data after the session comes back. Two cases:
  //
  //   * NOTHING LOADED — the expiry predated init, so every boot fetch
  //     401'd and the page is empty. Run the normal load from the top;
  //     there is no unsaved work to protect because nothing ever rendered.
  //   * ALREADY LOADED — the session died mid-session (e.g. edited on
  //     another device, came back here). Re-fetch suggestions and re-render
  //     in place, the same idiom every mutation uses (push.js et al), so
  //     another device's new suggestions appear without a reload.
  //
  // Never a window.location.reload(): an open suggestion editor would lose
  // its unsaved text, which is the whole reason the guard re-logs in place.
  // With an editor open this defers entirely to the modal's close path (see
  // below). A newer MIGRATION is left to the poll's Reload banner — swapping
  // the migration under an open book is exactly what that banner exists to
  // ask about.
  async refreshAfterRelogin() {
    if (!this.manuscriptId) return;
    if (this._reloginRefresh) return; // coalesce: one refresh per restore
    this._reloginRefresh = true;
    try {
      if (!this.currentMigrationID) {
        await this.loadLatestMigration();
        return;
      }
      // Editor open → leave the book alone and DEFER. A re-render tears down
      // the modal's anchor mid-edit, and even a bare row refetch races the
      // editor's own restore-flush (edit-pane's autosaver listens for this
      // same event and fires AFTER us, being registered at open time) — we'd
      // cache the pre-edit text over the user's live words. The editor
      // autosaves, so its own text is safe. The modal's close path re-renders
      // from LOCAL rows only (and short-circuits when your text is
      // unchanged), so it would never pull the other device's work in on its
      // own — hence the flag, which close() honours.
      if (document.getElementById('suggestion-modal-overlay')) {
        this._refreshWhenEditorCloses = true;
        return;
      }
      // The full payload, not just suggestions: notes written on the other
      // device live in the same response and are otherwise stale too.
      await this.loadManuscriptByMigration(this.currentMigrationID);
    } catch (e) {
      console.warn('post-relogin refresh failed:', e.message || e);
    } finally {
      this._reloginRefresh = false;
    }
  },

  async loadLatestMigration() {
    try {
      this.showStatus('Loading latest migration...');

      const migration = await fetchJSON(`${this.apiBaseUrl}/migrations/latest?manuscript_id=${this.manuscriptId}`, {}, true);
      this.currentMigrationID = migration.migration_id;
      this.currentMigration = migration; // kept for consumers needing commit metadata
      this.currentCommitHash = migration.commit_hash;
      this.currentSegmenter = migration.segmenter;

      const shortHash = migration.commit_hash.substring(0, 7);
      // The session bootstrap is async — retry until it lands so the strip
      // never shows an empty name.
      const setName = (tries) => {
        const list = (window.currentSession && window.currentSession.accessible_manuscripts) || [];
        const mine = list.find(m => m.manuscript_id === this.manuscriptId);
        const nameEl = document.getElementById('mc-name');
        if (mine && nameEl) {
          nameEl.textContent = mine.display_name || mine.name;
          this.fitChromeTitle();
          return;
        }
        if (tries < 20) setTimeout(() => setName(tries + 1), 250);
      };
      setName(0);

      // Stamp per-user recency for the landing page (fire-and-forget).
      fetch(`${this.apiBaseUrl}/manuscripts/${this.manuscriptId}/opened`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': getCSRFToken() || '' },
      }).catch(() => {});
      this.renderInfoLine(migration);

      console.log(`Loading migration ${migration.migration_id}: ${shortHash} with segmenter ${migration.segmenter}`);

      await this.loadManuscriptByMigration(migration.migration_id);
      this.startMigrationPoll();

    } catch (error) {
      console.error('Failed to load latest migration:', error);
      this.showStatus(`Error: ${error.message}`, 'error');
      this.renderInfoLine(null);
    }
  },

  // Chrome-strip info line: "Updated <ts> · <shorthash>" — formatted in
  // the browser's timezone so the abbreviation (EDT/EST/etc.) reflects
  // where the reader is, not the VM. (Word count moved to Statistics.)
  renderInfoLine(migration) {
    const el = document.getElementById('mc-info');
    if (!el) return;
    if (!migration) {
      el.textContent = '';
      return;
    }
    const processedAt = new Date(migration.processed_at);
    const monthDay = processedAt.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
    const time = processedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    const parts = processedAt.toLocaleTimeString(undefined, { timeZoneName: 'short' }).split(' ');
    const tz = parts[parts.length - 1] || '';
    el.textContent = '';
    const updated = document.createElement('span');
    updated.className = 'mc-updated';
    updated.textContent = `Updated ${monthDay}, ${time}${tz ? ' ' + tz : ''}`;
    el.appendChild(updated);
    const hash = (migration.commit_hash || '').substring(0, 7);
    if (hash) {
      // Separate spans so mobile can drop the dot and stack the hash on its
      // own line (the one-liner clipped in the narrow chrome cell).
      const sep = document.createElement('span');
      sep.className = 'mc-info-sep';
      sep.textContent = ' · ';
      const commit = document.createElement('span');
      commit.className = 'mc-commit';
      commit.textContent = hash;
      el.appendChild(sep);
      el.appendChild(commit);
    }
  },

  // Mobile: scale the display name to fill ~90% of the chrome cell on one
  // line — long titles used to clip at the fixed cell width. Desktop clears
  // the overrides. Re-run on resize (bound in init).
  fitChromeTitle() {
    const nameEl = document.getElementById('mc-name');
    if (!nameEl || !nameEl.textContent) return;
    if (!window.matchMedia('(max-width: 1239px)').matches) {
      nameEl.style.fontSize = '';
      nameEl.style.whiteSpace = '';
      nameEl.style.display = '';
      return;
    }
    nameEl.style.whiteSpace = 'nowrap';
    nameEl.style.display = 'inline-block';
    // Measure with an offscreen probe: the live span's scrollWidth clamps
    // to (elastic) flex parents, so it lies for overflowing titles. The
    // budget is the FIXED chrome cell, not the parent — the parent grows
    // with its content, which made the measurement circular.
    const cell = document.getElementById('manuscript-chrome');
    const avail = cell ? (cell.getBoundingClientRect().width - 16) * 0.9 : 0;
    const probe = document.createElement('span');
    probe.textContent = nameEl.textContent;
    probe.style.cssText =
      'position:absolute;left:-9999px;visibility:hidden;white-space:nowrap;font-size:13px;';
    probe.style.font = getComputedStyle(nameEl).font;
    probe.style.fontSize = '13px';
    document.body.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    if (w > 0 && avail > 0) {
      const size = (13 * avail) / w;
      if (size >= 9) {
        nameEl.style.fontSize = Math.min(18, size).toFixed(1) + 'px';
      } else {
        // Even 9px can't fit on one line — wrap instead of going unreadable.
        nameEl.style.whiteSpace = 'normal';
        nameEl.style.fontSize = '11px';
      }
    }
  },

  // Poll /migrations/latest so a webhook-driven migration that arrives while
  // the tab is open doesn't leave the reader silently editing an orphan
  // (see the server-side stale-migration guard on PUT /suggestion). We don't
  // auto-reload — an open suggestion modal would lose unsaved text. Instead
  // we surface a persistent banner and let the user click Reload.
  MIGRATION_POLL_MS: 15000,

  startMigrationPoll() {
    if (this._migrationPollTimer) return;
    this._migrationPollTimer = setInterval(() => this.checkForNewerMigration(), this.MIGRATION_POLL_MS);
  },

  async checkForNewerMigration() {
    if (!this.manuscriptId || !this.currentMigrationID) return;
    if (this._newerMigrationSeen) return; // banner already up
    try {
      const migration = await fetchJSON(`${this.apiBaseUrl}/migrations/latest?manuscript_id=${this.manuscriptId}`, {}, true);
      if (migration && migration.migration_id !== this.currentMigrationID) {
        this._newerMigrationSeen = true;
        this.showStaleBanner(migration);
        clearInterval(this._migrationPollTimer);
        this._migrationPollTimer = null;
      }
    } catch (e) {
      // Transient failures are fine — next tick tries again.
    }
  },

  showStaleBanner(migration) {
    if (document.getElementById('stale-migration-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'stale-migration-banner';
    banner.className = 'stale-migration-banner';
    const processedAt = new Date(migration.processed_at);
    const when = processedAt.toLocaleString(undefined, { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    const short = (migration.commit_hash || '').substring(0, 7);
    const textSpan = document.createElement('span');
    textSpan.className = 'stale-migration-text';
    // Edits made meanwhile aren't lost — the server forwards them to the
    // new version (write-forwarding) — so this only offers the update.
    textSpan.textContent = `Manuscript was updated (${when}, ${short}).`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stale-migration-reload';
    btn.textContent = 'Reload';
    btn.addEventListener('click', () => this.reloadInPlace());
    banner.appendChild(textSpan);
    banner.appendChild(btn);
    document.body.appendChild(banner);
  },

  // Reload onto the new version WHERE YOU ARE: ?scroll_to= names the
  // selected sentence, else the one mid-screen. It's an id of the OLD
  // version — restoreScrollFromURL (suggestions.js) forwards it to its
  // counterpart in the new one. A plain reload kept whatever stale
  // scroll_to the URL had (a sentence id the new version doesn't have),
  // landing somewhere else entirely.
  reloadInPlace() {
    const url = new URL(window.location.href);
    const id = this.currentSelectedSentenceId || this.sentenceAtViewportCenter();
    if (id) url.searchParams.set('scroll_to', id);
    else url.searchParams.delete('scroll_to');
    window.location.replace(url.toString());
  },

  sentenceAtViewportCenter() {
    const mid = window.innerHeight / 2;
    let best = null, bestD = Infinity;
    document.querySelectorAll('.pagedjs_pages .sentence[data-sentence-id]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.height === 0 || r.bottom < 0 || r.top > window.innerHeight) return;
      const d = Math.abs((r.top + r.bottom) / 2 - mid);
      if (d < bestD) { bestD = d; best = el.dataset.sentenceId; }
    });
    return best;
  },

  async loadManuscriptByMigration(migrationID) {
    try {
      this.showStatus('Loading manuscript...');

      // Parallel-fetch suggestions + outline so an outage there never blocks
      // the render.
      const url = `${this.apiBaseUrl}/migrations/${migrationID}/manuscript`;
      const [data] = await Promise.all([
        fetchJSON(url, {}, true),
        window.WriteSysSuggestions
          ? window.WriteSysSuggestions.loadForMigration(migrationID).catch(() => {})
          : Promise.resolve(),
        // Outline is built client-side from effective fragments during
        // renderManuscript (WriteSysOutline.refresh), so nothing to fetch here.
      ]);
      this.currentSentences = data.sentences;
      // A note the viewer hid (note_hide) is gone from THEIR book — margin,
      // phone stack, bars, tour all read this cache. Settings → Note
      // actions unhides.
      this.currentNotes = (data.notes || []).filter((n) => !n.hidden);
      // data.settings is the committed-only baseline; applyEffectiveSettings
      // overlays suggestions so a suggested &meta takes effect in preview.
      this.committedSettings = data.settings || {};

      this.sentenceMap = {};
      this.currentSentences.forEach(s => {
        this.sentenceMap[s.id] = s.text;
      });

      this.applyEffectiveSettings();

      console.log(`Loaded ${this.currentSentences.length} sentences from migration ${migrationID}`);

      await this.renderManuscript();

      this.showStatus(`Loaded ${this.currentSentences.length} sentences`);
      this.clearLoadError();

      if (window.WriteSysPush) {
        window.WriteSysPush.init();
      }

    } catch (error) {
      console.error('Failed to load manuscript:', error);
      this.showStatus(`Error: ${error.message}`, 'error');
    }
  },

  // opts:
  //   anchorSentenceId: string — capture this sentence's viewport position
  //     before re-render and restore it after, so the page doesn't visibly
  //     scroll to the top during a re-paginate.
  //   selectSentenceId: string — after the new render, add the .selected
  //     class to that sentence's span(s) so it's easy to spot post-edit.
  //   anchorViewportTop: number — restore the anchor sentence to THIS
  //     viewport offset absolutely (and hold it, see holdSentenceAt) instead
  //     of the measured-before/measured-after delta. The phone suggest-edit
  //     close passes the offset the page was pinned at.
  //
  // SERIALIZED (R25): renders must never overlap — two concurrent
  // _renderManuscriptNow calls would each snapshot the same "old pages" and
  // strand the loser's .pagedjs_pages tree. While a render is in flight,
  // further calls COALESCE: they await the current render, then exactly ONE
  // queued re-render runs with the LATEST caller's opts (intermediate opts
  // are superseded — last writer wins). Every caller's promise resolves only
  // after a render that started at-or-after its call completed, which
  // preserves the "await renderManuscript() ⇒ the page reflects my change"
  // contract that suggestions.js close() and range-delete rely on.
  async renderManuscript(opts = {}) {
    if (this._renderInFlight) {
      this._renderQueuedOpts = opts; // latest wins
      if (!this._renderQueued) {
        this._renderQueued = (async () => {
          try { await this._renderInFlight; } catch (e) { /* rerun regardless */ }
          // The in-flight render's own `finally` has already cleared
          // _renderInFlight (its await was registered first), so this
          // recursive call starts a fresh render rather than re-queueing.
          this._renderQueued = null;
          const queuedOpts = this._renderQueuedOpts;
          this._renderQueuedOpts = null;
          return this.renderManuscript(queuedOpts);
        })();
      }
      return this._renderQueued;
    }
    const run = this._renderManuscriptNow(opts);
    this._renderInFlight = run;
    try {
      return await run;
    } finally {
      this._renderInFlight = null;
    }
  },

  async _renderManuscriptNow(opts = {}) {
    const container = document.getElementById('manuscript-content');
    const { anchorSentenceId, selectSentenceId, anchorViewportTop } = opts;

    // Re-apply settings each render so a suggestion that adds/removes a &meta
    // (saved via the modal, which triggers a re-render) takes effect live.
    this.applyEffectiveSettings();
    // Rebuild the outline from effective fragments so suggested structure
    // (a suggested &part/&chapter) shows in the nav.
    if (window.WriteSysOutline) window.WriteSysOutline.refresh();

    // Capture the anchor's viewport offset BEFORE we touch the DOM. We'll
    // re-locate the same sentence after re-render and adjust scroll so the
    // viewport sits at the same offset — eliminates the scroll-to-top jolt.
    let anchorOffset = null;
    if (anchorSentenceId) {
      const old = document.querySelector(`.sentence[data-sentence-id="${CSS.escape(anchorSentenceId)}"]`);
      if (old) anchorOffset = old.getBoundingClientRect().top;
    }

    // Sentences carry structural markers (\n\t / \n\n) and inline markdown.
    // Build paragraphs by walking the list; each sentence becomes its own
    // <span class="sentence" data-sentence-id="...">. Smartquotes runs LAST
    // so straight apostrophes in suggestions don't diff against curly ones.
    const tempContainer = document.createElement('div');
    tempContainer.innerHTML = this.renderSentencesToHTML(this.currentSentences);
    this.stripHiddenLayers(tempContainer);

    // Sentence backgrounds are now driven by note focus (not note
    // presence): a sentence stays unfilled by default, picks up its
    // selected-grey on click, and tints to a note's color only while
    // that note's textarea has the typing caret. Side-bars (rainbow)
    // still convey the note set at a glance — see addRainbowBars().

    // Suggestions are rendered inline by renderSentencesToHTML (the
    // fragment model — SUGGESTION_RENDER_PLAN.md); no post-render overlay
    // pass exists.

    window.WriteSysTextMarkers.curlQuotes(tempContainer);

    const wrappedHtml = tempContainer.innerHTML;

    if (typeof Paged !== 'undefined') {

      const paged = new Paged.Previewer();
      const appContainer = document.getElementById('app-container');
      const oldPages = Array.from(appContainer.querySelectorAll('.pagedjs_pages'));

      // Render the new pages BEFORE removing the old ones — keeps document
      // height (and therefore scroll offset) stable. Without this, the
      // moment between "removed" and "rendered" collapses the document and
      // browser snaps scrollTop to 0; the user sees a flash + jump.
      const bookCssUrl = new URL('css/book.css', document.baseURI).href;
      await paged.preview(wrappedHtml, [bookCssUrl], appContainer);

      // RE-capture the anchor offset from the OLD pages now, at swap time.
      // paged.preview can take seconds on a long manuscript; the offset
      // captured before it started goes stale the moment the user scrolls
      // (or a mobile URL bar collapses) while pagination runs — restoring
      // against the stale value is the "sometimes it still jumps" bug.
      // Everything from here to the scrollBy below is synchronous, so this
      // measurement can't go stale.
      if (anchorSentenceId) {
        for (const p of oldPages) {
          const old = p.querySelector(`.sentence[data-sentence-id="${CSS.escape(anchorSentenceId)}"]`);
          if (old) { anchorOffset = old.getBoundingClientRect().top; break; }
        }
      }

      oldPages.forEach(el => el.remove());

      // Every post-pagination pass, on the new tree alone (pagedjs-config.js).
      if (window.WriteSysPostPagination) window.WriteSysPostPagination();
      if (window.WriteSysNotes && window.WriteSysNotes.showIdleNoteNav) window.WriteSysNotes.showIdleNoteNav();
      this.layoutMarginGlyphs();
      // Webfonts landing after pagination shift geometry — re-pin then.
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => this.layoutMarginGlyphs());
      }

      const originalContent = document.getElementById('manuscript-content');
      if (originalContent) {
        originalContent.style.display = 'none';
      }

      // setupSentenceHover() runs in pagedjs-config.js after Paged.js finishes.
      this.applyResponsiveScaling();
    } else {
      container.innerHTML = wrappedHtml;
      this.setupSentenceHover();
    }

    // Restore the anchor's viewport position. If the sentence's new layout
    // offset differs from the old one (it can — our edit may have changed
    // its width/wrap), shift scroll so it lands at the original viewport
    // y. The user perceives the diff appear in place.
    if (anchorSentenceId && typeof anchorViewportTop === 'number') {
      this.holdSentenceAt(anchorSentenceId, anchorViewportTop);
    } else if (anchorSentenceId && anchorOffset !== null) {
      const fresh = document.querySelector(`.sentence[data-sentence-id="${CSS.escape(anchorSentenceId)}"]`);
      if (fresh) {
        const newOffset = fresh.getBoundingClientRect().top;
        const delta = newOffset - anchorOffset;
        if (Math.abs(delta) > 0.5) window.scrollBy({ top: delta, behavior: 'auto' });
      }
    }

    if (selectSentenceId) {
      // Mark the just-edited sentence as selected so the user sees what
      // changed even before the diff catches their eye.
      document.querySelectorAll(`.sentence[data-sentence-id="${CSS.escape(selectSentenceId)}"]`).forEach(el => {
        el.classList.add('selected');
      });
      this.currentSelectedSentenceId = selectSentenceId;
    }

    // Pagination is now COMPLETE (paged.preview resolved above), so page
    // numbers/counts and the caret are accurate for ALL pages — not a subset
    // that happened to exist when a fixed timer fired. Recompute now.
    if (window.WriteSysOutline) window.WriteSysOutline.updatePageInfo();
  },

  // Optimistic in-place patch (suggest-edit modal close): swap the edited
  // sentence's rendered content directly inside the CURRENT paginated DOM so
  // the edit shows instantly, while the authoritative full re-paginate runs
  // behind it. Renders through the SAME pipeline (renderSentencesToHTML on
  // just this sentence) and only applies in the simple case — one paragraph
  // holding exactly one span — so the diff markup and classes come out
  // identical to what the full render will produce. Anything structural
  // (multi-fragment suggestion, page-split sentence, command blocks, margin
  // glyphs) returns false and just waits for the real render.
  patchSentenceInPlace(sentenceId) {
    const spans = document.querySelectorAll(
      `.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`);
    if (spans.length !== 1) return false; // absent, or split across a page break
    const s = (this.currentSentences || []).find((x) => x.id === sentenceId);
    if (!s) return false;
    const tmp = document.createElement('div');
    tmp.innerHTML = this.renderSentencesToHTML([s]);
    const fresh = tmp.querySelectorAll('.sentence');
    const p = tmp.children[0];
    if (fresh.length !== 1 || tmp.children.length !== 1 || !p
        || p.tagName !== 'P' || p.children.length !== 1 || p.children[0] !== fresh[0]) {
      return false;
    }
    // Same curl pass the full render applies pre-pagination — without it the
    // patch would flash straight quotes that the real render re-curls.
    window.WriteSysTextMarkers.curlQuotes(tmp);
    // A patch that makes the page's content taller than its box is not a
    // preview of anything: Paged.js lays each page out as a column, so the
    // overflow wraps into a second, clipped column and the sentence (or
    // what follows it) jumps to the TOP of the page — out of sight, and
    // right where renderManuscript's anchor measurement would then find it.
    // The reader ended up a few hundred px off their edit after every
    // lengthening edit at a page bottom (2026-11-23). Measure, patch, and
    // undo the patch if the sentence moved; the full render is seconds away.
    const span = spans[0];
    const before = span.getBoundingClientRect();
    const prevHTML = span.innerHTML;
    const prevClass = span.className;
    span.innerHTML = fresh[0].innerHTML;
    span.className = fresh[0].className;
    const after = span.getBoundingClientRect();
    if (Math.abs(after.top - before.top) > 0.5 || Math.abs(after.left - before.left) > 0.5) {
      span.innerHTML = prevHTML;
      span.className = prevClass;
      return false;
    }
    return true;
  },

  applyResponsiveScaling() {
    const pagesContainer = document.querySelector(".pagedjs_pages");
    if (!pagesContainer) return;

    if (window.innerWidth <= 768) {
      const pageWidth = 576; // the fixed sheet width (see .pagedjs_page)
      // Fill the widest available width, leaving only a slight gutter each side
      // (not the old 70% that wasted ~30% of the screen). transform-origin is
      // top-LEFT so the scaled sheet sits at a computed left margin rather than
      // flex-centering and drifting; the CSS zeroes .pagedjs_pages padding on
      // mobile.
      const GUTTER = 12; // px each side
      const scale = Math.min(1, (window.innerWidth - GUTTER * 2) / pageWidth);
      // Where the sheet does NOT fill the width (600–768px: a half pane at
      // a zoom level, where scale is 1 and up to 180px is spare) it must
      // CENTER, not hug the left. Flex-centering drifts under a top-left
      // transform, so the centering is this explicit margin instead.
      const marginLeft = Math.max(GUTTER, (window.innerWidth - pageWidth * scale) / 2);
      // Fit the fixed publishable page to the viewport via transform: scale —
      // words-per-page must stay identical across viewports (it's a print form),
      // so we scale the whole sheet rather than reflow. transform doesn't shrink
      // the layout box, so it leaves phantom empty space below; compensate with
      // a negative margin-bottom equal to the height the scale removed. Measured
      // AFTER clearing any prior transform so the natural height is read.
      pagesContainer.style.transform = "";
      pagesContainer.style.marginBottom = "";
      const naturalH = pagesContainer.getBoundingClientRect().height;
      pagesContainer.style.transform = `scale(${scale})`;
      pagesContainer.style.transformOrigin = "top left";
      pagesContainer.style.marginLeft = marginLeft + "px";
      pagesContainer.style.marginBottom = -(naturalH * (1 - scale)) + "px";
      // Keep the grey book backdrop so each scaled sheet still reads as a page
      // (transparent here erased that look). The container is scaled, so paint
      // the grey on the BODY — it fills the whole viewport regardless of scale.
      pagesContainer.style.background = "transparent";
      document.body.style.background = "#f5f5f5";
    } else {
      pagesContainer.style.transform = "";
      pagesContainer.style.transformOrigin = "";
      pagesContainer.style.marginLeft = "";
      pagesContainer.style.marginBottom = "";
      pagesContainer.style.padding = "2em";
      // No inline background here: the stylesheet paints the grey veil over
      // the library-wall photo (.pagedjs_pages in book.css) — an inline flat
      // grey would sit on top and hide it entirely.
      pagesContainer.style.background = "";
      document.body.style.background = "";
    }
  },

  // Build paginated HTML directly from the sentence list. Each sentence
  // becomes a <span class="sentence" data-sentence-id="...">, grouped into
  // <p> / <p class="indented"> / <h*> elements based on the sentence's
  // leading marker (\n\t = new indented paragraph, \n\n = new section,
  // # = heading).
  //
  // Replaces parseManuscript + wrapSentences. The DB is now the structural
  // source of truth — no need to re-parse the raw .manuscript file.
  renderSentencesToHTML(sentences) {
    if (!sentences || sentences.length === 0) return '';

    const out = [];
    // { cls, spans, glue } — current open paragraph. glue[i] says whether
    // spans[i]'s effective text opens / closes on an em dash ({lead, trail};
    // null = no text of its own, e.g. a margin glyph — transparent).
    let openP = null;
    // Anchor-family glyphs (⚓ for &anchor/&sketch) NEVER interrupt prose
    // flow: they defer to the NEXT paragraph's LEFT MARGIN (across sentence
    // boundaries — post-push an anchor is its own sentence row). The anchor's
    // own structural marker carries over so \n\n before an anchor still
    // sections the following prose, \n\t still indents it.
    let pendingMarginGlyphs = [];
    let pendingCarriedCls = '';
    const strongestCls = (a, b) => {
      if (a === 'section-break' || b === 'section-break') return 'section-break';
      if (a === 'indented' || b === 'indented') return 'indented';
      return a || b || '';
    };

    // Sentences join with SENT_SEP — except at an EM-DASH GLUE: a sentence
    // that ends on "—", or the next one opening on "—", meets its neighbor
    // with no space ("said" + "—he sounded…—" + "Then" reads
    // "said—he sounded…—Then"). Same rule as Reconstruct (push) and copy.
    const joinSpans = (p) => {
      let html = '';
      let trail = false;
      p.spans.forEach((s, i) => {
        const g = p.glue[i];
        if (i > 0) html += (trail || (g && g.lead)) ? '' : SENT_SEP;
        html += s;
        if (g) trail = g.trail;
      });
      return html;
    };
    const flush = () => {
      if (openP !== null) {
        out.push(openP.cls
          ? `<p class="${openP.cls}">${joinSpans(openP)}</p>`
          : `<p>${joinSpans(openP)}</p>`);
        openP = null;
      }
    };
    const pushProse = (cls, span, glue) => {
      if (cls) flush();
      if (openP === null) openP = { cls: cls || '', spans: [span], glue: [glue || null] };
      else { openP.spans.push(span); openP.glue.push(glue || null); }
    };
    const dashGlue = (text) => {
      const t = String(text || '').trim();
      return { lead: t.startsWith('—'), trail: t.endsWith('—') };
    };

    const cmdLib = window.WriteSysCommand;
    // v3 multi-user: the RENDERED suggestion per sentence is the winner
    // (renderBySentenceId: accepted, else People-order first non-rejected),
    // not necessarily your own; sugRows carries attribution, staleMap the
    // dotted-underline affordance for suggestions from earlier commits.
    const sugMap = (window.WriteSysSuggestions && window.WriteSysSuggestions.renderBySentenceId) || {};
    const sugRows = (window.WriteSysSuggestions && window.WriteSysSuggestions.renderRowBySentence) || {};
    const staleMap = (window.WriteSysSuggestions && window.WriteSysSuggestions.staleBySentence) || {};
    const viewer = (window.WriteSysSuggestions && window.WriteSysSuggestions.viewer) || '';

    for (const s of sentences) {
      const id = s.id;
      const committed = s.text;
      const suggestion = sugMap[id]; // undefined if none
      // An EMPTY suggestion is a pending DELETION proposal (range-delete,
      // emptied suggest-edit). It must render as a proposal — the committed
      // text struck through in red — not disappear as if already applied.
      const isDeleteProposal = suggestion !== undefined
        && String(suggestion).trim() === '' && String(committed).trim() !== '';
      const rawEffective = (suggestion !== undefined && !isDeleteProposal) ? suggestion : committed;
      // Canonicalize per sentence BEFORE segmenting so the preview is truthful:
      // a leading anchor blocks out (⚓ + outline entry), an inline-typed
      // command gains its block form, whitespace tidies. Same canonicalize the
      // server runs at push time, so what you see is what you push.
      const canon = (window.WriteSysCanonicalize && window.WriteSysCanonicalize.canonicalize)
        ? window.WriteSysCanonicalize.canonicalize
        : (t) => t;
      const effective = canon(rawEffective);

      // Segment the effective text into fragments, all sharing this
      // sentence's real ID (SUGGESTION_RENDER_PLAN.md). Each renders by kind.
      let frags = cmdLib ? cmdLib.segmentFragments(effective) : [{ kind: 'prose', text: effective, marker: '' }];
      // A DELETE proposal on a paragraph-LEADING sentence deletes its break
      // too. Preview what WAS there: the paragraph still opens where it did
      // (the fragment keeps its marker), with a struck ¶/§ glyph and then
      // the struck sentence at its head, and the rest of its old paragraph
      // following in the same <p>. A removal shows in place, like a struck
      // word — the join is what the push produces, not what the reviewer
      // needs to see (an earlier "preview the join" rendering, which rode
      // the struck leader onto the END of the previous paragraph, read as
      // confusing — owner, 2026-11-09).
      let deletedLeadGlyph = '';
      if (isDeleteProposal && frags.length && frags[0].marker) {
        deletedLeadGlyph = this.markerGlyphDiff(frags[0].marker, '');
      }
      // A MULTI-PARAGRAPH prose rewrite — every suggested fragment prose,
      // committed all-prose too (e.g. a placed sketch region) — collapses
      // to ONE diffable fragment: the whole-text word diff previews the
      // internal ¶/§ inline (renderStructuralMarkers), where the
      // per-fragment path could only render the pieces plain, with no
      // red/green at all (the "placed section shows no diff" bug).
      if (suggestion !== undefined && !isDeleteProposal && cmdLib
          && frags.length > 1 && frags.every((x) => x.kind === 'prose')
          // OWN-LINE region tokens (\n-adjacent &anchor/&sketch/&end —
          // the tight compose form) keep the fragment path for its
          // margin-glyph promotion and real paragraph grouping. An
          // INLINE-joined opener ("&sketch#x{} prose", mid-paragraph
          // starts) is ordinary prose — it collapses and diffs.
          && !(cmdLib.findInline ? cmdLib.findInline(effective) : [])
            .some((c) => {
              if (c.kind !== 'anchor' && c.kind !== 'sketch' && c.kind !== 'end') return false;
              const chars = Array.from(effective);
              const before = chars.slice(0, c.start).join('');
              const after = chars.slice(c.end).join('');
              return /\n[\t ]*$/.test(before) || /^ *\n/.test(after);
            })
          && cmdLib.segmentFragments(canon(committed)).every((x) => x.kind === 'prose')) {
        frags = [{
          kind: 'prose',
          text: this.stripLeadingMarker(effective),
          marker: this.leadingMarker(effective),
        }];
      }
      // The original prose (committed, marker-stripped) to diff a single-prose
      // suggestion against. Canonicalize the committed baseline too so a
      // word-diff reflects real content edits, not whitespace canonicalization.
      const canonCommitted = canon(committed);
      const origProse = this.stripLeadingMarker(canonCommitted);
      const loneProse = frags.length === 1 && frags[0].kind === 'prose';
      // A suggestion that ADDS structural commands (e.g. an &anchor) around a
      // single prose body still deserves its word-level diff: the commands
      // render blue (cmd-suggested) exactly as before, but the prose keeps
      // green/red words. Conditions: exactly ONE prose fragment on the
      // suggested side, and a committed baseline that is itself prose-only —
      // otherwise the diff would chew on command text and produce noise.
      const suggestedProseFrags = frags.filter((x) => x.kind === 'prose').length;
      const committedAllProse = !cmdLib || suggestion === undefined
        || cmdLib.segmentFragments(canonCommitted).every((x) => x.kind === 'prose');
      const diffableProse = suggestion !== undefined && !isDeleteProposal
        && suggestedProseFrags === 1 && (loneProse || committedAllProse);

      // A block anchor that leads a paragraph (canonicalize's "&anchor{x}\n
      // prose" form → [command:anchor, prose] with no marker on the prose) is
      // NOT a standalone line. Its ⚓ marker is pulled into the LEFT MARGIN,
      // aligned with the top of the following paragraph, so the prose starts
      // flush (no indent look). We hold the glyph here and attach it to the
      // paragraph the next prose fragment opens. If there's no following prose,
      // the anchor falls back to its own quiet ⚓ line.
      for (let fi = 0; fi < frags.length; fi++) {
        const f = frags[fi];
        // A structural fragment (command/header) that came from a suggestion
        // is a change we DON'T word-diff — mark it blue ("cmd-suggested") so
        // the author knows to click it to see the change.
        const changed = suggestion !== undefined;
        if (f.kind === 'command') {
          // Anchor family (&anchor / &sketch): ALWAYS a margin glyph on the
          // next paragraph — never a flow-breaking block line. The marker it
          // carried transfers to that paragraph's break class.
          if (f.cmd.kind === 'anchor' || f.cmd.kind === 'sketch') {
            pendingMarginGlyphs.push({ cmd: f.cmd, id, changed });
            pendingCarriedCls = strongestCls(pendingCarriedCls, this.markerClass(f.marker));
            continue;
          }
          // &end: never shown in the preview (the raw text keeps it), and it
          // carries NOTHING — its preceding marker separated the content from
          // the terminator; the next sentence brings its own break.
          if (f.cmd.kind === 'end') continue;
          // A pending margin glyph rides across a heading onto the next
          // chapter's first paragraph: an anchor introduces what FOLLOWS,
          // and the outline files it under that chapter too (2026-11-28 —
          // "shouldn't we just make it make sense").
          // Otherwise a block command fragment → render its result, no diff.
          // &meta renders nothing. All share this sentence's id.
          flush();
          const html = this.renderBlockCommandFrag(f.cmd, id, changed, f.marker, out, isDeleteProposal);
          if (html) out.push(html);
          continue;
        }
        // Prose fragment. TRAILING inline anchors/sketches (the tight
        // canonize form leaves "…prev.\n&sketch#id{label}" at a piece's end)
        // introduce what FOLLOWS — promote them to the next paragraph's
        // margin glyph instead of letting them dangle (and wrap) at the tail
        // of the previous line. Trailing &end tokens just vanish.
        let pieceText = f.text;
        const promotedGlyphs = []; // become pending only AFTER this piece's own attach check
        if (window.WriteSysCommand && window.WriteSysCommand.findInline) {
          for (;;) {
            const cmds = window.WriteSysCommand.findInline(pieceText);
            if (!cmds.length) break;
            const last = cmds[cmds.length - 1];
            const chars = Array.from(pieceText);
            const tail = chars.slice(last.end).join('');
            if (tail.trim() !== '') break; // genuinely mid-text — leave inline
            if (last.kind === 'anchor' || last.kind === 'sketch') {
              promotedGlyphs.push({ cmd: last, id, changed: suggestion !== undefined });
            } else if (last.kind !== 'end') {
              break; // references/placeholders stay in the flow
            }
            pieceText = chars.slice(0, last.start).join('').replace(/\s+$/, '');
          }
        }
        let cls = this.markerClass(f.marker);
        // A lone-prose suggestion that REMOVES the committed break: the
        // paragraph still opens where it did (committed class) and the
        // struck ¶/§ at its head says the break is going — a removal shows
        // in place; the join is what the push does, not what the preview
        // shows (2026-11-09). A type change (§ ↔ ¶) follows the suggestion.
        if (!cls && loneProse && diffableProse) {
          cls = this.markerClass(this.leadingMarker(canonCommitted));
        }
        const body = this.stripLeadingMarker(pieceText);
        let inner;
        if (f.kind === 'prose' && diffableProse) {
          // A prose edit → word-level diff vs. the committed prose, then
          // render any inline &reference/&anchor tokens that survived the diff
          // as links/markers (they're escaped as &amp;… in the diff HTML).
          // Applies to the LONE prose fragment even when suggested commands
          // ride along in the same sentence (they render blue separately).
          inner = this.renderInlineCommandsInHtml(renderDiffHTML(origProse, body, this._dmp()));
          // Glyph diff: if this lone prose's leading structural break was
          // added or removed by the suggestion, show a §/¶ glyph (green added,
          // struck removed) so the break change is reviewable. Lone-prose
          // only — with commands in the sentence the marker often belongs to
          // (or is carried by) the command fragment, not this prose.
          if (loneProse) {
            const glyph = this.markerGlyphDiff(this.leadingMarker(canonCommitted), f.marker);
            if (glyph) inner = glyph + inner;
          }
        } else {
          inner = this.applyInlineFormatting(body);
        }
        inner = this.stampNoteHosts(inner, id); // footnote bodies carry the host id
        if (deletedLeadGlyph) {
          inner = deletedLeadGlyph + inner;
          deletedLeadGlyph = '';
        }
        const sugRow = sugRows[id];
        const sugClass = (suggestion !== undefined ? ' has-suggestion' : '')
          + (isDeleteProposal ? ' suggested-delete' : '')
          + (suggestion !== undefined && sugRow && sugRow.user_id !== viewer ? ' suggestion-others' : '')
          + (staleMap[id] && staleMap[id].length ? ' has-stale-sugg' : '');
        let span = `<span class="sentence${sugClass}" data-sentence-id="${escapeHTML(id)}">${inner}</span>`;
        // Em-dash glue reads the EFFECTIVE text (what the push will write);
        // a pending deletion has none of its own — transparent.
        const glue = isDeleteProposal ? null : dashGlue(body);
        // Pending margin glyphs attach to THIS paragraph, absolutely placed
        // in the left margin aligned to its top; the carried break class wins
        // over the prose's own weaker one.
        // A carried marker (from a command line) never overrides an explicit
        // indent: "\n\n&sketch{}\n\tPara" is an INDENTED paragraph — the \n\n
        // was breathing room around the command, not a section break.
        cls = cls === 'indented' ? cls : strongestCls(cls, pendingCarriedCls);
        pendingCarriedCls = '';
        if (pendingMarginGlyphs.length) {
          const glyphs = pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, /*margin*/ true)).join('');
          pendingMarginGlyphs = [];
          if (!cls && openP) {
            // Mid-paragraph: the glyphs join the OPEN paragraph — never force
            // a paragraph break just to host a marker.
            openP.spans.push(glyphs);
            openP.glue.push(null);
            if (openP.cls.indexOf('has-anchor-margin') === -1) {
              openP.cls = (openP.cls ? openP.cls + ' ' : '') + 'has-anchor-margin';
            }
            if (promotedGlyphs.length) pendingMarginGlyphs.push(...promotedGlyphs);
            pushProse(cls, span, glue);
            continue;
          }
          span = glyphs + span;
          cls = (cls ? cls + ' ' : '') + 'has-anchor-margin';
        }
        if (promotedGlyphs.length) pendingMarginGlyphs.push(...promotedGlyphs);
        pushProse(cls, span, glue);
      }
    }
    // Anchors with no following prose anywhere: attach to the last open
    // paragraph, else fall back to a quiet standalone line.
    if (pendingMarginGlyphs.length) {
      if (openP) {
        openP.spans.unshift(pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, true)).join(''));
        openP.glue.unshift(null);
        openP.cls = (openP.cls ? openP.cls + ' ' : '') + 'has-anchor-margin';
      } else {
        // No prose anywhere to host them: quiet standalone line, NON-margin.
        out.push(`<div class="cmd-anchor">${pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, false)).join('')}</div>`);
      }
      pendingMarginGlyphs = [];
    }

    flush();
    return out.join('\n');
  },

  // layoutMarginGlyphs stacks same-line margin anchors leftward so several on
  // one line never overlap (they may overlap the outline column — fine, rare).
  // Stats-pane markers / footnotes toggles (2026-10-08). Every load starts
  // with markers OFF and footnotes on (owner's call, 2026-10-09).
  // A hidden layer is stripped from the page HTML BEFORE Paged.js runs, so
  // the book re-paginates without it — notes hand their space back to the
  // body, lines close up where the glyphs stood. The edit modal's panes
  // render on their own path and keep both.
  hiddenLayers: { markers: true, footnotes: false },
  // Layers whose re-pagination is still running — their stats-pane button
  // waits disabled with the spinner; ms:layers-reflowed releases it.
  reflowingLayers: { markers: false, footnotes: false },

  setLayerHidden(kind, hide) {
    this.hiddenLayers[kind] = !!hide;
    this.reflowingLayers[kind] = true;
    const done = this.renderManuscript({ anchorSentenceId: this.topVisibleSentenceId() });
    const release = () => {
      this.reflowingLayers[kind] = false;
      document.dispatchEvent(new CustomEvent('ms:layers-reflowed'));
    };
    done.then(release, release);
    return done;
  },

  // Put `sentenceId` at viewport offset `top` NOW, and keep it there for
  // `ms` against scrolls that are not the reader's (2026-11-25: the phone
  // suggest-edit close — iOS restores the scroll it remembered when the
  // keyboard opened, 0 under the page lock, on blur, at any moment around
  // the render). The reader's own touch / wheel / key / pointer ends the
  // hold at once, as does a new page lock (the next modal owns the scroll).
  holdSentenceAt(sentenceId, top, ms = 1200) {
    if (this._hold) this._hold.stop();
    const sel = `.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`;
    const snap = () => {
      if (document.body.classList.contains('sgm-page-locked')) return false;
      const el = document.querySelector(sel);
      if (!el) return false;
      const delta = el.getBoundingClientRect().top - top;
      if (Math.abs(delta) > 1) window.scrollTo({ left: window.scrollX, top: window.scrollY + delta, behavior: 'auto' });
      return true;
    };
    const INPUT = ['touchstart', 'pointerdown', 'wheel', 'keydown'];
    const start = Date.now();
    let timer = null;
    const hold = {
      stop: () => {
        if (timer) clearTimeout(timer);
        timer = null;
        INPUT.forEach((t) => window.removeEventListener(t, hold.stop, true));
        window.removeEventListener('scroll', onScroll, true);
        if (this._hold === hold) this._hold = null;
      },
    };
    const onScroll = () => { if (!snap()) hold.stop(); };
    const tick = () => {
      if (Date.now() - start >= ms || !snap()) return hold.stop();
      timer = setTimeout(tick, 150);
    };
    this._hold = hold;
    INPUT.forEach((t) => window.addEventListener(t, hold.stop, { capture: true, passive: true }));
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    snap();
    tick();
  },

  // Where you are (2026-11-25, Andrew: "whenever I click a sentence,
  // remember that that's where I am … so that when I refresh I come back").
  // A click stamps the sentence into the page's hash (#at=<id>), into
  // localStorage per manuscript (the tabbed shell reloads this page from
  // its own URL, so the hash alone would not survive a refresh there), and
  // into the shell's hash (#tab=m1&at=<id> — a copyable link to the spot).
  // restoreScrollFromURL (suggestions.js) reads them back on load.
  rememberPosition(sentenceId) {
    if (!sentenceId) return;
    try {
      const url = new URL(location.href);
      url.searchParams.delete('scroll_to'); // one stamp at a time
      url.hash = 'at=' + encodeURIComponent(sentenceId);
      history.replaceState(null, '', url);
    } catch (e) { /* URL surprise — the other two stores still land */ }
    try { if (this.manuscriptId) localStorage.setItem('ms_at:' + this.manuscriptId, sentenceId); } catch (e) { /* storage blocked */ }
    try {
      if (window.self !== window.top && window.top.WriteSysTabs && window.top.WriteSysTabs.rememberAt) {
        window.top.WriteSysTabs.rememberAt('m' + this.manuscriptId, sentenceId);
      }
    } catch (e) { /* cross-origin parent — standalone after all */ }
  },

  // The first sentence still on screen — the re-render's scroll anchor.
  topVisibleSentenceId() {
    for (const el of document.querySelectorAll('.pagedjs_pages .sentence[data-sentence-id]')) {
      if (el.getBoundingClientRect().bottom > 0) return el.dataset.sentenceId;
    }
    return null;
  },

  // A hidden marker becomes the invisible data span a display-off marker
  // renders as, so the attention envelope still feels it. Footnotes go
  // whole — bodies and the diff icons of suggested ones; Paged then makes
  // no calls.
  stripHiddenLayers(root) {
    if (this.hiddenLayers.footnotes) {
      root.querySelectorAll('.fn-body, .fn-diamond').forEach((el) => el.remove());
    }
    if (this.hiddenLayers.markers) {
      root.querySelectorAll('.cmd-diamond[data-kind="marker"], .cmd-diamond[data-kind="mark"]').forEach((el) => {
        const span = document.createElement('span');
        span.className = 'inline-cmd';
        for (const a of el.attributes) if (a.name.startsWith('data-')) span.setAttribute(a.name, a.value);
        span.setAttribute('aria-hidden', 'true');
        el.replaceWith(span);
      });
    }
  },

  layoutMarginGlyphs() {
    // MEASURED, not computed: the CSS calc() is only a pre-layout initial —
    // it guesses the page margin and depends on font metrics, which put the
    // glyph ON the sheet in some environments (Firefox, other margins). Here
    // we measure the actual sheet edge and pin each glyph's RIGHT edge a
    // fixed gap into the grey gutter; same-line glyphs stack further left.
    const GAP = 6;   // px between glyph right edge and the sheet edge
    const STACK = 20; // px per extra same-line glyph
    document.querySelectorAll('.pagedjs_page').forEach((pageEl) => {
      const sheet = pageEl.querySelector('.pagedjs_sheet') || pageEl;
      const sheetX = sheet.getBoundingClientRect().left;
      // A phone has no grey gutter — the sheet fills the width, so a glyph
      // pinned outside it would sit off screen (and that is where the
      // anchors went, 2026-11-28). With no room outside, pin INSIDE the
      // page's own left margin instead: right edge a gap short of the
      // content area, where the history bars already live.
      const area = pageEl.querySelector('.pagedjs_area') || pageEl.querySelector('.pagedjs_page_content');
      const areaX = area ? area.getBoundingClientRect().left : sheetX;
      const byLine = new Map();
      pageEl.querySelectorAll('.cmd-anchor-margin').forEach((el) => {
        el.style.left = '0px'; // known baseline in the paragraph's own space
        const host = el.offsetParent;
        if (!host) return;
        const hr = host.getBoundingClientRect();
        const scale = host.offsetWidth ? hr.width / host.offsetWidth : 1;
        const r = el.getBoundingClientRect();
        const key = Math.round(r.top / 8);
        const n = byLine.get(key) || 0;
        byLine.set(key, n + 1);
        const inside = sheetX < r.width + (GAP + 4) * scale;
        const edge = inside ? areaX : sheetX;
        const targetRight = edge - (GAP + n * STACK) * scale;
        el.style.left = `${(targetRight - r.right) / scale}px`;
      });
    });
  },

  // stripLeadingMarker removes a single leading \n\n or \n\t (structural) so
  // it doesn't appear in visible text — the marker only chooses the block.
  stripLeadingMarker(text) {
    const t = String(text == null ? '' : text);
    if (t.startsWith('\n\n') || t.startsWith('\n\t')) return t.slice(2);
    if (t.startsWith('\t')) return t.slice(1); // bare tab after a \n\n delimiter
    return t;
  },

  // leadingMarker returns the leading structural marker of a text ('\n\n',
  // '\n\t', or '').
  leadingMarker(text) {
    const t = String(text == null ? '' : text);
    if (t.startsWith('\n\n')) return '\n\n';
    if (t.startsWith('\n\t')) return '\n\t';
    return '';
  },

  // placeholderBreakClass: a placeholder is typed flush on its own line
  // ("\n\n&placeholder{…}" — nobody tabs a command), so its own marker says
  // nothing about the paragraph it stands in for. Decide like a reader
  // would, from what precedes it in the flow: after a paragraph (prose or
  // another placeholder) it is a FOLLOWER → indented; after a heading, a
  // part page, or nothing it OPENS the section → the marker's own class
  // (section-break gap, flush). Invisible scaffolding (&meta, &end, a quiet
  // anchor line) is looked through. An explicit "\n\t" stays an indent.
  placeholderBreakClass(markerCls, out) {
    if (markerCls === 'indented') return markerCls;
    for (let i = out.length - 1; i >= 0; i--) {
      const h = out[i];
      if (/^<div class="cmd-(meta|end|anchor)[ "]/.test(h)) continue;
      if (/^<p[ >]/.test(h) || /^<div class="cmd-placeholder[ "]/.test(h)) return 'indented';
      return markerCls;
    }
    return markerCls;
  },

  // markerClass maps a fragment's leading structural marker to its paragraph
  // break class: '\n\n' → section-break, '\n\t' → indented, else ''.
  markerClass(marker) {
    return marker === '\n\n' ? 'section-break' : (marker === '\n\t' ? 'indented' : '');
  },

  // markerGlyphDiff returns a glyph indicator when a suggestion changed a
  // sentence's leading structural break: green §/¶ if a break was added,
  // struck-through §/¶ if removed. Returns '' when unchanged. § = section
  // (\n\n), ¶ = paragraph (\n\t) — the glyphs come from text-markers.js
  // (script-global SECTION_GLYPH/PARAGRAPH_GLYPH; it loads first).
  markerGlyphDiff(committedMarker, effectiveMarker) {
    if (committedMarker === effectiveMarker) return '';
    const glyph = (m) => (m === '\n\n' ? SECTION_GLYPH : (m === '\n\t' ? PARAGRAPH_GLYPH : ''));
    if (!committedMarker && effectiveMarker) {
      // Break added.
      return `<span class="marker-added">${glyph(effectiveMarker)}</span>`;
    }
    if (committedMarker && !effectiveMarker) {
      // Break removed.
      return `<span class="marker-removed">${glyph(committedMarker)}</span>`;
    }
    // Break type changed (\n\n <-> \n\t): show old struck + new green.
    return `<span class="marker-removed">${glyph(committedMarker)}</span><span class="marker-added">${glyph(effectiveMarker)}</span>`;
  },

  _dmp() {
    if (this.__dmp === undefined) {
      this.__dmp = (typeof diff_match_patch !== 'undefined') ? new diff_match_patch() : null;
    }
    return this.__dmp;
  },

  // renderBlockCommandFrag renders a parsed block command as its structural
  // element (heading / part page / anchor marker), or nothing for &meta. The
  // .sentence span carries the given id so the fragment is hoverable/
  // annotatable and shares identity with the rest of the sentence.
  // `deleted`: the sentence's suggestion is a pending DELETION, so this
  // committed command is what's being struck. A placeholder shows that the
  // way struck prose does — crossed out — but stays BLUE like any suggested
  // command (2026-11-28: a deleted placeholder rendered plain blue, nothing
  // said it was going).
  renderBlockCommandFrag(cmd, id, changed, marker, out, deleted = false) {
    // Structural break class from the fragment's leading marker. A block
    // placeholder decides by CONTEXT instead (placeholderBreakClass).
    let markerCls = this.markerClass(marker);
    if (cmd.kind === 'placeholder') {
      markerCls = this.placeholderBreakClass(markerCls, out || []);
      const lib = window.WriteSysPlaceholder;
      const spec = window.WriteSysCommand.placeholderSpec(cmd.args);
      const delClass = deleted ? ' suggested-delete' : '';
      const sugClass = (changed ? ' has-suggestion' : '') + delClass;
      if (!lib || !spec.valid) {
        // Mis-syntaxed placeholder prints as literal prose (PLACEHOLDER_PLAN.md).
        return `<p><span class="sentence${sugClass}" data-sentence-id="${escapeHTML(id)}">${escapeHTML(cmd.raw)}</span></p>`;
      }
      if (spec.unit === 'paragraphs') {
        return lib.blockHTML(spec, cmd.slug, id, changed, escapeHTML, markerCls, deleted);
      }
      // A sentences-unit placeholder alone on its line: a one-run paragraph.
      const chCls = (changed ? ' cmd-suggested' : '') + delClass;
      return `<p class="ph-line${markerCls ? ' ' + markerCls : ''}${chCls}"><span class="sentence${sugClass}" data-sentence-id="${escapeHTML(id)}">${lib.inlineHTML(spec, cmd.slug)}</span></p>`;
    }
    if (cmd.kind === 'meta') {
      // A changed &meta renders as a small blue marker (it's otherwise
      // invisible) so the author can find and click it; unchanged is hidden.
      if (changed) {
        return `<div class="cmd-meta cmd-suggested"><span class="sentence" data-sentence-id="${escapeHTML(id)}" title="changed setting — click to view">⚙</span></div>`;
      }
      return `<div class="cmd-meta" hidden><span class="sentence" data-sentence-id="${escapeHTML(id)}"></span></div>`;
    }
    if (cmd.kind === 'end') {
      // Region terminator: NEVER rendered in the preview — it exists in the
      // raw text (suggest-edit shows it) and that's the only place it should.
      const slugAttr = cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '';
      return `<div class="cmd-end"${slugAttr} hidden><span class="sentence" data-sentence-id="${escapeHTML(id)}"></span></div>`;
    }
    const form = window.WriteSysCommand && window.WriteSysCommand.structuralForm(cmd.raw);
    if (!form) return null;
    const slugAttr = cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '';
    const chCls = changed ? ' cmd-suggested' : '';
    // A block anchor renders as a ⚓ glyph marker (grey; hover reveals its
    // label). The label itself is outline metadata, never shown as book text.
    // (Normally the ⚓ rides inline at the start of the following paragraph —
    // see the render loop; this block form is the fallback when an anchor has
    // no following prose in its sentence.)
    if (form.glyph) {
      return `<${form.tag} class="${form.cls}${chCls}"${slugAttr}>${this.anchorGlyphHTML(cmd, id, changed)}</${form.tag}>`;
    }
    // Heading shows the LABEL only. The description is outline metadata and is
    // never rendered in the book (it appears in the left-margin outline nav).
    const inner = `<span class="sentence" data-sentence-id="${escapeHTML(id)}">${this.applyInlineFormatting(form.visible)}</span>`;
    return `<${form.tag} class="${form.cls}${chCls}"${slugAttr}>${inner}</${form.tag}>`;
  },

  // anchorGlyphHTML renders the ⚓ marker span for a block anchor: grey, hover
  // reveals the label (outline metadata, never book text). Shared by the
  // leading-anchor path (margin=true → pulled into the left margin, aligned to
  // the following paragraph's top) and the standalone fallback (margin=false →
  // its own quiet ⚓ line). The span carries the sentence id so the anchor is
  // hoverable/annotatable like any fragment.
  anchorGlyphHTML(cmd, id, changed, margin) {
    const label = (cmd.args && cmd.args[0]) || '';
    const titleAttr = label ? ` title="${escapeHTML(label)}"` : '';
    const chCls = changed ? ' cmd-suggested' : '';
    const marginCls = margin ? ' cmd-anchor-margin' : '';
    const slugAttr = cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '';
    // A placed sketch region's opener wears the SKETCH icon (click →
    // navigate to the group's widget); plain anchors keep the ⚓.
    if (cmd.kind === 'sketch') {
      const icon = window.WriteSysIcons && window.WriteSysIcons.goto ? window.WriteSysIcons.goto(11) : '↗';
      return `<span class="sentence cmd-anchor-glyph cmd-sketch-glyph${marginCls}${chCls}" data-sentence-id="${escapeHTML(id)}"${slugAttr}${titleAttr} aria-label="sketch">${icon}</span>`;
    }
    return `<span class="sentence cmd-anchor-glyph${marginCls}${chCls}" data-sentence-id="${escapeHTML(id)}"${slugAttr}${titleAttr} aria-label="anchor">⚓</span>`;
  },

  // HTML escaping uses the shared escapeHTML from text-markers.js (loaded
  // before this file on every page that uses the renderer) — no private copy.

  // *text* and _text_ both italicize (markdown's two spellings). Underscore
  // emphasis never applies INTRAWORD (snake_case stays literal) — the
  // lookarounds require a non-word (or edge) character on the outside.
  // emphasize: the manuscript's Markdown subset — **bold** / __bold__ and
  // *italics* / _italics_ (underscores never intraword). Bold runs first so
  // `***x***` and `*it **bold** it*` nest. Bold is <b>, never <strong>:
  // in the diff renderer <strong> means "inserted text" (green).
  emphasize(escaped) {
    return escaped
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^\w])__([^_]+)__(?=[^\w]|$)/g, '$1<b>$2</b>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
  },

  applyInlineFormatting(text) {
    // Inline &-commands (&reference / &anchor) are rendered specially; the
    // rest of the text gets escape + *italics*. We find command ranges on the
    // RAW text (correct offsets), then process each non-command span normally.
    const cmds = (window.WriteSysCommand && window.WriteSysCommand.findInline)
      ? window.WriteSysCommand.findInline(text)
      : [];
    if (cmds.length === 0) {
      return this.emphasize(escapeHTML(text));
    }
    const chars = Array.from(text);
    let out = '';
    let pos = 0;
    for (const c of cmds) {
      const before = chars.slice(pos, c.start).join('');
      out += this.emphasize(escapeHTML(before));
      out += this.renderInlineCommand(c);
      pos = c.end;
    }
    out += this.emphasize(escapeHTML(chars.slice(pos).join('')));
    return out;
  },

  // renderInlineCommand renders a single inline &reference/&anchor. A
  // reference resolves against the slug map (from the outline); a resolvable
  // one is a link that scrolls to its target, a dangling one shows a broken
  // marker. An inline anchor is an invisible target span.
  // canSeeMarkers / canSeeCommandGlyphs: visibility gates (2026-09-09).
  // Markers need the see-markers action (author/editor bundles) AND the
  // user's display toggle (settings "Markers", off by default). General
  // command glyphs in diffs ride "editingness" — manage-suggestions —
  // because someone who reviews edits must know a command sits there.
  // The server stays the real gate for data; these hide affordances.
  canSeeMarkers() {
    return !!(window.WriteSysActions
      && window.WriteSysActions.has(window.WriteSysActions.currentManuscriptId(), 'see-markers')
      && window.WriteSysMarkerSymbols && window.WriteSysMarkerSymbols.display);
  },
  canSeeCommandGlyphs() {
    return !!(window.WriteSysActions
      && window.WriteSysActions.has(window.WriteSysActions.currentManuscriptId(), 'manage-suggestions'));
  },

  // opts.inline (2026-11-28): a surface with NO margin — the suggest-edit
  // modal's formatted panes, the history dialog — gets an anchor's ⚓ IN the
  // prose (cmd-anchor-inline); the page's default is the margin glyph.
  renderInlineCommand(c, opts = {}) {
    if (c.kind === 'marker' || c.kind === 'mark') {
      // &marker#slug / &mark#slug are DISPLAY commands: a committed marker
      // stays visible as its shape (settings "Markers") — but only for
      // eyes with see-markers AND the display toggle on; everyone else
      // gets the invisible span like any unknown.
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      const args = (c.args && c.args.length ? ` data-args="${escapeHTML(c.args.join(''))}"` : '')
        + markerWeightAttr(c.args);
      if (!this.canSeeMarkers()) {
        return `<span class="inline-cmd" data-kind="${escapeHTML(c.kind)}"${slug}${args} aria-hidden="true"></span>`;
      }
      const glyph = window.WriteSysMarkerSymbols
        ? window.WriteSysMarkerSymbols.svgFor(c.slug) : CMD_DIAMOND_SVG;
      return `<span class="cmd-diamond cmd-diamond-marker" data-kind="${escapeHTML(c.kind)}"${slug}${args}`
        + ` title="${escapeHTML(c.raw || '&' + c.kind)}">${glyph}</span>`;
    }
    if (c.kind === 'footnote') {
      // &footnote{text} (FOOTNOTES_PLAN.md): the body rides inline in the
      // host sentence's HTML; Paged.js floats it (float: footnote, book.css)
      // into the page's footnote area and leaves the call at this spot.
      // stampNoteHosts() gives it the host's sentence id — a footnote IS
      // its host sentence (§5). The Markdown subset applies inside (emphasize).
      const text = (c.args || []).join('');
      return `<span class="fn-body">${this.emphasize(escapeHTML(text))}</span>`;
    }
    if (c.kind === 'fix') {
      // &fix{…} is a DISPLAY command: its contents render exactly as the
      // unwrapped prose would (escape + *emphasis*), bold and purple — a
      // fix-me the author can SEE without hunting a note.
      const content = (c.args || []).join('');
      return `<span class="cmd-fix" title="fix">${this.emphasize(escapeHTML(content))}</span>`;
    }
    if (c.unknown) {
      // Unknown command (generic grammar, e.g. &marker{tag}): commands are
      // invisible by default — only display commands show. The kind/args
      // land in data attributes so future tooling (mark-frequency plots)
      // can read them straight off the DOM.
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      const args = c.args && c.args.length ? ` data-args="${escapeHTML(c.args.join(''))}"` : '';
      return `<span class="inline-cmd" data-kind="${escapeHTML(c.kind)}"${slug}${args} aria-hidden="true"></span>`;
    }
    if (c.kind === 'end') {
      // Invisible region terminator, same treatment as an inline anchor.
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      return `<span class="inline-end"${slug} aria-hidden="true"></span>`;
    }
    if (c.kind === 'placeholder') {
      const lib = window.WriteSysPlaceholder;
      const spec = window.WriteSysCommand && window.WriteSysCommand.placeholderSpec(c.args || []);
      if (!lib || !spec || !spec.valid || spec.unit !== 'sentences') {
        // Mis-syntax — including a paragraphs-form riding mid-line, which
        // must be alone on its line — prints as literal prose.
        return escapeHTML(c.raw || '');
      }
      return lib.inlineHTML(spec, c.slug);
    }
    if (c.kind === 'anchor' || c.kind === 'sketch') {
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      const label = (c.args && c.args[0]) || c.slug || '';
      const titleAttr = label ? ` title="${escapeHTML(label)}"` : '';
      // The zero-width target stays inline (scroll anchor). The VISIBLE
      // marker of an inline ANCHOR rides the LEFT MARGIN at its own line
      // (cmd-anchor-margin + cmd-anchor-margin-inline: absolute, top auto —
      // the static y of where it sits in the prose; layoutMarginGlyphs pins
      // it into the gutter like a block anchor's), so the prose closes up
      // — Andrew, 2026-11-28: "like with block anchors rather than between
      // the sentences". A placed SKETCH region keeps its in-prose icon
      // (click → its widget) — 2026-08-22's inline start to an anchored
      // section.
      const isSketch = c.kind === 'sketch';
      const icon = isSketch && window.WriteSysIcons && window.WriteSysIcons.goto
        ? window.WriteSysIcons.goto(11) : (isSketch ? '↗' : '⚓');
      const cls = isSketch
        ? 'cmd-anchor-glyph cmd-anchor-inline cmd-sketch-glyph'
        : (opts.inline ? 'cmd-anchor-glyph cmd-anchor-inline' : 'cmd-anchor-glyph cmd-anchor-margin cmd-anchor-margin-inline');
      return `<span class="inline-anchor"${slug} aria-hidden="true"></span>`
        + `<span class="${cls}"${slug}${titleAttr} aria-label="${isSketch ? 'sketch' : 'anchor'}">${icon}</span>`;
    }
    // reference
    const slugMap = (window.WriteSysOutline && window.WriteSysOutline.slugMap) || {};
    const targetId = c.slug ? slugMap[c.slug] : undefined;
    const notes = c.notes ? escapeHTML(c.notes) : ('↪ ' + escapeHTML(c.slug || ''));
    if (targetId) {
      return `<a class="inline-ref" data-ref-target="${escapeHTML(targetId)}" title="${escapeHTML(c.slug)}">${notes}</a>`;
    }
    return `<span class="inline-ref broken" title="unresolved reference: ${escapeHTML(c.slug || '')}">${notes}</span>`;
  },

  // stampNoteHosts: every footnote body in a sentence's rendered HTML —
  // committed (renderInlineCommand) or diffed (suggestions.js renderDiffHTML)
  // — becomes a fragment of the host sentence: same class, same
  // data-sentence-id, so hover / selection / notes pane / the edit modal
  // treat it as the sentence (FOOTNOTES_PLAN.md §5). data-fn-ordinal
  // numbers the LIVE notes in order (the modal's caret target); a note
  // struck by a suggestion (fn-removed) is not in the text being edited and
  // gets none.
  stampNoteHosts(html, id) {
    if (!html || html.indexOf('fn-body') < 0) return html;
    let k = 0;
    return html.replace(/<span class="fn-body( fn-removed| fn-added)?"/g, (m, mod) => {
      const ord = mod === ' fn-removed' ? '' : ` data-fn-ordinal="${k++}"`;
      return `<span class="sentence fn-body${mod || ''}" data-sentence-id="${escapeHTML(id)}"${ord}`;
    });
  },

  // renderInlineCommandsInHtml post-processes diff HTML (already escaped, so
  // '&' is '&amp;') to turn any surviving inline &reference/&anchor tokens
  // into links/markers. Used on a suggested prose fragment's diff output so a
  // reference in edited prose still renders as a link. Tokens that straddle a
  // <del>/<strong> boundary are left as-is (rare; they read as diff text).
  renderInlineCommandsInHtml(html, opts = {}) {
    // The diff stream wraps removals in <del> and additions in <strong>.
    // Split on those wrappers and process each piece EXACTLY once with its
    // diff context — an invisible command that was ADDED or REMOVED shows a
    // DIAMOND in the diff color (otherwise the reviewer can't tell anything
    // changed); unchanged ones stay invisible. One pass per piece also
    // guarantees generated markup (diamond tooltips carry the raw command)
    // is never re-scanned.
    const wrap = /(<del\b[^>]*>)([\s\S]*?)(<\/del>)|(<strong\b[^>]*>)([\s\S]*?)(<\/strong>)/g;
    let out = '';
    let pos = 0;
    let m;
    while ((m = wrap.exec(html)) !== null) {
      out += this.renderCmdTokensInHtml(html.slice(pos, m.index), '', opts);
      if (m[1]) out += m[1] + this.renderCmdTokensInHtml(m[2], 'removed', opts) + m[3];
      else out += m[4] + this.renderCmdTokensInHtml(m[5], 'added', opts) + m[6];
      pos = m.index + m[0].length;
    }
    out += this.renderCmdTokensInHtml(html.slice(pos), '', opts);
    return out;
  },

  // renderCmdTokensInHtml replaces command tokens in one escaped-HTML piece.
  // Find CANDIDATE tokens (&amp;word, optional #slug, any brace groups),
  // then let command.js parse() — the grammar's one owner — decide. This
  // retired the hand-duplicated keyword regex (CODE_REVIEW_AUG_2026.md
  // §3.1/#15): new keywords and the generic unknown-command grammar flow
  // through automatically. Only kinds the inline renderer actually handles
  // are replaced; anything else (a block command riding mid-prose, a parse
  // failure) stays literal, as before. diffState ('added'/'removed'/'')
  // turns an added/removed UNKNOWN command into a diff-colored ◆ (color
  // inherits from the surrounding del/strong; hover shows the raw command).
  // Known kinds keep their live rendering even while pending (glyphs,
  // links, hatches — 2026-09-09: considered diamonding these too, decided
  // against; the pending affordances are part of the product).
  renderCmdTokensInHtml(html, diffState, opts = {}) {
    const re = /&amp;[a-z]+(?:#[a-z0-9-]+)*(?:\{[^{}]*\})*/g;
    const unescape = (s) => String(s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const INLINE_KINDS = { reference: true, anchor: true, placeholder: true, sketch: true, end: true, footnote: true };
    return html.replace(re, (m) => {
      const cmd = window.WriteSysCommand && window.WriteSysCommand.parse(unescape(m));
      if (!cmd || cmd.raw !== unescape(m)) return m; // not a command → literal
      if (!cmd.unknown && !INLINE_KINDS[cmd.kind]) return m; // block kind mid-prose → literal
      if (cmd.unknown && diffState && cmd.kind !== 'fix') { // &fix DISPLAYS, even in diffs
        const isMarker = cmd.kind === 'marker' || cmd.kind === 'mark';
        // A SUGGESTED marker carries the same data-kind/data-slug/data-args
        // as a committed one, plus data-diff, so the attention envelope
        // (attention.js _harvest) follows the EFFECTIVE text the reader
        // sees: an added marker fires, a removed one is skipped. Without
        // these the diff diamond was invisible to the harvest — a suggested
        // #pressure→#twist shaped nothing (2026-09-10).
        const dataAttrs = isMarker
          ? ` data-kind="${escapeHTML(cmd.kind)}"`
            + (cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '')
            + (cmd.args && cmd.args.length ? ` data-args="${escapeHTML(cmd.args.join(''))}"` : '')
            + markerWeightAttr(cmd.args)
            + ` data-diff="${diffState}"`
          : '';
        // Editingness gates the glyph: without manage-suggestions the
        // command leaves no VISIBLE trace in the diff. A marker still keeps
        // its invisible data span — an alpha-reader's envelope must track
        // the suggested text they are shown.
        if (!this.canSeeCommandGlyphs()) {
          return isMarker ? `<span class="inline-cmd"${dataAttrs} aria-hidden="true"></span>` : '';
        }
        // A marker's custom shape rides into diffs too (color still says
        // which way); other unknowns wear the ※ reference mark.
        const glyph = window.WriteSysMarkerSymbols
          ? (isMarker ? window.WriteSysMarkerSymbols.svgFor(cmd.slug)
            : window.WriteSysMarkerSymbols.unknownSvg())
          : CMD_DIAMOND_SVG;
        return `<span class="cmd-diamond cmd-diamond-${diffState}"${dataAttrs} title="${escapeHTML(cmd.raw)}">`
          + glyph + '</span>';
      }
      return this.renderInlineCommand({
        kind: cmd.kind, slug: cmd.slug, slugs: cmd.slugs, notes: cmd.args[0] || '',
        args: cmd.args, raw: cmd.raw, unknown: !!cmd.unknown,
      }, opts);
    });
  },

  // applyEffectiveSettings computes book-wide settings from the EFFECTIVE text
  // of each sentence — the suggestion if one exists, else committed — so a
  // suggested &meta applies live and a suggested removal drops it. Falls back
  // to the committed-only baseline from the server if the command layer isn't
  // present. Call after loading and whenever suggestions change.
  applyEffectiveSettings() {
    let settings = this.committedSettings || {};
    if (window.WriteSysCommand && this.currentSentences) {
      const sug = (window.WriteSysSuggestions && window.WriteSysSuggestions.renderBySentenceId) || {};
      const canon = (window.WriteSysCanonicalize && window.WriteSysCanonicalize.canonicalize)
        ? window.WriteSysCanonicalize.canonicalize
        : (t) => t;
      const ids = [];
      const effective = {};
      this.currentSentences.forEach(s => {
        ids.push(s.id);
        const raw = (sug[s.id] !== undefined) ? sug[s.id] : s.text;
        effective[s.id] = canon(raw);
      });
      settings = window.WriteSysCommand.extractSettings(ids, effective);
    }
    this.applySettings(settings);
  },

  // applySettings maps &meta settings onto the document: per-element settings
  // become data-* attributes on <body> that book.css keys on; whole-page
  // settings (font) become CSS custom properties. The property vocabulary is
  // fixed server-side (ExtractSettings), so anything here is already valid.
  applySettings(settings) {
    const body = document.body;
    const setAttr = (attr, val) => {
      if (val) body.setAttribute(attr, val);
      else body.removeAttribute(attr);
    };
    setAttr('data-chapter-align', settings['chapter-align'] || '');
    setAttr('data-part-align', settings['part-align'] || '');
    setAttr('data-title-align', settings['title-align'] || '');
    setAttr('data-divider-folios', settings['divider-folios'] || '');
    // Footnotes (FOOTNOTES_PLAN.md §3): defaults — numbers restart per
    // chapter, symbols per page. footnotes.js reads these to number the
    // calls; a live &meta change renumbers in place, no re-pagination.
    const fnMarks = settings['footnote-marks'] || 'numbers';
    setAttr('data-footnote-marks', fnMarks);
    setAttr('data-footnote-reset', settings['footnote-reset'] || (fnMarks === 'symbols' ? 'page' : 'chapter'));
    if (window.WriteSysFootnotes) window.WriteSysFootnotes.relabel();
    if (settings['font']) {
      document.documentElement.style.setProperty('--book-font', settings['font']);
    } else {
      document.documentElement.style.removeProperty('--book-font');
    }
  },

  // A sentence may be split across page fragments; hover/click events propagate
  // to every fragment with the same data-sentence-id.
  setupSentenceHover() {
    document.querySelectorAll('.sentence').forEach(span => {
      span.addEventListener('mouseenter', () => {
        const sentenceId = span.dataset.sentenceId;
        document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
          fragment.classList.add('hover');
        });
      });

      span.addEventListener('mouseleave', () => {
        const sentenceId = span.dataset.sentenceId;
        document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
          fragment.classList.remove('hover');
        });
      });

      span.addEventListener('click', () => {
        const sentenceId = span.dataset.sentenceId;

        // Re-click on the selected sentence opens the suggested-edit modal.
        // From a footnote body: the host's modal, caret at that note
        // (FOOTNOTES_PLAN.md §5). Only on a sentence that LOOKS selected —
        // a re-render or a range can drop the gray while the id lingers,
        // and a click there must just select (2026-11-09).
        if (sentenceId === this.currentSelectedSentenceId && span.classList.contains('selected')
            && window.WriteSysSuggestions) {
          const opts = (span.classList.contains('fn-body') && span.dataset.fnOrdinal !== undefined)
            ? { caret: { token: '&footnote{', ordinal: parseInt(span.dataset.fnOrdinal, 10) || 0 } }
            : undefined;
          window.WriteSysSuggestions.openModal(sentenceId, opts);
          return;
        }

        if (this.currentSelectedSentenceId) {
          document.querySelectorAll(`.sentence[data-sentence-id="${this.currentSelectedSentenceId}"]`).forEach(fragment => {
            fragment.classList.remove('selected');
          });
        }

        document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
          fragment.classList.add('selected');
        });

        this.currentSelectedSentenceId = sentenceId;
        this.rememberPosition(sentenceId);

        if (window.WriteSysNotes) {
          // sentenceMap has the full text; the clicked span may be a fragment.
          const fullText = this.sentenceMap[sentenceId] || span.textContent;
          window.WriteSysNotes.showNotesForSentence(sentenceId, fullText);

          // Pulse the first note (which owns the sentence's color).
          setTimeout(() => {
            const firstNote = document.querySelector('.sticky-note');
            if (firstNote) {
              firstNote.scrollIntoView({ behavior: 'smooth', block: 'center' });
              firstNote.classList.add('flash-highlight');
              setTimeout(() => {
                firstNote.classList.remove('flash-highlight');
              }, 600);
            }
          }, 300);
        }
      });
    });
  },

  // Errors are the manuscript failing to load: say so on the page (a blank
  // page used to be all the reader got — reader review F16), with the
  // detail in the tooltip and a way to retry. Other statuses only log.
  showStatus(message, type = 'info') {
    if (type !== 'error') return;
    console.warn('[status]', message);
    if (document.getElementById('load-error-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'load-error-banner';
    banner.className = 'stale-migration-banner load-error-banner';
    banner.title = message;
    const text = document.createElement('span');
    text.className = 'stale-migration-text';
    text.textContent = "Couldn't load the manuscript.";
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stale-migration-reload';
    btn.textContent = 'Retry';
    btn.addEventListener('click', () => window.location.reload());
    banner.appendChild(text);
    banner.appendChild(btn);
    document.body.appendChild(banner);
  },

  clearLoadError() {
    const b = document.getElementById('load-error-banner');
    if (b) b.remove();
  },

  getColorValue(colorName) {
    return getComputedStyle(document.documentElement)
      .getPropertyValue(`--highlight-${colorName}`).trim();
  },

  getRainbowBarNotes(notes) {
    if (notes.length === 0) return [];

    const colors = notes.map(a => a.color);
    const barColors = rainbowSlice(colors, { skip: 0, maxSize: 5 });

    const barNotes = [];
    let searchStartIndex = 0;

    barColors.forEach(colorName => {
      for (let i = searchStartIndex; i < notes.length; i++) {
        if (notes[i].color === colorName) {
          barNotes.push(notes[i]);
          searchStartIndex = i + 1;
          break;
        }
      }
    });

    return barNotes;
  },

  // Margin bars are positioned INSIDE the scaled .pagedjs_pages subtree using
  // getBoundingClientRect deltas — SCREEN px. On mobile the sheet wears
  // transform:scale(s), so a screen-px offset applied as a style inside the
  // subtree gets scaled AGAIN (s² instead of s): bars drift progressively up
  // the page — the "highlight lines not aligned to the text" bug. Divide the
  // rect math by the current scale to get layout px, which are scale-proof.
  pageScale() {
    const pages = document.querySelector('.pagedjs_pages');
    if (!pages) return 1;
    const t = getComputedStyle(pages).transform;
    if (!t || t === 'none') return 1;
    const a = parseFloat((t.match(/matrix\(([^,]+)/) || [])[1]);
    return a > 0 ? a : 1;
  },

  calculateRainbowBarPosition(sentenceRect, pageRect) {
    const s = this.pageScale();
    return {
      top: Math.round((sentenceRect.top - pageRect.top) / s),
      height: Math.round(sentenceRect.height / s)
    };
  },

  createRainbowBar(note, index, sentenceId) {
    const bar = document.createElement('div');
    bar.className = 'rainbow-bar';
    bar.style.position = 'absolute';
    bar.style.top = '0';
    bar.style.left = `${index * 0.5}em`;
    bar.style.width = '0.5em';
    bar.style.height = '100%';
    bar.style.backgroundColor = this.getColorValue(note.color) || '#ccc';
    bar.style.pointerEvents = 'auto';
    bar.style.cursor = 'pointer';

    const noteId = note.note_id || note.id;
    bar.dataset.annotationId = noteId;
    bar.dataset.sentenceId = sentenceId;
    bar.dataset.color = note.color;

    bar.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handleRainbowBarClick(sentenceId, noteId, note.color);
    });

    // Mirror sentence-hover behaviour: hovering a bar previews which
    // sentence it belongs to. Light-grey only — the bar carries the
    // colour cue, the sentence just signals "this is the one".
    bar.addEventListener('mouseenter', () => {
      document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
        fragment.classList.add('hover');
      });
    });
    bar.addEventListener('mouseleave', () => {
      document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
        fragment.classList.remove('hover');
      });
    });

    return bar;
  },

  // Sidebar bars for sentences with multiple notes.
  addRainbowBars() {
    document.querySelectorAll('.rainbow-bar-container').forEach(el => el.remove());

    if (!this.currentNotes || this.currentNotes.length === 0) {
      return;
    }

    const notesBySentence = {};
    this.currentNotes.forEach(note => {
      if (!note.color) return;
      const sentenceId = note.sentence_id;
      if (!notesBySentence[sentenceId]) {
        notesBySentence[sentenceId] = [];
      }
      notesBySentence[sentenceId].push(note);
    });

    Object.keys(notesBySentence).forEach(sentenceId => {
      const notes = notesBySentence[sentenceId];
      const barNotes = this.getRainbowBarNotes(notes);

      if (barNotes.length === 0) return;

      const sentenceFragments = document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`);

      sentenceFragments.forEach(sentence => {
        const page = sentence.closest('.pagedjs_page');
        if (!page) return;

        const pageArea = page.querySelector('.pagedjs_page_content');
        if (!pageArea) return;

        const sentenceRect = sentence.getBoundingClientRect();
        const pageRect = pageArea.getBoundingClientRect();
        const position = this.calculateRainbowBarPosition(sentenceRect, pageRect);

        const container = document.createElement('div');
        container.className = 'rainbow-bar-container';
        container.style.position = 'absolute';
        container.style.top = `${position.top}px`;
        container.style.left = 'calc(100% + 5px)';
        container.style.width = `${barNotes.length * 0.5}em`;
        container.style.height = `${position.height}px`;
        container.style.pointerEvents = 'none';
        container.style.zIndex = '10';

        barNotes.forEach((note, index) => {
          const bar = this.createRainbowBar(note, index, sentenceId);
          container.appendChild(bar);
        });

        pageArea.appendChild(container);
      });
    });

    const totalBars = document.querySelectorAll('.rainbow-bar-container').length;
    if (totalBars > 0) {
      console.log(`Added rainbow bars for ${totalBars} sentence fragments`);
    }
  },

  handleRainbowBarClick(sentenceId, noteId, color) {
    console.log(`Rainbow bar clicked: sentence=${sentenceId}, note=${noteId}, color=${color}`);

    if (this.currentSelectedSentenceId) {
      document.querySelectorAll(`.sentence[data-sentence-id="${this.currentSelectedSentenceId}"]`).forEach(fragment => {
        fragment.classList.remove('selected');
      });
    }

    document.querySelectorAll(`.sentence[data-sentence-id="${sentenceId}"]`).forEach(fragment => {
      fragment.classList.add('selected');
    });

    this.currentSelectedSentenceId = sentenceId;
    this.rememberPosition(sentenceId);

    // MOBILE (≤1239px): the margin is hidden — the sentence's notes live in
    // the suggest-edit view's stack. A bar tap opens that view for the
    // sentence and puts the caret in the note the bar stands for
    // (2026-11-25). (While a view is open its backdrop covers the bars, so
    // the tap always finds the view closed.)
    if (window.matchMedia('(max-width: 1239px)').matches && window.WriteSysSuggestions) {
      window.WriteSysSuggestions.openModal(sentenceId);
      const focusNote = (tries) => {
        const ta = document.querySelector(`#sgm-notes-stack .sticky-note[data-note-id="${noteId}"] .note-input`);
        if (ta) { ta.scrollIntoView({ block: 'center' }); ta.focus(); return; }
        if (tries > 0) setTimeout(() => focusNote(tries - 1), 80);
      };
      setTimeout(() => focusNote(10), 50);
      return;
    }

    if (window.WriteSysNotes) {
      const fullText = this.sentenceMap[sentenceId] || '';
      window.WriteSysNotes.showNotesForSentence(sentenceId, fullText);

      // Wait for notes to render before we scroll/flash.
      setTimeout(() => {
        this.scrollToAndHighlightNote(noteId);
      }, 300);
    }
  },

  // Scroll a sentence into view (used by the outline navigator). Briefly
  // flashes it so the reader sees where they landed. `behavior` is the
  // scrollIntoView behavior — 'auto' when the caller needs the scroll to
  // have LANDED on return (the phone suggest-edit tour pins the page next).
  // Takes a sentence id, or the exact element to go to (an outline row's own
  // heading when a sentence holds several).
  scrollToSentence(sentenceId, behavior = 'smooth') {
    const target = (sentenceId && typeof sentenceId === 'object' && sentenceId.nodeType === 1)
      ? sentenceId
      : document.querySelector(`.sentence[data-sentence-id="${sentenceId}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior, block: 'center' });
    target.classList.add('flash-highlight');
    setTimeout(() => target.classList.remove('flash-highlight'), 1200);
  },

  scrollToAndHighlightNote(noteId) {
    const noteElement = document.querySelector(`.sticky-note[data-annotation-id="${noteId}"]`);
    if (!noteElement) {
      console.warn(`Note element not found for note ${noteId}`);
      return;
    }

    noteElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
    noteElement.classList.add('flash-highlight');

    setTimeout(() => {
      noteElement.classList.remove('flash-highlight');
    }, 600); // matches CSS animation
  },

  // Re-render the per-sentence rainbow bars from the in-memory note
  // cache. Note mutations (create/delete/complete) keep
  // currentNotes in sync via the notes module's _cacheAdd /
  // _cacheRemove + in-place property edits — so we don't need a refetch
  // here. Refetching would also corrupt the shared-object invariant the
  // sentence-click cache read depends on.
  refreshRainbowBars() {
    if (!this.currentMigrationID) return;
    this.addRainbowBars();
  }
};

window.WriteSysRenderer = WriteSysRenderer;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => WriteSysRenderer.init());
} else {
  WriteSysRenderer.init();
}
