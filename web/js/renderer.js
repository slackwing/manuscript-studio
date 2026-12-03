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

    for (const nav of [window.WriteSysOutline, window.WriteSysZoneIndex]) if (nav) nav.init();
    // Marker shapes + the session's action list before first render — a
    // mapped slug must never flash the default diamond, and the marker/
    // glyph gates read actions synchronously. Bounded wait (4s), then
    // render regardless: no session = no glyphs, the safe default.
    if (window.WriteSysMarkerSymbols) await window.WriteSysMarkerSymbols.load();
    await Promise.race([whenSession(), new Promise((r) => setTimeout(r, 4000))]);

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

      const migration = await WriteSysHttp.get(`${this.apiBaseUrl}/migrations/latest?manuscript_id=${this.manuscriptId}`);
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
      WriteSysHttp.post(`${this.apiBaseUrl}/manuscripts/${this.manuscriptId}/opened`).catch(() => {});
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
      const migration = await WriteSysHttp.get(`${this.apiBaseUrl}/migrations/latest?manuscript_id=${this.manuscriptId}`);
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
  // version — restoreScrollFromURL (position-restore.js) forwards it to its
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
        WriteSysHttp.get(url),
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
  // contract that the suggestion modal's close() and range-delete rely on.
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
    for (const nav of [window.WriteSysOutline, window.WriteSysZoneIndex]) if (nav) nav.refresh();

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
    tempContainer.innerHTML = WriteSysRenderHTML.renderSentencesToHTML(this.currentSentences);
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
      // Paged gets ONLY what it paginates by (paged.css); the page's own
      // <link>s style everything else.
      const pagedCssUrl = new URL('css/paged.css', document.baseURI).href;
      await paged.preview(wrappedHtml, [pagedCssUrl], appContainer);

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
      // Each Previewer's polisher appends its own <style> copies to <head>
      // (Paged's base sheet, a rewritten book.css); the previous render's go
      // with its pages, or every re-render left another ~4,500 lines of CSS
      // behind (CSS review F3). The copies are identical, so keeping the
      // newest changes no computed style.
      if (this._previewer && this._previewer.polisher) this._previewer.polisher.destroy();
      this._previewer = paged;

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
      this.select(selectSentenceId);
    }

    // Pagination is now COMPLETE (paged.preview resolved above), so page
    // numbers/counts and the caret are accurate for ALL pages — not a subset
    // that happened to exist when a fixed timer fired. Recompute now.
    for (const nav of [window.WriteSysOutline, window.WriteSysZoneIndex]) if (nav) nav.updatePageInfo();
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
    tmp.innerHTML = WriteSysRenderHTML.renderSentencesToHTML([s]);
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
  // restoreScrollFromURL (position-restore.js) reads them back on load.
  // THE click-selected sentence: its id here and the grey .selected on
  // every fragment of it, set and cleared together — only here (reader
  // review F9: nine writers in six files, and the two halves drifted).
  // remember: also the reading position (#at / ms_at).
  select(sentenceId, { remember = false } = {}) {
    document.querySelectorAll('.sentence.selected').forEach((s) => s.classList.remove('selected'));
    if (sentenceId) {
      document.querySelectorAll(`.sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`).forEach((s) => s.classList.add('selected'));
    }
    this.currentSelectedSentenceId = sentenceId || null;
    if (sentenceId && remember) this.rememberPosition(sentenceId);
  },
  clearSelection() { this.select(null); },

  rememberPosition(sentenceId) {
    if (!sentenceId) return;
    try {
      const url = new URL(location.href);
      url.searchParams.delete('scroll_to'); // one stamp at a time
      url.hash = 'at=' + encodeURIComponent(sentenceId);
      history.replaceState(null, '', url);
    } catch (e) { /* URL surprise — the other two stores still land */ }
    try { if (this.manuscriptId) localStorage.setItem('ms_at:' + this.manuscriptId, sentenceId); } catch (e) { /* storage blocked */ }
    if (this.manuscriptId) window.WriteSysShell.rememberAt('manuscript', this.manuscriptId, sentenceId);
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

  // layoutMarginGlyphs stacks same-line margin glyphs (anchors, zones)
  // leftward so several on one line never overlap (they may overlap the
  // outline column — fine, rare).
  layoutMarginGlyphs() {
    // MEASURED, not computed: the CSS calc() is only a pre-layout initial —
    // it guesses the page margin and depends on font metrics, which put the
    // glyph ON the sheet in some environments (Firefox, other margins). Here
    // we measure the actual sheet edge and pin each glyph's RIGHT edge a
    // fixed gap into the grey gutter; same-line glyphs stack further left,
    // each by its own measured width.
    const GAP = 6;     // px between the first glyph's right edge and the sheet edge
    const BETWEEN = 4; // px between two glyphs on one line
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
      // Lines on this page that already hold a glyph, with the left edge of
      // the leftmost one. Within 8px is the same line: an anchor pinned to
      // its paragraph's top and a zone at its first line differ by a pixel
      // or two, which fixed buckets split.
      const lines = [];
      pageEl.querySelectorAll('.cmd-anchor-margin').forEach((el) => {
        el.style.left = '0px'; // known baseline in the paragraph's own space
        const host = el.offsetParent;
        if (!host) return;
        const hr = host.getBoundingClientRect();
        const scale = host.offsetWidth ? hr.width / host.offsetWidth : 1;
        if (el.classList.contains('cmd-zone-glyph') && window.WriteSysQuality) {
          window.WriteSysQuality.pinGlyphTop(el, hr, scale);
        }
        const r = el.getBoundingClientRect();
        const line = lines.find((l) => Math.abs(l.top - r.top) < 8);
        const inside = sheetX < r.width + (GAP + 4) * scale;
        const edge = inside ? areaX : sheetX;
        const targetRight = line ? line.left - BETWEEN * scale : edge - GAP * scale;
        el.style.left = `${(targetRight - r.right) / scale}px`;
        if (line) line.left = targetRight - r.width;
        else lines.push({ top: r.top, left: targetRight - r.width });
      });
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

        this.select(sentenceId, { remember: true });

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

    this.select(sentenceId, { remember: true });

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

if (document.readyState !== 'complete') {
  document.addEventListener('DOMContentLoaded', () => WriteSysRenderer.init());
} else {
  WriteSysRenderer.init();
}
